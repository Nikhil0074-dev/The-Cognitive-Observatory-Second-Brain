"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.Embedder = void 0;
const common_1 = require("@nestjs/common");
/**
 * Providers: `openai`, `openai-compatible` (any server exposing POST /v1/embeddings: Hugging Face TEI serving BGE/E5, Ollama,
 * vLLM, llama.cpp, LM Studio) and `hash` (offline dev, lexical only).
 * BGE/E5 style models want different prefixes for queries and passages: EMBED_QUERY_PREFIX / EMBED_DOC_PREFIX.
 */
let Embedder = class Embedder {
    constructor() {
        this.provider = process.env.EMBED_PROVIDER || 'hash';
        this.model = process.env.EMBED_MODEL || 'text-embedding-3-large';
        this.dim = Number(process.env.EMBED_DIM || 384);
    }
    get version() { return `${this.provider}:${this.provider === 'hash' ? 'hash' : this.model}:${this.dim}`; }
    async embed(texts, kind = 'doc') {
        if (this.provider === 'hash')
            return texts.map(t => this.hash(t));
        const pre = (kind === 'query' ? process.env.EMBED_QUERY_PREFIX : process.env.EMBED_DOC_PREFIX) || '';
        return this.remote(pre ? texts.map(t => pre + t) : texts);
    }
    async embedQuery(q) { return (await this.embed([q], 'query'))[0]; }
    async remote(texts) {
        const openai = this.provider === 'openai', base = (process.env.EMBED_BASE_URL || '').replace(/\/$/, '');
        if (!openai && !base)
            throw new Error('EMBED_BASE_URL is required for EMBED_PROVIDER=openai-compatible');
        const key = openai ? process.env.OPENAI_API_KEY : process.env.EMBED_API_KEY, out = [];
        for (let i = 0; i < texts.length; i += 100) {
            const r = await fetch(openai ? 'https://api.openai.com/v1/embeddings' : `${base}/v1/embeddings`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
                body: JSON.stringify({ model: this.model, input: texts.slice(i, i + 100), ...(openai ? { dimensions: this.dim } : {}) }), // local servers reject/ignore `dimensions`
            });
            if (!r.ok)
                throw new Error(`Embeddings ${r.status}: ${(await r.text()).slice(0, 200)}`); // BullMQ retries with backoff
            const vecs = (await r.json()).data.map((d) => d.embedding);
            if (vecs.some(v => v.length !== this.dim))
                throw new Error(`The model returned ${vecs[0]?.length}-dim vectors but EMBED_DIM=${this.dim}; fix EMBED_DIM (then npm run reindex:all)`);
            out.push(...vecs);
        }
        return out;
    }
    /** Offline dev embedder: signed hashed bag of words + bigrams, L2-normalised. Lexical, not semantic. */
    hash(t) {
        const v = new Array(this.dim).fill(0);
        const w = t.toLowerCase().match(/[a-z0-9]+/g) || [];
        const add = (s, wt) => {
            let h = 2166136261;
            for (const c of s) {
                h ^= c.charCodeAt(0);
                h = Math.imul(h, 16777619);
            }
            v[Math.abs(h) % this.dim] += (h & 1 ? 1 : -1) * wt;
        };
        w.forEach((x, i) => { add(x, 1); if (i)
            add(w[i - 1] + '_' + x, 0.5); });
        const n = Math.sqrt(v.reduce((a, b) => a + b * b, 0)) || 1;
        return v.map(x => x / n);
    }
};
exports.Embedder = Embedder;
exports.Embedder = Embedder = __decorate([
    (0, common_1.Injectable)()
], Embedder);
