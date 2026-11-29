import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export const b32enc = (buf: Buffer) => { let bits = '', out = ''; for (const b of buf) bits += b.toString(2).padStart(8, '0'); for (let i = 0; i < bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)]; return out; };
export const b32dec = (s: string) => {
  let bits = ''; for (const c of s.replace(/=+$/, '').toUpperCase()) { const v = B32.indexOf(c); if (v < 0) throw new Error('bad base32'); bits += v.toString(2).padStart(5, '0'); }
  const out: number[] = []; for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2)); return Buffer.from(out);
};
export const newSecret = () => b32enc(randomBytes(20));

/** RFC 4226 HOTP (HMAC-SHA1, dynamic truncation). */
export function hotp(secret: Buffer, counter: number, digits = 6) {
  const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(counter));
  const h = createHmac('sha1', secret).update(b).digest(), o = h[h.length - 1] & 15;
  const code = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(code % 10 ** digits).padStart(digits, '0');
}
export const stepOf = (t = Date.now()) => Math.floor(t / 30000);
export const totp = (secretB32: string, t = Date.now()) => hotp(b32dec(secretB32), stepOf(t));

/** Returns the matched 30s step (so callers can reject replays) or null. Accepts +-1 step of clock drift. */
export function verifyTotp(secretB32: string, code: string, t = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  for (let d = -1; d <= 1; d++) { const s = stepOf(t) + d; if (timingSafeEqual(Buffer.from(hotp(b32dec(secretB32), s)), Buffer.from(code))) return s; }
  return null;
}
export const otpauth = (email: string, secret: string) => `otpauth://totp/Observatory:${encodeURIComponent(email)}?secret=${secret}&issuer=Observatory&algorithm=SHA1&digits=6&period=30`;
