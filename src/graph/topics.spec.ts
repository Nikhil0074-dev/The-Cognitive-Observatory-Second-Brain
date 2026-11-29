import { test } from 'node:test'; import assert from 'node:assert';
import { isEmerging, topicTerms } from './topics';
test('c-TF-IDF ranks distinctive terms first and drops words shared by every group', () => {
  const t = topicTerms(new Map([['a', ['satellite imagery satellite sensor', 'imagery bands sensor ocean']], ['b', ['reward policy reward agent', 'policy agent ocean']]]));
  assert.strictEqual(t.get('a')![0].term, 'satellite'); assert.strictEqual(t.get('b')![0].term, 'reward');
  assert.ok(t.get('a')!.find(x => x.term === 'ocean')!.score < t.get('a')![0].score);
  assert.ok(t.get('a')!.every(x => x.score <= 1));
});
test('emerging needs enough recent notes and a clearly higher recent share than the workspace', () => {
  assert.strictEqual(isEmerging(4, 5, 0.3), true);
  assert.strictEqual(isEmerging(4, 5, 0.9), false);   // everything is new: nothing is "emerging"
  assert.strictEqual(isEmerging(2, 2, 0.1), false);   // too few notes
  assert.strictEqual(isEmerging(3, 10, 0.1), false);  // not mostly recent
});
