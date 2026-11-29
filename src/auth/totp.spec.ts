import { test } from 'node:test'; import assert from 'node:assert';
import { b32dec, b32enc, hotp, newSecret, totp, verifyTotp } from './totp';
const rfc = Buffer.from('12345678901234567890');
test('RFC 6238 SHA1 test vectors (8 digits)', () => {
  assert.strictEqual(hotp(rfc, Math.floor(59 / 30), 8), '94287082');
  assert.strictEqual(hotp(rfc, Math.floor(1111111109 / 30), 8), '07081804');
  assert.strictEqual(hotp(rfc, Math.floor(2000000000 / 30), 8), '69279037');
});
test('base32 round trip', () => { const s = newSecret(); assert.strictEqual(b32enc(b32dec(s)), s); assert.strictEqual(b32dec(s).length, 20); });
test('verify accepts +-1 step, rejects far or malformed codes, returns the step', () => {
  const s = newSecret(), t = 1_700_000_000_000;
  assert.strictEqual(verifyTotp(s, totp(s, t), t), Math.floor(t / 30000));
  assert.ok(verifyTotp(s, totp(s, t + 30000), t) !== null);
  assert.strictEqual(verifyTotp(s, totp(s, t + 90000), t), null);
  assert.strictEqual(verifyTotp(s, 'abcdef', t), null); assert.strictEqual(verifyTotp(s, '12345', t), null);
});
