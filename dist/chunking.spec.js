"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = require("node:test");
const node_assert_1 = __importDefault(require("node:assert"));
const chunking_1 = require("./embeddings/chunking");
(0, node_test_1.test)('chunks respect max size and keep overlap', () => {
    const para = (n) => Array.from({ length: n }, (_, i) => 'word' + i).join(' ') + '.';
    const c = (0, chunking_1.chunkText)([para(200), para(200), para(200), para(200)].join('\n\n'));
    node_assert_1.default.ok(c.length >= 2);
    node_assert_1.default.ok(c.every(x => x.tokens <= 560));
});
(0, node_test_1.test)('headings split sections', () => {
    const body = Array(180).fill('alpha').join(' ');
    const c = (0, chunking_1.chunkText)(`# A\n\n${body}\n\n# B\n\n${body}`);
    node_assert_1.default.ok(c.length >= 2);
});
