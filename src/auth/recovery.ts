import { createHmac, randomBytes } from 'crypto';
const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
/** 8 one-time codes like ABCDE-FGHIJ (50 bits each). Only keyed hashes are stored. */
export const genCodes = (n = 8) => Array.from({ length: n }, () => { const b = randomBytes(10); const s = [...b].map(x => A[x % 32]).join(''); return `${s.slice(0, 5)}-${s.slice(5)}`; });
export const normalize = (c: string) => String(c || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
export const looksLikeRecovery = (c: string) => normalize(c).length === 10 && !/^\d{6}$/.test(String(c).trim());
export const hashCode = (c: string) => createHmac('sha256', process.env.ENCRYPT_KEY || '').update(normalize(c)).digest('hex');
