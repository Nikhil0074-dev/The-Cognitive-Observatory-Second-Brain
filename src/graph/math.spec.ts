import { test } from 'node:test'; import assert from 'node:assert';
import { kmeans, pagerank } from './math';
test('kmeans separates two obvious groups', () => {
  const v = [[1, 0], [0.99, 0.1], [0.98, 0.05], [0, 1], [0.1, 0.99], [0.05, 0.98]];
  const { assign } = kmeans(v, 2);
  assert.strictEqual(assign[0], assign[1]); assert.strictEqual(assign[3], assign[4]); assert.notStrictEqual(assign[0], assign[3]);
});
test('pagerank ranks the hub highest', () => {
  const pr = pagerank(['hub', 'a', 'b', 'c'], [['hub', 'a'], ['hub', 'b'], ['hub', 'c']]);
  assert.strictEqual(pr.get('hub'), 1); assert.ok(pr.get('a')! < 1);
});
import { louvain } from './math';
test('louvain finds two cliques joined by a weak bridge', () => {
  const e: [number, number, number][] = [];
  for (const g of [[0, 1, 2, 3], [4, 5, 6, 7]]) for (const a of g) for (const b of g) if (a < b) e.push([a, b, 1]);
  e.push([3, 4, 0.1]);
  const c = louvain(8, e);
  assert.strictEqual(new Set(c).size, 2); assert.strictEqual(c[0], c[3]); assert.strictEqual(c[4], c[7]); assert.notStrictEqual(c[0], c[4]);
});
test('louvain keeps disconnected nodes separate and handles empty graphs', () => {
  assert.deepStrictEqual(louvain(3, []), [0, 1, 2]);
  const c = louvain(5, [[0, 1, 1], [1, 2, 1], [0, 2, 1]]); assert.strictEqual(c[0], c[1]); assert.notStrictEqual(c[0], c[3]); assert.notStrictEqual(c[3], c[4]);
});
test('louvain separates three triangles linked in a ring', () => {
  const e: [number, number, number][] = [];
  [[0, 1, 2], [3, 4, 5], [6, 7, 8]].forEach(t => { e.push([t[0], t[1], 1], [t[1], t[2], 1], [t[0], t[2], 1]); });
  e.push([2, 3, 0.2], [5, 6, 0.2], [8, 0, 0.2]);
  assert.strictEqual(new Set(louvain(9, e)).size, 3);
});
