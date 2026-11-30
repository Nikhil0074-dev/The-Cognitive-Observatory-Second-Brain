"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.kmeans = kmeans;
exports.pagerank = pagerank;
exports.louvain = louvain;
/** K-means with k-means++ init and a seeded RNG (deterministic). Vectors should be L2-normalised (=> cosine). */
function kmeans(vecs, k, iters = 40) {
    let seed = 42;
    const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
    const dist = (a, b) => { let d = 0; for (let i = 0; i < a.length; i++) {
        const x = a[i] - b[i];
        d += x * x;
    } return d; };
    const cents = [vecs[Math.floor(rnd() * vecs.length)].slice()];
    while (cents.length < k) {
        const d = vecs.map(v => Math.min(...cents.map(c => dist(v, c))));
        let r = rnd() * d.reduce((a, b) => a + b, 0), i = 0;
        for (; i < d.length - 1; i++) {
            r -= d[i];
            if (r <= 0)
                break;
        }
        cents.push(vecs[i].slice());
    }
    const assign = new Array(vecs.length).fill(0);
    for (let it = 0; it < iters; it++) {
        let moved = false;
        vecs.forEach((v, i) => {
            let best = 0, bd = Infinity;
            cents.forEach((c, j) => { const d = dist(v, c); if (d < bd) {
                bd = d;
                best = j;
            } });
            if (assign[i] !== best) {
                assign[i] = best;
                moved = true;
            }
        });
        const sums = cents.map(c => new Array(c.length).fill(0)), cnt = new Array(k).fill(0);
        vecs.forEach((v, i) => { cnt[assign[i]]++; v.forEach((x, d) => (sums[assign[i]][d] += x)); });
        cents.forEach((c, j) => { if (cnt[j])
            c.forEach((_, d) => (c[d] = sums[j][d] / cnt[j])); });
        if (!moved)
            break;
    }
    return { assign, centroids: cents };
}
/** PageRank on an undirected edge list; returns scores scaled so the max is 1. */
function pagerank(ids, edges, d = 0.85, iters = 30) {
    const adj = new Map(ids.map(i => [i, []]));
    for (const [a, b] of edges) {
        adj.get(a)?.push(b);
        adj.get(b)?.push(a);
    }
    const n = ids.length;
    let pr = new Map(ids.map(i => [i, 1 / n]));
    for (let it = 0; it < iters; it++) {
        const next = new Map(ids.map(i => [i, (1 - d) / n]));
        let dangling = 0;
        for (const i of ids) {
            const out = adj.get(i);
            if (!out.length)
                dangling += pr.get(i);
            else
                for (const j of out)
                    next.set(j, next.get(j) + (d * pr.get(i)) / out.length);
        }
        for (const i of ids)
            next.set(i, next.get(i) + (d * dangling) / n);
        pr = next;
    }
    const max = Math.max(...pr.values(), 1e-12);
    return new Map([...pr].map(([i, v]) => [i, +(v / max).toFixed(4)]));
}
/**
 * Louvain community detection (modularity optimisation, multi-level). Deterministic.
 * edges: [a, b, weight] over node indexes 0..n-1 (undirected). Returns community index per node.
 */
function louvain(n, edges, resolution = 1) {
    let adj = Array.from({ length: n }, () => new Map());
    for (const [a, b, w] of edges) {
        if (a === b || w <= 0)
            continue;
        adj[a].set(b, (adj[a].get(b) || 0) + w);
        adj[b].set(a, (adj[b].get(a) || 0) + w);
    }
    let member = Array.from({ length: n }, (_, i) => i); // original node -> node of the current level
    for (let level = 0; level < 20; level++) {
        const N = adj.length, k = adj.map(m => [...m.values()].reduce((a, b) => a + b, 0)), m2 = k.reduce((a, b) => a + b, 0);
        if (m2 === 0)
            break;
        const comm = Array.from({ length: N }, (_, i) => i), tot = k.slice();
        let moved = true, any = false;
        for (let pass = 0; moved && pass < 50; pass++) {
            moved = false;
            for (let i = 0; i < N; i++) {
                const ci = comm[i], links = new Map();
                for (const [j, w] of adj[i])
                    if (j !== i)
                        links.set(comm[j], (links.get(comm[j]) || 0) + w);
                tot[ci] -= k[i];
                let best = ci, bestGain = (links.get(ci) || 0) - (resolution * tot[ci] * k[i]) / m2;
                for (const [c, w] of links) {
                    const gain = w - (resolution * tot[c] * k[i]) / m2;
                    if (gain > bestGain + 1e-12) {
                        bestGain = gain;
                        best = c;
                    }
                }
                tot[best] += k[i];
                comm[i] = best;
                if (best !== ci) {
                    moved = true;
                    any = true;
                }
            }
        }
        if (!any)
            break;
        const ren = new Map();
        comm.forEach(c => { if (!ren.has(c))
            ren.set(c, ren.size); });
        member = member.map(x => ren.get(comm[x]));
        const next = Array.from({ length: ren.size }, () => new Map());
        for (let i = 0; i < N; i++)
            for (const [j, w] of adj[i]) {
                const a = ren.get(comm[i]), b = ren.get(comm[j]);
                next[a].set(b, (next[a].get(b) || 0) + w);
            }
        adj = next;
        if (ren.size === N)
            break;
    }
    const out = new Map();
    return member.map(c => { if (!out.has(c))
        out.set(c, out.size); return out.get(c); });
}
