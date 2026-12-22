import { ConfigurationError, ConnectionError, UnexpectedResponseError, ValidationError, errorFromResponse } from './errors.js';
import { newIdempotencyKey } from './idempotency.js';
import { matchPayment } from './matching.js';
import { parsePayment, type Currency, type Payment } from './payment.js';
import { verifyMessage } from './signature.js';
import { VERSION } from './version.js';

/** Production's address, used for an `rdf_live_` key or `sandbox: false`. */
export const PRODUCTION_BASE_URL = 'https://api.myradif.com/api/v1';

/** The sandbox's address, used for an `rdf_test_` key or `sandbox: true`. */
export const SANDBOX_BASE_URL = 'https://api-stage.radif.me/api/v1';

/** Options of `RadifClient`. */
export interface RadifClientOptions {
  /**
   * `true` for the sandbox, `false` for production. Unset, the key decides: `rdf_live_` is
   * production, `rdf_test_` the sandbox. A key that contradicts it is refused.
   */
  readonly sandbox?: boolean | undefined;
  /** The API address. When given it wins over `sandbox` and the key. */
  readonly baseUrl?: string | undefined;
  /** Milliseconds to wait for each attempt. Default 30000. */
  readonly timeout?: number | undefined;
  /** How many times a retryable failure is sent again. Default 2. */
  readonly maxRetries?: number | undefined;
  /** Your own `fetch`, such as one with a proxy agent. Default the global `fetch`. */
  readonly fetch?: typeof fetch | undefined;
}

/** What `createPayment` asks Radif for: the payment of one order. */
export interface CreatePaymentParams {
  /** Your order's id: 1–64 characters of `A-Z a-z 0-9 . _ -`. */
  readonly orderId: string;
  /** The order total in `currency`, a whole number; in `IRR` a multiple of 10. */
  readonly amount: number;
  readonly currency: Currency;
  /** Where the customer goes afterwards: `https` on a domain Radif approved for your website. */
  readonly returnUrl: string;
  /** Shown on the payment page, at most 100 characters. */
  readonly description?: string | undefined;
}

interface HttpAnswer {
  readonly status: number;
  readonly body: string;
}

const API_KEY_PATTERN = /^rdf_(test|live)_[A-Za-z0-9_-]+$/;
const LIVE_KEY_PREFIX = 'rdf_live_';
const TEST_KEY_PREFIX = 'rdf_test_';
const UNADDRESSABLE_PAYMENT_IDS: ReadonlySet<string> = new Set(['', '.', '..']);
const DEFAULT_TIMEOUT_MILLISECONDS = 30_000;
const DEFAULT_MAX_RETRIES = 2;
const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([429, 500, 502, 503, 504]);
const FIRST_RETRY_DELAY_MILLISECONDS = 500;
const LONGEST_RETRY_DELAY_MILLISECONDS = 8_000;
const RETRY_JITTER_RATIO = 0.25;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * The Pay with Radif client: create, read and cancel the payment of an order.
 *
 * Build one from your website's API key. The key picks the environment: an `rdf_live_` key
 * talks to production, an `rdf_test_` key to the sandbox. Pass `sandbox: true` (or `false`) to
 * state it; a key that contradicts it is refused. `baseUrl`, when given, wins over both.
 *
 * A connection failure, a timeout, `429`, `500`, `502`, `503` and `504` are retried up to
 * `maxRetries` times, after 0.5 s, 1 s, then doubling up to 8 s, each with up to 25% random
 * jitter. A create is retried with the same idempotency key, so it never makes two payments.
 * The client keeps no log and never puts the key in an error.
 */
export class RadifClient {
  /** Makes a new idempotency key: 32 random characters of `A-Z a-z 0-9`. */
  static readonly newIdempotencyKey: () => string = newIdempotencyKey;
  /** Verifies a signed message and answers its event. See `verifyMessage`. */
  static readonly verifyMessage: typeof verifyMessage = verifyMessage;
  /** Judges a payment against what its order expects. See `matchPayment`. */
  static readonly matchPayment: typeof matchPayment = matchPayment;

  readonly #apiKey: string;
  readonly #baseUrl: string;
  readonly #timeoutMilliseconds: number;
  readonly #maxRetries: number;
  readonly #fetch: typeof fetch;

  /**
   * @param apiKey your website's key, `rdf_test_…` or `rdf_live_…`; sent only as a bearer token
   * @throws ConfigurationError when the key or an option cannot work, or the key contradicts `sandbox`
   */
  constructor(apiKey: string, options: RadifClientOptions = {}) {
    this.#apiKey = apiKey;
    this.#baseUrl = resolveBaseUrl(apiKey, options.baseUrl, options.sandbox).replace(/\/+$/, '');
    this.#timeoutMilliseconds = options.timeout ?? DEFAULT_TIMEOUT_MILLISECONDS;
    this.#maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.#fetch = options.fetch ?? globalThis.fetch;

    if (!(this.#timeoutMilliseconds > 0)) {
      throw new ConfigurationError('The timeout must be more than zero milliseconds.');
    }
    if (!Number.isInteger(this.#maxRetries) || this.#maxRetries < 0) {
      throw new ConfigurationError('maxRetries must be a whole number, zero or more.');
    }
    if (typeof this.#fetch !== 'function') {
      throw new ConfigurationError('No fetch is available: use Node.js 18 or later, or pass options.fetch.');
    }
  }

  /**
   * Creates the payment of one order. Send the customer to its `checkoutUrl`.
   *
   * The same key with the same params answers the same payment, so after a timeout or a
   * `ConnectionError` send the request again with the same key. Make a new key for a new
   * attempt, such as a changed amount.
   *
   * @param idempotencyKey 8–64 characters of `A-Z a-z 0-9 _ -`; see `newIdempotencyKey()`
   * @throws ValidationError with code `idempotency_key_invalid`, before any request, for a key of another shape
   * @throws RadifError
   */
  async createPayment(params: CreatePaymentParams, idempotencyKey: string): Promise<Payment> {
    if (typeof idempotencyKey !== 'string' || !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
      throw new ValidationError('The idempotency key must be 8 to 64 characters of A-Z a-z 0-9 _ -.', {
        code: 'idempotency_key_invalid',
      });
    }
    const body = JSON.stringify({
      order_id: params.orderId,
      amount: params.amount,
      currency: params.currency,
      return_url: params.returnUrl,
      ...(params.description === undefined ? {} : { description: params.description }),
    });
    return this.#requestPayment('POST', '/shop/payments', body, idempotencyKey);
  }

  /**
   * Reads a payment. Do this before marking an order paid, whatever the browser or a message said.
   *
   * @throws ValidationError with code `payment_id_invalid`, before any request, for an empty id, `.` or `..`
   * @throws RadifError
   */
  async getPayment(paymentId: string): Promise<Payment> {
    return this.#requestPayment('GET', `/shop/payments/${paymentPathSegment(paymentId)}`, null, null);
  }

  /**
   * Cancels a `pending` payment. A `canceled` one answers as it is.
   *
   * @throws ValidationError with code `payment_id_invalid`, before any request, for an empty id, `.` or `..`
   * @throws RadifError a `ConflictError` when the payment is processing or final
   */
  async cancelPayment(paymentId: string): Promise<Payment> {
    return this.#requestPayment('POST', `/shop/payments/${paymentPathSegment(paymentId)}/cancel`, null, null);
  }

  async #requestPayment(method: string, path: string, body: string | null, idempotencyKey: string | null): Promise<Payment> {
    const answer = await this.#sendWithRetries(method, path, body, idempotencyKey);
    let data: unknown;
    try {
      data = JSON.parse(answer.body);
    } catch {
      throw new UnexpectedResponseError('Radif answered a body that is not JSON.');
    }
    return parsePayment(data);
  }

  async #sendWithRetries(method: string, path: string, body: string | null, idempotencyKey: string | null): Promise<HttpAnswer> {
    const headers = this.#headersFor(idempotencyKey);
    const url = this.#baseUrl + path;

    for (let retry = 0; ; retry++) {
      const retriesLeft = retry < this.#maxRetries;
      let answer: HttpAnswer;
      try {
        answer = await this.#sendOnce(method, url, headers, body);
      } catch (noAnswer) {
        if (retriesLeft) {
          await waitBeforeRetry(retry);
          continue;
        }
        throw connectionFailure(noAnswer, idempotencyKey !== null);
      }

      if (answer.status >= 200 && answer.status < 300) {
        return answer;
      }
      if (retriesLeft && RETRYABLE_STATUSES.has(answer.status)) {
        await waitBeforeRetry(retry);
        continue;
      }
      throw errorFromResponse(answer.status, answer.body);
    }
  }

  async #sendOnce(method: string, url: string, headers: Record<string, string>, body: string | null): Promise<HttpAnswer> {
    const response = await this.#fetch(url, {
      method,
      headers,
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(this.#timeoutMilliseconds),
    });
    return { status: response.status, body: await response.text() };
  }

  #headersFor(idempotencyKey: string | null): Record<string, string> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.#apiKey}`,
      Accept: 'application/json',
      'Accept-Language': 'en',
      'User-Agent': `radif-node/${VERSION} (Node.js ${process.version})`,
    };
    if (idempotencyKey !== null) {
      headers['Content-Type'] = 'application/json';
      headers['Idempotency-Key'] = idempotencyKey;
    }
    return headers;
  }
}

function resolveBaseUrl(apiKey: string, baseUrl: string | undefined, sandbox: boolean | undefined): string {
  if (typeof apiKey !== 'string' || !API_KEY_PATTERN.test(apiKey)) {
    throw new ConfigurationError('The API key must be rdf_test_ or rdf_live_ followed only by A-Z a-z 0-9 _ -.');
  }
  if (sandbox !== undefined && typeof sandbox !== 'boolean') {
    throw new ConfigurationError('sandbox must be true, false or left out.');
  }
  if (sandbox === true && apiKey.startsWith(LIVE_KEY_PREFIX)) {
    throw new ConfigurationError('An rdf_live_ key works only in production: drop sandbox: true, or use an rdf_test_ key for the sandbox.');
  }
  if (sandbox === false && apiKey.startsWith(TEST_KEY_PREFIX)) {
    throw new ConfigurationError('An rdf_test_ key works only in the sandbox: pass sandbox: true, or use an rdf_live_ key for production.');
  }
  if (baseUrl !== undefined && baseUrl !== '') {
    return baseUrl;
  }
  const useSandbox = sandbox ?? apiKey.startsWith(TEST_KEY_PREFIX);
  return useSandbox ? SANDBOX_BASE_URL : PRODUCTION_BASE_URL;
}

function paymentPathSegment(paymentId: string): string {
  if (typeof paymentId !== 'string' || UNADDRESSABLE_PAYMENT_IDS.has(paymentId)) {
    throw new ValidationError('The payment id cannot be empty, "." or "..".', { code: 'payment_id_invalid' });
  }
  return encodeURIComponent(paymentId);
}

function waitBeforeRetry(retry: number): Promise<void> {
  const delayMilliseconds = Math.min(FIRST_RETRY_DELAY_MILLISECONDS * 2 ** retry, LONGEST_RETRY_DELAY_MILLISECONDS);
  const jitterMilliseconds = delayMilliseconds * RETRY_JITTER_RATIO * Math.random();
  return new Promise((resolve) => setTimeout(resolve, delayMilliseconds + jitterMilliseconds));
}

function connectionFailure(noAnswer: unknown, wasCreate: boolean): ConnectionError {
  const reason = describeNoAnswer(noAnswer);
  const outcome = wasCreate
    ? ' The outcome of the payment is unknown: send createPayment again with the same idempotency key.'
    : '';
  return new ConnectionError(`Radif did not answer: ${reason}.${outcome}`, { code: 'connection_failed', cause: noAnswer });
}

function describeNoAnswer(noAnswer: unknown): string {
  if (noAnswer instanceof Error && (noAnswer.name === 'TimeoutError' || noAnswer.name === 'AbortError')) {
    return 'the request timed out';
  }
  if (noAnswer instanceof Error && noAnswer.cause instanceof Error) {
    return noAnswer.cause.message;
  }
  return noAnswer instanceof Error ? noAnswer.message : 'the connection failed';
}
