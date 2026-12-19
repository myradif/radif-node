import { randomInt } from 'node:crypto';

const IDEMPOTENCY_KEY_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const IDEMPOTENCY_KEY_LENGTH = 32;

/** Makes a new idempotency key: 32 random characters of `A-Z a-z 0-9`. */
export function newIdempotencyKey(): string {
  let key = '';
  for (let position = 0; position < IDEMPOTENCY_KEY_LENGTH; position++) {
    key += IDEMPOTENCY_KEY_ALPHABET[randomInt(IDEMPOTENCY_KEY_ALPHABET.length)];
  }
  return key;
}
