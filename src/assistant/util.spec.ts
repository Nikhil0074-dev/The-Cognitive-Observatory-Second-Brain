import { test } from 'node:test'; import assert from 'node:assert';
import { citedOnly, cleanHistory } from './util';
test('citedOnly keeps cited sources', () => {
  const c = [{ n: 1 }, { n: 2 }, { n: 3 }];
  assert.deepStrictEqual(citedOnly('Yes [1] and [3].', c), [{ n: 1 }, { n: 3 }]);
  assert.strictEqual(citedOnly('no cites', c).length, 3);
});
test('cleanHistory drops bad roles and truncates', () => {
  const h = cleanHistory([{ role: 'system', content: 'x' }, { role: 'user', content: 'a'.repeat(5000) }, { role: 'assistant', content: 'ok' }]);
  assert.strictEqual(h.length, 2); assert.strictEqual(h[0].content.length, 2000);
});
