"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = require("node:test");
const node_assert_1 = __importDefault(require("node:assert"));
const roles_1 = require("./roles");
(0, node_test_1.test)('role hierarchy: viewer < editor < owner', () => {
    node_assert_1.default.doesNotThrow(() => (0, roles_1.need)({ user: { role: 'owner' } }, 'editor'));
    node_assert_1.default.doesNotThrow(() => (0, roles_1.need)({ user: { role: 'editor' } }, 'editor'));
    node_assert_1.default.throws(() => (0, roles_1.need)({ user: { role: 'viewer' } }, 'editor'));
    node_assert_1.default.throws(() => (0, roles_1.need)({ user: { role: 'editor' } }, 'owner'));
    node_assert_1.default.throws(() => (0, roles_1.need)({ user: {} }, 'viewer'));
});
