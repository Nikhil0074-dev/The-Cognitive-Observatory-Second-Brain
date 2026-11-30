"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = require("node:test");
const node_assert_1 = __importDefault(require("node:assert"));
const recovery_1 = require("./recovery");
(0, node_test_1.test)('codes are unique, well formed, and hashed independent of formatting', () => {
    const c = (0, recovery_1.genCodes)();
    node_assert_1.default.strictEqual(c.length, 8);
    node_assert_1.default.strictEqual(new Set(c).size, 8);
    node_assert_1.default.ok(c.every(x => /^[A-Z2-7]{5}-[A-Z2-7]{5}$/.test(x)));
    node_assert_1.default.strictEqual((0, recovery_1.hashCode)(c[0]), (0, recovery_1.hashCode)(c[0].toLowerCase().replace('-', ' ')));
    node_assert_1.default.notStrictEqual((0, recovery_1.hashCode)(c[0]), (0, recovery_1.hashCode)(c[1]));
});
(0, node_test_1.test)('distinguishes recovery codes from 6-digit TOTP codes', () => {
    node_assert_1.default.ok((0, recovery_1.looksLikeRecovery)('abcde-fghij'));
    node_assert_1.default.ok(!(0, recovery_1.looksLikeRecovery)('123456'));
    node_assert_1.default.ok(!(0, recovery_1.looksLikeRecovery)('abc'));
    node_assert_1.default.strictEqual((0, recovery_1.normalize)(' ab-cd '), 'ABCD');
});
