"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.chunkText = chunkText;
const tok = (s) => Math.ceil(s.trim().split(/\s+/).filter(Boolean).length * 1.3);
/** Structure-aware chunking: headings start a new section, paragraphs are packed to 200-500 tokens, 50-token overlap. */
function chunkText(text, max = 500, min = 200, overlap = 50) {
    const units = [];
    for (const p of text.replace(/\r/g, '').split(/\n{2,}/).map(s => s.trim()).filter(Boolean)) {
        if (tok(p) <= max) {
            units.push(p);
            continue;
        }
        let cur = '';
        for (const s of p.split(/(?<=[.!?])\s+/)) {
            if (tok(cur + ' ' + s) > max && cur) {
                units.push(cur);
                cur = '';
            }
            cur += (cur ? ' ' : '') + s;
        }
        if (cur)
            units.push(cur);
    }
    const out = [];
    let buf = '';
    const flush = () => {
        if (!buf.trim())
            return;
        out.push({ text: buf.trim(), tokens: tok(buf) });
        const w = buf.trim().split(/\s+/);
        buf = w.slice(-Math.floor(overlap / 1.3)).join(' ');
    };
    for (const u of units) {
        const heading = /^#{1,6}\s/.test(u);
        if (buf && (tok(buf + '\n\n' + u) > max || (heading && tok(buf) >= min)))
            flush();
        buf += (buf ? '\n\n' : '') + u;
    }
    if (buf.trim() && (!out.length || tok(buf) > overlap + 5))
        out.push({ text: buf.trim(), tokens: tok(buf) });
    return out;
}
