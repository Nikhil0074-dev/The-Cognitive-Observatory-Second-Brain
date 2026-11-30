"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.dec = exports.enc = void 0;
const crypto_1 = require("crypto");
const key = () => Buffer.from((process.env.ENCRYPT_KEY || '').padEnd(32).slice(0, 32));
const enc = (s) => { const iv = (0, crypto_1.randomBytes)(12), c = (0, crypto_1.createCipheriv)('aes-256-gcm', key(), iv); const d = Buffer.concat([c.update(s, 'utf8'), c.final()]); return [iv, c.getAuthTag(), d].map(b => b.toString('base64')).join('.'); };
exports.enc = enc;
const dec = (s) => { const [iv, tag, d] = s.split('.').map(x => Buffer.from(x, 'base64')); const c = (0, crypto_1.createDecipheriv)('aes-256-gcm', key(), iv); c.setAuthTag(tag); return Buffer.concat([c.update(d), c.final()]).toString('utf8'); };
exports.dec = dec;
