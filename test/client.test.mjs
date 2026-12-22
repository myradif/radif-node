import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import {
  AuthenticationError,
  ConfigurationError,
  ConflictError,
  ConnectionError,
  newIdempotencyKey,
  NotFoundError,
  PermissionError,
  RadifClient,
  RadifError,
  RateLimitError,
  PRODUCTION_BASE_URL,
  SANDBOX_BASE_URL,
  ServerError,
  UnexpectedResponseError,
  ValidationError,
  VERSION,
} from '../dist/esm/index.js';
import { loadConformance } from './support/conformance.mjs';
import { closedPort, startLocalServer } from './support/local-server.mjs';

const API_KEY = 'rdf_test_c2FuZGJveC1vbmx5LWV4YW1wbGUta2V5LWZvci10ZXN0cw';
const LIVE_KEY = 'rdf_live_0000000000000000000000000000000000000000000';
const IDEMPOTENCY_KEY = 'order-1042-attempt-1';
const PAYMENT_BODY = JSON.stringify(loadConformance('payments').payments.pending);
const ORDER_PARAMS = {
  orderId: '1042',
  amount: 1250000,
  currency: 'IRR',
  returnUrl: 'https://shop.example/radif/return?order=1042',
  description: 'Order 1042',
};
const ERROR_FAMILIES = {
  authentication: AuthenticationError,
  permission: PermissionError,
  not_found: NotFoundError,
  conflict: ConflictError,
  validation: ValidationError,
  rate_limit: RateLimitError,
  server: ServerError,
};

const paymentAnswer = (status, delayMilliseconds = 0) => ({ status, body: PAYMENT_BODY, delayMilliseconds });

describe('client configuration', () => {
  const recordingFetch = (urls) => async (url) => {
    urls.push(url);
    return new Response(PAYMENT_BODY, { status: 200 });
  };

  it('sends a test key to the sandbox by default', async () => {
    const urls = [];
    await new RadifClient(API_KEY, { fetch: recordingFetch(urls) }).getPayment('p1');
    assert.deepEqual(urls, [`${SANDBOX_BASE_URL}/shop/payments/p1`]);
    assert.equal(SANDBOX_BASE_URL, 'https://api-stage.radif.me/api/v1');
  });

  it('sends a live key to production by default', async () => {
    const urls = [];
    await new RadifClient(LIVE_KEY, { fetch: recordingFetch(urls) }).getPayment('p1');
    assert.deepEqual(urls, [`${PRODUCTION_BASE_URL}/shop/payments/p1`]);
    assert.equal(PRODUCTION_BASE_URL, 'https://api.myradif.com/api/v1');
  });

  it('refuses a live key in the sandbox, naming the fix without the key', () => {
    assert.throws(
      () => new RadifClient(LIVE_KEY, { sandbox: true }),
      (error) => error instanceof ConfigurationError && /drop sandbox: true/.test(error.message) && !error.message.includes(LIVE_KEY),
    );
  });

  it('uses the base URL given for a live key, without a trailing slash', async () => {
    const urls = [];
    await new RadifClient(LIVE_KEY, { baseUrl: 'https://radif.example/api/v1/', fetch: recordingFetch(urls) }).getPayment('p1');
    assert.deepEqual(urls, ['https://radif.example/api/v1/shop/payments/p1']);
  });

  it('refuses a key without either prefix and never repeats it', () => {
    assert.throws(
      () => new RadifClient('sk_secret_value'),
      (error) =>
        error instanceof ConfigurationError &&
        error instanceof RadifError &&
        error.status === 0 &&
        error.code === 'configuration' &&
        !error.message.includes('sk_secret_value'),
    );
  });

  it('keeps the key out of what the client shows', () => {
    const client = new RadifClient(API_KEY);
    assert.ok(!JSON.stringify(client).includes(API_KEY));
    assert.ok(!Object.values(client).some((value) => String(value).includes(API_KEY)));
  });

  for (const [description, apiKey] of [
    ['a trailing newline', `${API_KEY}\n`],
    ['a trailing carriage return', `${API_KEY}\r`],
    ['a trailing space', `${API_KEY} `],
    ['nothing after the prefix', 'rdf_test_'],
    ['a character outside the alphabet', 'rdf_live_abc+def'],
  ]) {
    it(`refuses a key with ${description} without echoing it`, () => {
      assert.throws(
        () => new RadifClient(apiKey, { baseUrl: 'https://radif.example/api/v1' }),
        (error) =>
          error instanceof ConfigurationError &&
          error.message === 'The API key must be rdf_test_ or rdf_live_ followed only by A-Z a-z 0-9 _ -.',
      );
    });
  }

  for (const timeout of [0, -1, Number.NaN]) {
    it(`refuses a timeout of ${timeout}`, () => {
      assert.throws(() => new RadifClient(API_KEY, { timeout }), ConfigurationError);
    });
  }

  it('makes idempotency keys of 32 random alphanumerics', () => {
    const first = newIdempotencyKey();
    assert.match(first, /^[A-Za-z0-9]{32}$/);
    assert.notEqual(first, RadifClient.newIdempotencyKey());
  });

  it('refuses a success body that is not a payment', async () => {
    const client = new RadifClient(API_KEY, { fetch: async () => new Response('{"amount":"1"}', { status: 200 }) });
    await assert.rejects(
      client.getPayment('p1'),
      (error) => error instanceof UnexpectedResponseError && error.status === 0 && error.code === 'invalid_response',
    );
  });
});

describe('client HTTP behaviour', () => {
  let server;
  let client;

  before(async () => {
    server = await startLocalServer();
  });
  after(() => server.stop());
  beforeEach(() => {
    client = new RadifClient(API_KEY, { baseUrl: server.baseUrl });
  });

  it('sends every header and the body in the API names on create', async () => {
    server.script([paymentAnswer(201)]);

    const payment = await client.createPayment(ORDER_PARAMS, IDEMPOTENCY_KEY);

    assert.equal(payment.id, '6f0b2a8e-3c55-4d43-9a49-2d3f6a9a8a10');
    const [request] = server.requests();
    assert.equal(request.method, 'POST');
    assert.equal(request.url, '/api/v1/shop/payments');
    assert.equal(request.headers.authorization, `Bearer ${API_KEY}`);
    assert.equal(request.headers.accept, 'application/json');
    assert.equal(request.headers['accept-language'], 'en');
    assert.equal(request.headers['content-type'], 'application/json');
    assert.equal(request.headers['idempotency-key'], IDEMPOTENCY_KEY);
    assert.equal(request.headers['user-agent'], `radif-node/${VERSION} (Node.js ${process.version})`);
    assert.deepEqual(JSON.parse(request.body), {
      order_id: '1042',
      amount: 1250000,
      currency: 'IRR',
      return_url: 'https://shop.example/radif/return?order=1042',
      description: 'Order 1042',
    });
  });

  it('escapes the id as one path segment and sends no idempotency key on read and cancel', async () => {
    server.script([paymentAnswer(200), paymentAnswer(200)]);

    await client.getPayment('a/b c?d');
    await client.cancelPayment('a/b c?d');

    const [read, cancel] = server.requests();
    assert.equal(read.method, 'GET');
    assert.equal(read.url, '/api/v1/shop/payments/a%2Fb%20c%3Fd');
    assert.equal(cancel.method, 'POST');
    assert.equal(cancel.url, '/api/v1/shop/payments/a%2Fb%20c%3Fd/cancel');
    assert.equal(cancel.headers['content-length'], '0');
    assert.equal(read.headers['idempotency-key'], undefined);
    assert.equal(read.headers['content-type'], undefined);
    assert.equal(cancel.headers.authorization, `Bearer ${API_KEY}`);
  });

  it('retries a 503 create with the same idempotency key after a backoff', async () => {
    const busy = { status: 503, body: '{"error":{"code":"service_busy","message":"busy"}}' };
    server.script([busy, busy, paymentAnswer(201)]);

    const startedAt = performance.now();
    await client.createPayment(ORDER_PARAMS, IDEMPOTENCY_KEY);
    const elapsedMilliseconds = performance.now() - startedAt;

    const requests = server.requests();
    assert.equal(requests.length, 3);
    assert.deepEqual(requests.map((request) => request.headers['idempotency-key']), [IDEMPOTENCY_KEY, IDEMPOTENCY_KEY, IDEMPOTENCY_KEY]);
    assert.equal(new Set(requests.map((request) => request.body)).size, 1);
    assert.ok(elapsedMilliseconds >= 1500, `waited ${elapsedMilliseconds} ms`);
    assert.ok(elapsedMilliseconds < 1500 * 1.25 + 1000, `waited ${elapsedMilliseconds} ms`);
  });

  it('retries a dropped connection on create with the same idempotency key', async () => {
    server.script([{ dropConnection: true }, paymentAnswer(201)]);

    await client.createPayment(ORDER_PARAMS, IDEMPOTENCY_KEY);

    const requests = server.requests();
    assert.equal(requests.length, 2);
    assert.deepEqual(requests.map((request) => request.headers['idempotency-key']), [IDEMPOTENCY_KEY, IDEMPOTENCY_KEY]);
  });

  it('retries a timeout', async () => {
    server.script([paymentAnswer(200, 500), paymentAnswer(200)]);
    const impatientClient = new RadifClient(API_KEY, { baseUrl: server.baseUrl, timeout: 200 });

    const payment = await impatientClient.getPayment('6f0b2a8e-3c55-4d43-9a49-2d3f6a9a8a10');

    assert.equal(payment.state, 'pending');
    assert.equal(server.requests().length, 2);
  });

  it('says the create outcome is unknown when no answer comes after every retry', async () => {
    const unreachableClient = new RadifClient(API_KEY, { baseUrl: `http://127.0.0.1:${await closedPort()}/api/v1`, maxRetries: 1 });

    await assert.rejects(unreachableClient.createPayment(ORDER_PARAMS, IDEMPOTENCY_KEY), (error) => {
      assert.ok(error instanceof ConnectionError);
      assert.ok(error instanceof RadifError);
      assert.equal(error.status, 0);
      assert.equal(error.code, 'connection_failed');
      assert.match(error.message, /same idempotency key/);
      assert.ok(!error.message.includes(API_KEY));
      return true;
    });
  });

  for (const [description, idempotencyKey] of [
    ['too short', 'short'],
    ['too long', 'k'.repeat(65)],
    ['a space', 'order 1042 attempt'],
    ['empty', ''],
  ]) {
    it(`refuses an idempotency key that is ${description} before any request`, async () => {
      server.script([paymentAnswer(201)]);

      await assert.rejects(
        client.createPayment(ORDER_PARAMS, idempotencyKey),
        (error) => error instanceof ValidationError && error.status === 0 && error.code === 'idempotency_key_invalid',
      );
      assert.equal(server.requests().length, 0);
    });
  }

  for (const operation of ['getPayment', 'cancelPayment']) {
    for (const paymentId of ['', '.', '..']) {
      it(`refuses ${operation}(${JSON.stringify(paymentId)}) before any request`, async () => {
        server.script([paymentAnswer(200)]);

        await assert.rejects(
          client[operation](paymentId),
          (error) => error instanceof ValidationError && error.status === 0 && error.code === 'payment_id_invalid',
        );
        assert.equal(server.requests().length, 0);
      });
    }
  }

  it('never follows a redirect, so the other host never sees the key', async () => {
    const otherHost = await startLocalServer();
    try {
      otherHost.script([paymentAnswer(200)]);
      server.script([{ status: 302, body: '', location: `${otherHost.baseUrl}/shop/payments/6f0b2a8e` }]);

      const refusal = await client.getPayment('6f0b2a8e').catch((error) => error);

      assert.equal(refusal.constructor, RadifError);
      assert.equal(refusal.status, 302);
      assert.equal(server.requests().length, 1);
      assert.equal(otherHost.requests().length, 0);
    } finally {
      await otherHost.stop();
    }
  });

  it('retries an answer cut off while reading, then ends as connection_failed', async () => {
    server.script([{ cutOffBody: true }, { cutOffBody: true }]);
    const oneRetryClient = new RadifClient(API_KEY, { baseUrl: server.baseUrl, maxRetries: 1 });

    await assert.rejects(
      oneRetryClient.getPayment('6f0b2a8e'),
      (error) => error instanceof ConnectionError && error.code === 'connection_failed' && error.status === 0,
    );
    assert.equal(server.requests().length, 2);
  });

  it('raises the base error with the body code for a status with no family', async () => {
    server.script([
      { status: 405, body: '{"error":{"code":"method_not_allowed","message":"no"}}' },
      { status: 413, body: 'too large', contentType: 'text/plain' },
    ]);

    const methodRefusal = await client.getPayment('p1').catch((error) => error);
    const sizeRefusal = await client.getPayment('p1').catch((error) => error);

    assert.equal(methodRefusal.constructor, RadifError);
    assert.deepEqual([methodRefusal.status, methodRefusal.code], [405, 'method_not_allowed']);
    assert.equal(sizeRefusal.constructor, RadifError);
    assert.deepEqual([sizeRefusal.status, sizeRefusal.code], [413, 'unknown']);
  });

  for (const status of [400, 401, 403, 404, 409, 422]) {
    it(`does not retry ${status}`, async () => {
      server.script([{ status, body: '{"error":{"code":"refused","message":"refused"}}' }, paymentAnswer(201)]);

      await assert.rejects(client.createPayment(ORDER_PARAMS, IDEMPOTENCY_KEY), (error) => error instanceof RadifError && error.status === status);
      assert.equal(server.requests().length, 1);
    });
  }

  describe('errors.json', () => {
    for (const [index, testCase] of loadConformance('errors').cases.entries()) {
      it(`#${index} HTTP ${testCase.status} ${testCase.code} raises ${testCase.kind}${testCase.retryable ? ' after a retry' : ''}`, async () => {
        const isRawBody = 'raw_body' in testCase;
        const errorAnswer = {
          status: testCase.status,
          body: isRawBody ? testCase.raw_body : JSON.stringify(testCase.body),
          contentType: isRawBody ? 'text/html' : 'application/json',
        };
        server.script([errorAnswer, errorAnswer]);
        const oneRetryClient = new RadifClient(API_KEY, { baseUrl: server.baseUrl, maxRetries: 1 });

        await assert.rejects(oneRetryClient.createPayment(ORDER_PARAMS, IDEMPOTENCY_KEY), (error) => {
          assert.ok(error instanceof ERROR_FAMILIES[testCase.kind], `${error.name} is not ${testCase.kind}`);
          assert.ok(error instanceof RadifError);
          assert.equal(error.status, testCase.status);
          assert.equal(error.code, testCase.code);
          assert.deepEqual(error.fields, testCase.body?.error?.fields ?? {});
          assert.equal(error.message, testCase.body?.error?.message ?? `Radif answered HTTP ${testCase.status}.`);
          return true;
        });

        const requests = server.requests();
        assert.equal(requests.length, testCase.retryable ? 2 : 1);
        assert.ok(requests.every((request) => request.headers['idempotency-key'] === IDEMPOTENCY_KEY));
      });
    }
  });
});
