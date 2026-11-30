"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = require("node:test");
const node_assert_1 = __importDefault(require("node:assert"));
const connectors_1 = require("./connectors");
(0, node_test_1.test)('htmlToText strips tags and decodes entities', () => {
    node_assert_1.default.strictEqual((0, connectors_1.htmlToText)('<p>Fish &amp; chips</p><p>2 &lt; 3</p>'), 'Fish & chips\n2 < 3');
    node_assert_1.default.strictEqual((0, connectors_1.htmlToText)('<div>a<br/>b</div>'), 'a\nb');
});
(0, node_test_1.test)('zoteroText builds a readable note and skips empty fields', () => {
    const t = (0, connectors_1.zoteroText)({ title: 'Attention Is All You Need', creators: [{ firstName: 'Ashish', lastName: 'Vaswani' }, { name: 'Noam Shazeer' }], date: '2017', DOI: '10.1/x', abstractNote: 'We propose the Transformer.', tags: [{ tag: 'nlp' }, { tag: 'ml' }] }, ['great paper']);
    node_assert_1.default.ok(t.startsWith('# Attention Is All You Need'));
    node_assert_1.default.ok(t.includes('Authors: Ashish Vaswani; Noam Shazeer'));
    node_assert_1.default.ok(t.includes('https://doi.org/10.1/x'));
    node_assert_1.default.ok(t.includes('Tags: nlp, ml'));
    node_assert_1.default.ok(t.includes('Note: great paper'));
    node_assert_1.default.ok(!t.includes('Published in'));
});
(0, node_test_1.test)('htmlToText drops head, style and script content (OneNote pages)', () => {
    node_assert_1.default.strictEqual((0, connectors_1.htmlToText)('<html><head><title>T</title><style>p{}</style></head><body><script>x()</script><p>Hello</p></body></html>'), 'Hello');
});
(0, node_test_1.test)('htmlToText keeps table cells apart', () => { node_assert_1.default.strictEqual((0, connectors_1.htmlToText)('<table><tr><td>epoch</td><td>loss</td></tr><tr><td>1</td><td>0.9</td></tr></table>'), 'epoch loss\n1 0.9'); });
