"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.hashCode = exports.looksLikeRecovery = exports.normalize = exports.genCodes = void 0;
const crypto_1 = require("crypto");
const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
/** 8 one-time codes like ABCDE-FGHIJ (50 bits each). Only keyed hashes are stored. */
const genCodes = (n = 8) => Array.from({ length: n }, () => { const b = (0, crypto_1.randomBytes)(10); const s = [...b].map(x => A[x % 32]).join(''); return `${s.slice(0, 5)}-${s.slice(5)}`; });
exports.genCodes = genCodes;
const normalize = (c) => String(c || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
exports.normalize = normalize;
const looksLikeRecovery = (c) => (0, exports.normalize)(c).length === 10 && !/^\d{6}$/.test(String(c).trim());
exports.looksLikeRecovery = looksLikeRecovery;
const hashCode = (c) => (0, crypto_1.createHmac)('sha256', process.env.ENCRYPT_KEY || '').update((0, exports.normalize)(c)).digest('hex');
exports.hashCode = hashCode;
