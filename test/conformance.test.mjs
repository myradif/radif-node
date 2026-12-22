import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ConfigurationError,
  isFinal,
  matchPayment,
  parsePayment,
  PRODUCTION_BASE_URL,
  RadifClient,
  SANDBOX_BASE_URL,
  SignatureVerificationError,
  UnexpectedResponseError,
  verifyMessage,
} from '../dist/esm/index.js';
import { createHmac } from 'node:crypto';
import { loadConformance } from './support/conformance.mjs';

describe('signatures.json', () => {
  const kit = loadConformance('signatures');

  for (const testCase of kit.cases) {
    it(`${testCase.name}: ${testCase.expect}`, () => {
      const verify = () =>
        verifyMessage(Buffer.from(testCase.body, 'utf8'), testCase.header, kit.secret, {
          tolerance: kit.tolerance_seconds,
          now: () => new Date(testCase.now * 1000),
        });

      if (testCase.expect === 'valid') {
        const event = verify();
        const decodedBody = JSON.parse(testCase.body);
        assert.equal(event.id, decodedBody.id);
        assert.equal(event.type, decodedBody.type);
        assert.equal(event.createdAt.toISOString(), new Date(decodedBody.created_at).toISOString());
        assert.equal(event.payment.id, decodedBody.data.id);
        assert.equal(event.payment.description, decodedBody.data.description);
        return;
      }

      assert.throws(verify, (error) => error instanceof SignatureVerificationError && error.reason === testCase.expect);
    });
  }

  it('takes a string body as its UTF-8 bytes', () => {
    const persianCase = kit.cases[1];
    const event = verifyMessage(persianCase.body, persianCase.header, kit.secret, { now: () => new Date(persianCase.now * 1000) });
    assert.equal(event.payment.description, JSON.parse(persianCase.body).data.description);
  });

  it('has a default tolerance of five minutes', () => {
    const [testCase] = kit.cases;
    const signedAt = Number(testCase.header.split(',')[0].slice(2));
    const verifyAt = (seconds) => () => verifyMessage(testCase.body, testCase.header, kit.secret, { now: () => new Date(seconds * 1000) });

    assert.doesNotThrow(verifyAt(signedAt + 300));
    assert.throws(verifyAt(signedAt + 301), (error) => error.reason === 'stale');
  });

  it('refuses a missing header as malformed', () => {
    const [testCase] = kit.cases;
    assert.throws(() => verifyMessage(testCase.body, undefined, kit.secret), (error) => error.reason === 'malformed');
  });

  it('refuses a verified body that is not an event as a mismatch', () => {
    const timestamp = '1765792992';
    const body = '{"hello":"world"}';
    const header = `t=${timestamp},v1=${createHmac('sha256', kit.secret).update(`${timestamp}.${body}`).digest('hex')}`;

    assert.throws(
      () => verifyMessage(body, header, kit.secret, { now: () => new Date(Number(timestamp) * 1000) }),
      (error) => error instanceof SignatureVerificationError && error.reason === 'mismatch' && error.code === 'signature_mismatch' && error.status === 0,
    );
  });

  it('refuses an empty secret before any check', () => {
    const [testCase] = kit.cases;
    const timestamp = testCase.header.split(',')[0].slice(2);
    const header = `t=${timestamp},v1=${createHmac('sha256', '').update(`${timestamp}.${testCase.body}`).digest('hex')}`;

    assert.throws(
      () => verifyMessage(testCase.body, header, '', { now: () => new Date(Number(timestamp) * 1000) }),
      (error) => error instanceof SignatureVerificationError && error.reason === 'secret_missing' && error.code === 'signature_secret_missing' && error.status === 0,
    );
  });

  it('is offered on the client too', () => {
    assert.equal(RadifClient.verifyMessage, verifyMessage);
    assert.equal(RadifClient.matchPayment, matchPayment);
  });
});

describe('payments.json', () => {
  const { payments } = loadConformance('payments');

  for (const [name, body] of Object.entries(payments)) {
    it(`${name} parses with every field kept`, () => {
      const payment = parsePayment(body);
      assert.deepEqual(payment, {
        id: body.id,
        orderId: body.order_id,
        amount: body.amount,
        currency: body.currency,
        amountToman: body.amount_toman,
        state: body.state,
        checkoutUrl: body.checkout_url,
        returnUrl: body.return_url,
        description: body.description,
        createdAt: new Date(body.created_at),
        expiresAt: new Date(body.expires_at),
        paidAt: body.paid_at === null ? null : new Date(body.paid_at),
        reference: body.reference,
      });
    });
  }

  it('keeps an unknown state as its string, not final', () => {
    const payment = parsePayment(payments.unknown_state_and_fields);
    assert.equal(payment.state, 'on_hold');
    assert.equal(isFinal(payment), false);
  });

  it('calls paid final and pending not', () => {
    assert.equal(isFinal(parsePayment(payments.paid)), true);
    assert.equal(isFinal(parsePayment(payments.pending)), false);
  });
});

describe('matching.json', () => {
  const kit = loadConformance('matching');
  const expected = {
    paymentId: kit.expected.payment_id,
    orderId: kit.expected.order_id,
    amount: kit.expected.amount,
    currency: kit.expected.currency,
  };

  const unparsedPayment = (body) => ({
    id: body.id,
    orderId: body.order_id,
    amount: body.amount,
    currency: body.currency,
    state: body.state,
  });

  for (const testCase of kit.cases) {
    it(`${testCase.name}: ${testCase.verdict}`, () => {
      if (testCase.wrong_type) {
        assert.throws(() => parsePayment(testCase.payment), UnexpectedResponseError);
      } else {
        const result = matchPayment(parsePayment(testCase.payment), expected);
        assert.equal(result.verdict, testCase.verdict);
        assert.deepEqual(result.mismatched, testCase.mismatched);
      }

      const resultWithoutParsing = matchPayment(unparsedPayment(testCase.payment), expected);
      assert.equal(resultWithoutParsing.verdict, testCase.verdict);
      assert.deepEqual(resultWithoutParsing.mismatched, testCase.mismatched);
    });
  }
});

describe('environments.json', () => {
  const kit = loadConformance('environments');
  const paymentBody = JSON.stringify(loadConformance('payments').payments.pending);

  it('names the same production and sandbox addresses', () => {
    assert.equal(PRODUCTION_BASE_URL, kit.production_base_url);
    assert.equal(SANDBOX_BASE_URL, kit.sandbox_base_url);
  });

  for (const testCase of kit.cases) {
    it(`${testCase.name}: ${testCase.error ?? testCase.base_url}`, async () => {
      const urls = [];
      const options = {
        fetch: async (url) => {
          urls.push(url);
          return new Response(paymentBody, { status: 200 });
        },
      };
      if ('given_base_url' in testCase) options.baseUrl = testCase.given_base_url;
      if ('sandbox' in testCase) options.sandbox = testCase.sandbox;

      if (testCase.error !== undefined) {
        assert.throws(
          () => new RadifClient(testCase.api_key, options),
          (error) =>
            error instanceof ConfigurationError &&
            error.code === testCase.error &&
            error.status === 0 &&
            !error.message.includes(testCase.api_key),
        );
        return;
      }
      await new RadifClient(testCase.api_key, options).getPayment('p1');
      assert.deepEqual(urls, [`${testCase.base_url}/shop/payments/p1`]);
    });
  }
});
