"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.esc = void 0;
exports.citedOnly = citedOnly;
exports.cleanHistory = cleanHistory;
const esc = (s) => String(s ?? '').replace(/[<>"]/g, '');
exports.esc = esc;
/** Keep only the sources the answer actually cites ([1], [2]...); if it cites none, keep all. */
function citedOnly(answer, cites) {
    const used = new Set([...answer.matchAll(/\[(\d+)\]/g)].map(m => +m[1]));
    return used.size ? cites.filter(c => used.has(c.n)) : cites;
}
function cleanHistory(h) {
    return (Array.isArray(h) ? h : []).filter(m => (m?.role === 'user' || m?.role === 'assistant') && typeof m.content === 'string').slice(-6).map(m => ({ role: m.role, content: m.content.slice(0, 2000) }));
}
