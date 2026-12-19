import { createHmac, timingSafeEqual } from 'node:crypto';
import { SignatureVerificationError, UnexpectedResponseError } from './errors.js';
import { FieldReader, parsePayment, type Payment } from './payment.js';

/** The event types Radif sends today. Ignore a type you do not know and answer it with 2xx. */
export type KnownEventType = 'payment.paid' | 'payment.canceled' | 'payment.expired';

/**
 * A verified message about a payment.
 *
 * Handle each `id` once: the same event can arrive more than once. Before marking an order
 * paid, read the payment with `getPayment` and check it with `matchPayment`.
 */
export interface RadifEvent {
  /** Equals the `Radif-Event-Id` header. */
  readonly id: string;
  readonly type: KnownEventType | (string & {});
  readonly createdAt: Date;
  readonly payment: Payment;
}

/** Options of `verifyMessage`. */
export interface VerifyMessageOptions {
  /** How many seconds `t` may be from now. Default 300. */
  readonly tolerance?: number | undefined;
  /** Answers the current time; for tests. Default `() => new Date()`. */
  readonly now?: (() => Date) | undefined;
}

const DEFAULT_TOLERANCE_SECONDS = 300;
const TIMESTAMP = /^\d{1,15}$/;

/**
 * Verifies a signed message and answers its event.
 *
 * `Radif-Signature` reads `t=<unix seconds>,v1=<hex>`. `v1` is the lower-case hex HMAC-SHA256,
 * keyed with the message secret, of `<t>.` followed by the raw body. Pass the body exactly as
 * received (a `Buffer` from a raw body parser), never a parsed and re-serialised one. Parts
 * other than `t` and `v1` are ignored, and any one `v1` matching is enough.
 *
 * @param rawBody the request body, byte for byte; a string is taken as its UTF-8 bytes
 * @param signatureHeader the `Radif-Signature` header
 * @param secret your website's message secret, `rdf_sig_…`
 * @throws SignatureVerificationError when the secret is empty, or the message is malformed, stale, not signed with the secret, or not an event
 */
export function verifyMessage(
  rawBody: string | Uint8Array,
  signatureHeader: string | readonly string[] | null | undefined,
  secret: string,
  options: VerifyMessageOptions = {},
): RadifEvent {
  if (typeof secret !== 'string' || secret === '') {
    throw new SignatureVerificationError('secret_missing', 'The message secret is empty: set it before verifying messages.');
  }
  const bodyBytes = typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : Buffer.from(rawBody);
  const headerText = Array.isArray(signatureHeader) ? signatureHeader.join(',') : (signatureHeader ?? '');
  const { timestamp, signatures } = parseSignatureHeader(headerText as string);

  const toleranceSeconds = options.tolerance ?? DEFAULT_TOLERANCE_SECONDS;
  const nowSeconds = Math.floor((options.now ?? (() => new Date()))().getTime() / 1000);
  if (Math.abs(nowSeconds - Number(timestamp)) > toleranceSeconds) {
    throw new SignatureVerificationError('stale', 'The message is older or newer than the tolerance allows.');
  }

  const expectedSignature = Buffer.from(
    createHmac('sha256', secret).update(`${timestamp}.`).update(bodyBytes).digest('hex'),
    'utf8',
  );
  const anySignatureMatches = signatures
    .map((signature) => Buffer.from(signature, 'utf8'))
    .map((signature) => signature.length === expectedSignature.length && timingSafeEqual(signature, expectedSignature))
    .includes(true);
  if (!anySignatureMatches) {
    throw new SignatureVerificationError(
      'mismatch',
      'The message signature does not match. Check the secret and that the body is the raw bytes received.',
    );
  }

  return parseEvent(bodyBytes);
}

function parseSignatureHeader(header: string): { timestamp: string; signatures: string[] } {
  let timestamp: string | undefined;
  const signatures: string[] = [];
  for (const part of header.split(',')) {
    const trimmedPart = part.trim();
    const separator = trimmedPart.indexOf('=');
    if (separator < 0) {
      continue;
    }
    const name = trimmedPart.slice(0, separator);
    const value = trimmedPart.slice(separator + 1);
    if (name === 't') {
      timestamp = value;
    } else if (name === 'v1') {
      signatures.push(value);
    }
  }

  if (timestamp === undefined || !TIMESTAMP.test(timestamp) || signatures.length === 0) {
    throw new SignatureVerificationError('malformed', 'The Radif-Signature header needs a numeric t and at least one v1.');
  }
  return { timestamp, signatures };
}

function parseEvent(bodyBytes: Buffer): RadifEvent {
  try {
    const fields = new FieldReader(JSON.parse(bodyBytes.toString('utf8')), 'event');
    return {
      id: fields.string('id'),
      type: fields.string('type'),
      createdAt: fields.date('created_at'),
      payment: parsePayment(fields.object('data')),
    };
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof UnexpectedResponseError) {
      throw new SignatureVerificationError('mismatch', 'The signed body is not a Radif event.');
    }
    throw error;
  }
}
