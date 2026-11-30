"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = require("node:test");
const node_assert_1 = __importDefault(require("node:assert"));
const ingestion_1 = require("./ingestion");
(0, node_test_1.test)('frontmatter tags (list, inline, single), title and hashtags', () => {
    const a = (0, ingestion_1.parseObsidian)('---\ntitle: "My Day"\ntags:\n  - journal\n  - \"#daily\"\n---\nBody #idea', 'x');
    node_assert_1.default.strictEqual(a.title, 'My Day');
    node_assert_1.default.deepStrictEqual(a.tags.sort(), ['daily', 'idea', 'journal']);
    node_assert_1.default.strictEqual(a.body, 'Body #idea');
    node_assert_1.default.deepStrictEqual((0, ingestion_1.parseObsidian)('---\ntags: [a, b]\n---\nx', 'f').tags, ['a', 'b']);
    node_assert_1.default.deepStrictEqual((0, ingestion_1.parseObsidian)('---\ntags: a, b\n---\nx', 'f').tags, ['a', 'b']);
});
(0, node_test_1.test)('wikilinks: aliases and headings become plain text, links collected, embeds dropped, headings are not tags', () => {
    const p = (0, ingestion_1.parseObsidian)('# Plan\nSee [[Incentive Design|incentives]] and [[Project Plan#Goals]]. ![[diagram.png]] [[Incentive Design]]', 'f');
    node_assert_1.default.strictEqual(p.title, 'Plan');
    node_assert_1.default.deepStrictEqual(p.links, ['Incentive Design', 'Project Plan']);
    node_assert_1.default.ok(p.body.includes('See incentives and Project Plan.'));
    node_assert_1.default.ok(!p.body.includes('[['));
    node_assert_1.default.ok(!p.body.includes('diagram.png'));
    node_assert_1.default.deepStrictEqual(p.tags, []);
});
(0, node_test_1.test)('falls back to the file name for the title', () => { node_assert_1.default.strictEqual((0, ingestion_1.parseObsidian)('just text', 'Some File').title, 'Some File'); });
