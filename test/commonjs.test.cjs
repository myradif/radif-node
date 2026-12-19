const assert = require('node:assert/strict');
const { test } = require('node:test');

test('the CommonJS build loads with the same surface', () => {
  const radif = require('../dist/cjs/index.js');
  const { version } = require('../package.json');

  assert.equal(radif.VERSION, version);
  assert.equal(typeof radif.RadifClient, 'function');
  assert.equal(typeof radif.verifyMessage, 'function');
  assert.equal(typeof radif.matchPayment, 'function');
  assert.equal(typeof radif.newIdempotencyKey, 'function');
  assert.ok(new radif.ServerError('busy', { status: 503 }) instanceof radif.RadifError);
});
