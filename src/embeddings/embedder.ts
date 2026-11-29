import { Injectable } from '@nestjs/common';

/**
 * Providers: `openai`, `openai-compatible` (any server exposing POST /v1/embeddings: Hugging Face TEI serving BGE/E5, Ollama,
 * vLLM, llama.cpp, LM Studio) and `hash` (offline dev, lexical only).
 * BGE/E5 style models want different prefixes for queries and passages: EMBED_QUERY_PREFIX / EMBED_DOC_PREFIX.
 */
@Injectable()
export class Embedder {
  provider = process.env.EMBED_PROVIDER || 'hash';
  model = process.env.EMBED_MODEL || 'text-embedding-3-large';
  dim = Number(process.env.EMBED_DIM || 384);
  get version() { return `${this.provider}:${this.provider === 'hash' ? 'hash' : this.model}:${this.dim}`; }

  async embed(texts: string[], kind: 'doc' | 'query' = 'doc'): Promise<number[][]> {
    if (this.provider === 'hash') return texts.map(t => this.hash(t));
    const pre = (kind === 'query' ? process.env.EMBED_QUERY_PREFIX : process.env.EMBED_DOC_PREFIX) || '';
    return this.remote(pre ? texts.map(t => pre + t) : texts);
  }
  async embedQuery(q: string) { return (await this.embed([q], 'query'))[0]; }

  private async remote(texts: string[]) {
    const openai = this.provider === 'openai', base = (process.env.EMBED_BASE_URL || '').replace(/\/$/, '');
    if (!openai && !base) throw new Error('EMBED_BASE_URL is required for EMBED_PROVIDER=openai-compatible');
    const key = openai ? process.env.OPENAI_API_KEY : process.env.EMBED_API_KEY, out: number[][] = [];
    for (let i = 0; i < texts.length; i += 100) {
      const r = await fetch(openai ? 'https://api.openai.com/v1/embeddings' : `${base}/v1/embeddings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
        body: JSON.stringify({ model: this.model, input: texts.slice(i, i + 100), ...(openai ? { dimensions: this.dim } : {}) }), // local servers reject/ignore `dimensions`
      });
      if (!r.ok) throw new Error(`Embeddings ${r.status}: ${(await r.text()).slice(0, 200)}`); // BullMQ retries with backoff
      const vecs: number[][] = (await r.json()).data.map((d: any) => d.embedding);
      if (vecs.some(v => v.length !== this.dim)) throw new Error(`The model returned ${vecs[0]?.length}-dim vectors but EMBED_DIM=${this.dim}; fix EMBED_DIM (then npm run reindex:all)`);
      out.push(...vecs);
    }
    return out;
  }
  /** Offline dev embedder: signed hashed bag of words + bigrams, L2-normalised. Lexical, not semantic. */
  private hash(t: string) {
    const v = new Array(this.dim).fill(0);
    const w = t.toLowerCase().match(/[a-z0-9]+/g) || [];
    const add = (s: string, wt: number) => {
      let h = 2166136261; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
      v[Math.abs(h) % this.dim] += (h & 1 ? 1 : -1) * wt;
    };
    w.forEach((x, i) => { add(x, 1); if (i) add(w[i - 1] + '_' + x, 0.5); });
    const n = Math.sqrt(v.reduce((a, b) => a + b * b, 0)) || 1;
    return v.map(x => x / n);
  }
}
