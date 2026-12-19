import assert from 'node:assert/strict';
import { it } from 'node:test';
import { newIdempotencyKey, RadifClient } from '../dist/esm/index.js';

const { RADIF_SANDBOX_KEY: sandboxKey, RADIF_SANDBOX_RETURN_URL: sandboxReturnUrl, RADIF_SANDBOX_BASE_URL: sandboxBaseUrl } = process.env;
const skipReason = sandboxKey && sandboxReturnUrl ? false : 'RADIF_SANDBOX_KEY and RADIF_SANDBOX_RETURN_URL are not both set';

it('creates, reads and cancels one payment on the real sandbox', { skip: skipReason }, async () => {
  const client = new RadifClient(sandboxKey, { baseUrl: sandboxBaseUrl || undefined });
  const params = {
    orderId: `sdk-node-${Date.now()}`,
    amount: 10000,
    currency: 'IRT',
    returnUrl: sandboxReturnUrl,
    description: 'radif-node sandbox test',
  };
  const idempotencyKey = newIdempotencyKey();

  const created = await client.createPayment(params, idempotencyKey);
  const createdAgain = await client.createPayment(params, idempotencyKey);
  const read = await client.getPayment(created.id);
  const canceled = await client.cancelPayment(created.id);

  assert.equal(created.state, 'pending');
  assert.equal(createdAgain.id, created.id);
  assert.equal(read.orderId, params.orderId);
  assert.equal(canceled.state, 'canceled');
});
