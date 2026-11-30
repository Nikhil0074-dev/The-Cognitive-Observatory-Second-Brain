"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = require("node:test");
const node_assert_1 = __importDefault(require("node:assert"));
const util_1 = require("./util");
(0, node_test_1.test)('citedOnly keeps cited sources', () => {
    const c = [{ n: 1 }, { n: 2 }, { n: 3 }];
    node_assert_1.default.deepStrictEqual((0, util_1.citedOnly)('Yes [1] and [3].', c), [{ n: 1 }, { n: 3 }]);
    node_assert_1.default.strictEqual((0, util_1.citedOnly)('no cites', c).length, 3);
});
(0, node_test_1.test)('cleanHistory drops bad roles and truncates', () => {
    const h = (0, util_1.cleanHistory)([{ role: 'system', content: 'x' }, { role: 'user', content: 'a'.repeat(5000) }, { role: 'assistant', content: 'ok' }]);
    node_assert_1.default.strictEqual(h.length, 2);
    node_assert_1.default.strictEqual(h[0].content.length, 2000);
});
