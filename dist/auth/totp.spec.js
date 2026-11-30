"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = require("node:test");
const node_assert_1 = __importDefault(require("node:assert"));
const totp_1 = require("./totp");
const rfc = Buffer.from('12345678901234567890');
(0, node_test_1.test)('RFC 6238 SHA1 test vectors (8 digits)', () => {
    node_assert_1.default.strictEqual((0, totp_1.hotp)(rfc, Math.floor(59 / 30), 8), '94287082');
    node_assert_1.default.strictEqual((0, totp_1.hotp)(rfc, Math.floor(1111111109 / 30), 8), '07081804');
    node_assert_1.default.strictEqual((0, totp_1.hotp)(rfc, Math.floor(2000000000 / 30), 8), '69279037');
});
(0, node_test_1.test)('base32 round trip', () => { const s = (0, totp_1.newSecret)(); node_assert_1.default.strictEqual((0, totp_1.b32enc)((0, totp_1.b32dec)(s)), s); node_assert_1.default.strictEqual((0, totp_1.b32dec)(s).length, 20); });
(0, node_test_1.test)('verify accepts +-1 step, rejects far or malformed codes, returns the step', () => {
    const s = (0, totp_1.newSecret)(), t = 1_700_000_000_000;
    node_assert_1.default.strictEqual((0, totp_1.verifyTotp)(s, (0, totp_1.totp)(s, t), t), Math.floor(t / 30000));
    node_assert_1.default.ok((0, totp_1.verifyTotp)(s, (0, totp_1.totp)(s, t + 30000), t) !== null);
    node_assert_1.default.strictEqual((0, totp_1.verifyTotp)(s, (0, totp_1.totp)(s, t + 90000), t), null);
    node_assert_1.default.strictEqual((0, totp_1.verifyTotp)(s, 'abcdef', t), null);
    node_assert_1.default.strictEqual((0, totp_1.verifyTotp)(s, '12345', t), null);
});
