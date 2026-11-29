import { test } from 'node:test'; import assert from 'node:assert';
import { htmlToText, zoteroText } from './connectors';
test('htmlToText strips tags and decodes entities', () => {
  assert.strictEqual(htmlToText('<p>Fish &amp; chips</p><p>2 &lt; 3</p>'), 'Fish & chips\n2 < 3');
  assert.strictEqual(htmlToText('<div>a<br/>b</div>'), 'a\nb');
});
test('zoteroText builds a readable note and skips empty fields', () => {
  const t = zoteroText({ title: 'Attention Is All You Need', creators: [{ firstName: 'Ashish', lastName: 'Vaswani' }, { name: 'Noam Shazeer' }], date: '2017', DOI: '10.1/x', abstractNote: 'We propose the Transformer.', tags: [{ tag: 'nlp' }, { tag: 'ml' }] }, ['great paper']);
  assert.ok(t.startsWith('# Attention Is All You Need')); assert.ok(t.includes('Authors: Ashish Vaswani; Noam Shazeer')); assert.ok(t.includes('https://doi.org/10.1/x'));
  assert.ok(t.includes('Tags: nlp, ml')); assert.ok(t.includes('Note: great paper')); assert.ok(!t.includes('Published in'));
});
test('htmlToText drops head, style and script content (OneNote pages)', () => {
  assert.strictEqual(htmlToText('<html><head><title>T</title><style>p{}</style></head><body><script>x()</script><p>Hello</p></body></html>'), 'Hello');
});
test('htmlToText keeps table cells apart', () => { assert.strictEqual(htmlToText('<table><tr><td>epoch</td><td>loss</td></tr><tr><td>1</td><td>0.9</td></tr></table>'), 'epoch loss\n1 0.9'); });
