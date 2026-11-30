"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.topicTerms = topicTerms;
exports.isEmerging = isEmerging;
const STOP = new Set('the and for that with this from have are was were will your about into than then them they what when which their there been also more most such can not but you its our how why use used using one two note notes'.split(' '));
/** Class-based TF-IDF (the keyword step of BERTopic) over groups of documents: terms frequent in one group and rare in the others. */
function topicTerms(groups, top = 8) {
    const tf = new Map(), df = new Map();
    for (const [g, docs] of groups) {
        const f = new Map();
        for (const w of docs.join(' ').toLowerCase().match(/[a-z]{4,}/g) || [])
            if (!STOP.has(w))
                f.set(w, (f.get(w) || 0) + 1);
        tf.set(g, f);
        f.forEach((_, w) => df.set(w, (df.get(w) || 0) + 1));
    }
    const K = groups.size, out = new Map();
    for (const [g, f] of tf) {
        const scored = [...f].map(([w, n]) => ({ term: w, score: n * (Math.log(K / df.get(w)) + 0.05) })).sort((a, b) => b.score - a.score).slice(0, top);
        const max = scored[0]?.score || 1;
        out.set(g, scored.map(s => ({ term: s.term, score: +(s.score / max).toFixed(2) })));
    }
    return out;
}
/** A topic is "emerging" when most of its notes are recent AND it is clearly more recent than the workspace as a whole. */
function isEmerging(recent, size, overallRecentShare, minRecent = 3) {
    const share = size ? recent / size : 0;
    return recent >= minRecent && share >= 0.6 && share >= 1.5 * overallRecentShare;
}
