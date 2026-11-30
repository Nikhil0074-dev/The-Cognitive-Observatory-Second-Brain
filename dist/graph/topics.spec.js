"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = require("node:test");
const node_assert_1 = __importDefault(require("node:assert"));
const topics_1 = require("./topics");
(0, node_test_1.test)('c-TF-IDF ranks distinctive terms first and drops words shared by every group', () => {
    const t = (0, topics_1.topicTerms)(new Map([['a', ['satellite imagery satellite sensor', 'imagery bands sensor ocean']], ['b', ['reward policy reward agent', 'policy agent ocean']]]));
    node_assert_1.default.strictEqual(t.get('a')[0].term, 'satellite');
    node_assert_1.default.strictEqual(t.get('b')[0].term, 'reward');
    node_assert_1.default.ok(t.get('a').find(x => x.term === 'ocean').score < t.get('a')[0].score);
    node_assert_1.default.ok(t.get('a').every(x => x.score <= 1));
});
(0, node_test_1.test)('emerging needs enough recent notes and a clearly higher recent share than the workspace', () => {
    node_assert_1.default.strictEqual((0, topics_1.isEmerging)(4, 5, 0.3), true);
    node_assert_1.default.strictEqual((0, topics_1.isEmerging)(4, 5, 0.9), false); // everything is new: nothing is "emerging"
    node_assert_1.default.strictEqual((0, topics_1.isEmerging)(2, 2, 0.1), false); // too few notes
    node_assert_1.default.strictEqual((0, topics_1.isEmerging)(3, 10, 0.1), false); // not mostly recent
});
