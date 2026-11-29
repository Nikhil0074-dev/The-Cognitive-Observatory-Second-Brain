import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
const key = () => Buffer.from((process.env.ENCRYPT_KEY || '').padEnd(32).slice(0, 32));
export const enc = (s: string) => { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key(), iv); const d = Buffer.concat([c.update(s, 'utf8'), c.final()]); return [iv, c.getAuthTag(), d].map(b => b.toString('base64')).join('.'); };
export const dec = (s: string) => { const [iv, tag, d] = s.split('.').map(x => Buffer.from(x, 'base64')); const c = createDecipheriv('aes-256-gcm', key(), iv); c.setAuthTag(tag); return Buffer.concat([c.update(d), c.final()]).toString('utf8'); };
