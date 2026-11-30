"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = require("node:test");
const node_assert_1 = __importDefault(require("node:assert"));
const math_1 = require("./math");
(0, node_test_1.test)('kmeans separates two obvious groups', () => {
    const v = [[1, 0], [0.99, 0.1], [0.98, 0.05], [0, 1], [0.1, 0.99], [0.05, 0.98]];
    const { assign } = (0, math_1.kmeans)(v, 2);
    node_assert_1.default.strictEqual(assign[0], assign[1]);
    node_assert_1.default.strictEqual(assign[3], assign[4]);
    node_assert_1.default.notStrictEqual(assign[0], assign[3]);
});
(0, node_test_1.test)('pagerank ranks the hub highest', () => {
    const pr = (0, math_1.pagerank)(['hub', 'a', 'b', 'c'], [['hub', 'a'], ['hub', 'b'], ['hub', 'c']]);
    node_assert_1.default.strictEqual(pr.get('hub'), 1);
    node_assert_1.default.ok(pr.get('a') < 1);
});
const math_2 = require("./math");
(0, node_test_1.test)('louvain finds two cliques joined by a weak bridge', () => {
    const e = [];
    for (const g of [[0, 1, 2, 3], [4, 5, 6, 7]])
        for (const a of g)
            for (const b of g)
                if (a < b)
                    e.push([a, b, 1]);
    e.push([3, 4, 0.1]);
    const c = (0, math_2.louvain)(8, e);
    node_assert_1.default.strictEqual(new Set(c).size, 2);
    node_assert_1.default.strictEqual(c[0], c[3]);
    node_assert_1.default.strictEqual(c[4], c[7]);
    node_assert_1.default.notStrictEqual(c[0], c[4]);
});
(0, node_test_1.test)('louvain keeps disconnected nodes separate and handles empty graphs', () => {
    node_assert_1.default.deepStrictEqual((0, math_2.louvain)(3, []), [0, 1, 2]);
    const c = (0, math_2.louvain)(5, [[0, 1, 1], [1, 2, 1], [0, 2, 1]]);
    node_assert_1.default.strictEqual(c[0], c[1]);
    node_assert_1.default.notStrictEqual(c[0], c[3]);
    node_assert_1.default.notStrictEqual(c[3], c[4]);
});
(0, node_test_1.test)('louvain separates three triangles linked in a ring', () => {
    const e = [];
    [[0, 1, 2], [3, 4, 5], [6, 7, 8]].forEach(t => { e.push([t[0], t[1], 1], [t[1], t[2], 1], [t[0], t[2], 1]); });
    e.push([2, 3, 0.2], [5, 6, 0.2], [8, 0, 0.2]);
    node_assert_1.default.strictEqual(new Set((0, math_2.louvain)(9, e)).size, 3);
});
