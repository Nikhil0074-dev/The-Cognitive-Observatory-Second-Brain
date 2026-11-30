"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.otpauth = exports.totp = exports.stepOf = exports.newSecret = exports.b32dec = exports.b32enc = void 0;
exports.hotp = hotp;
exports.verifyTotp = verifyTotp;
const crypto_1 = require("crypto");
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const b32enc = (buf) => { let bits = '', out = ''; for (const b of buf)
    bits += b.toString(2).padStart(8, '0'); for (let i = 0; i < bits.length; i += 5)
    out += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)]; return out; };
exports.b32enc = b32enc;
const b32dec = (s) => {
    let bits = '';
    for (const c of s.replace(/=+$/, '').toUpperCase()) {
        const v = B32.indexOf(c);
        if (v < 0)
            throw new Error('bad base32');
        bits += v.toString(2).padStart(5, '0');
    }
    const out = [];
    for (let i = 0; i + 8 <= bits.length; i += 8)
        out.push(parseInt(bits.slice(i, i + 8), 2));
    return Buffer.from(out);
};
exports.b32dec = b32dec;
const newSecret = () => (0, exports.b32enc)((0, crypto_1.randomBytes)(20));
exports.newSecret = newSecret;
/** RFC 4226 HOTP (HMAC-SHA1, dynamic truncation). */
function hotp(secret, counter, digits = 6) {
    const b = Buffer.alloc(8);
    b.writeBigUInt64BE(BigInt(counter));
    const h = (0, crypto_1.createHmac)('sha1', secret).update(b).digest(), o = h[h.length - 1] & 15;
    const code = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
    return String(code % 10 ** digits).padStart(digits, '0');
}
const stepOf = (t = Date.now()) => Math.floor(t / 30000);
exports.stepOf = stepOf;
const totp = (secretB32, t = Date.now()) => hotp((0, exports.b32dec)(secretB32), (0, exports.stepOf)(t));
exports.totp = totp;
/** Returns the matched 30s step (so callers can reject replays) or null. Accepts +-1 step of clock drift. */
function verifyTotp(secretB32, code, t = Date.now()) {
    if (!/^\d{6}$/.test(code))
        return null;
    for (let d = -1; d <= 1; d++) {
        const s = (0, exports.stepOf)(t) + d;
        if ((0, crypto_1.timingSafeEqual)(Buffer.from(hotp((0, exports.b32dec)(secretB32), s)), Buffer.from(code)))
            return s;
    }
    return null;
}
const otpauth = (email, secret) => `otpauth://totp/Observatory:${encodeURIComponent(email)}?secret=${secret}&issuer=Observatory&algorithm=SHA1&digits=6&period=30`;
exports.otpauth = otpauth;
