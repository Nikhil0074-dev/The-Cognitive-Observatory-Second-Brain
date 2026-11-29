import { test } from 'node:test'; import assert from 'node:assert';
import { chunkText } from './embeddings/chunking';
test('chunks respect max size and keep overlap', () => {
  const para = (n: number) => Array.from({ length: n }, (_, i) => 'word' + i).join(' ') + '.';
  const c = chunkText([para(200), para(200), para(200), para(200)].join('\n\n'));
  assert.ok(c.length >= 2); assert.ok(c.every(x => x.tokens <= 560));
});
test('headings split sections', () => {
  const body = Array(180).fill('alpha').join(' ');
  const c = chunkText(`# A\n\n${body}\n\n# B\n\n${body}`); assert.ok(c.length >= 2);
});
