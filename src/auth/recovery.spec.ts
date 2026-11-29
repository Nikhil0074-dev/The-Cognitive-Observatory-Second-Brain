import { test } from 'node:test'; import assert from 'node:assert';
import { genCodes, hashCode, looksLikeRecovery, normalize } from './recovery';
test('codes are unique, well formed, and hashed independent of formatting', () => {
  const c = genCodes(); assert.strictEqual(c.length, 8); assert.strictEqual(new Set(c).size, 8);
  assert.ok(c.every(x => /^[A-Z2-7]{5}-[A-Z2-7]{5}$/.test(x)));
  assert.strictEqual(hashCode(c[0]), hashCode(c[0].toLowerCase().replace('-', ' ')));
  assert.notStrictEqual(hashCode(c[0]), hashCode(c[1]));
});
test('distinguishes recovery codes from 6-digit TOTP codes', () => {
  assert.ok(looksLikeRecovery('abcde-fghij')); assert.ok(!looksLikeRecovery('123456')); assert.ok(!looksLikeRecovery('abc'));
  assert.strictEqual(normalize(' ab-cd '), 'ABCD');
});
