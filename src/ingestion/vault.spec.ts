import { test } from 'node:test'; import assert from 'node:assert';
import { parseObsidian } from './ingestion';
test('frontmatter tags (list, inline, single), title and hashtags', () => {
  const a = parseObsidian('---\ntitle: "My Day"\ntags:\n  - journal\n  - \"#daily\"\n---\nBody #idea', 'x');
  assert.strictEqual(a.title, 'My Day'); assert.deepStrictEqual(a.tags.sort(), ['daily', 'idea', 'journal']); assert.strictEqual(a.body, 'Body #idea');
  assert.deepStrictEqual(parseObsidian('---\ntags: [a, b]\n---\nx', 'f').tags, ['a', 'b']);
  assert.deepStrictEqual(parseObsidian('---\ntags: a, b\n---\nx', 'f').tags, ['a', 'b']);
});
test('wikilinks: aliases and headings become plain text, links collected, embeds dropped, headings are not tags', () => {
  const p = parseObsidian('# Plan\nSee [[Incentive Design|incentives]] and [[Project Plan#Goals]]. ![[diagram.png]] [[Incentive Design]]', 'f');
  assert.strictEqual(p.title, 'Plan'); assert.deepStrictEqual(p.links, ['Incentive Design', 'Project Plan']);
  assert.ok(p.body.includes('See incentives and Project Plan.')); assert.ok(!p.body.includes('[[')); assert.ok(!p.body.includes('diagram.png')); assert.deepStrictEqual(p.tags, []);
});
test('falls back to the file name for the title', () => { assert.strictEqual(parseObsidian('just text', 'Some File').title, 'Some File'); });
