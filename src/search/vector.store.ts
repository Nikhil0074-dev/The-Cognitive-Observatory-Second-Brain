import { HttpException, Injectable, OnModuleInit } from '@nestjs/common';
import { QdrantClient } from '@qdrant/js-client-rest';
import { Embedder } from '../embeddings/embedder';

const COL = 'notes_chunks';
@Injectable()
export class VectorStore implements OnModuleInit {
  c = new QdrantClient({ url: process.env.QDRANT_URL });
  constructor(private emb: Embedder) {}
  mismatch = false;
  private async create() {
    await this.c.createCollection(COL, { vectors: { size: this.emb.dim, distance: 'Cosine' }, hnsw_config: { m: 16, ef_construct: 128 } });
    for (const f of ['workspace_id', 'source', 'note_id']) await this.c.createPayloadIndex(COL, { field_name: f, field_schema: 'keyword' });
  }
  async onModuleInit() {
    const { collections } = await this.c.getCollections();
    if (!collections.some(x => x.name === COL)) return this.create();
    const size = ((await this.c.getCollection(COL)).config.params.vectors as any)?.size;
    if (size && size !== this.emb.dim) { // model/dimension changed: refuse to write mixed vectors
      this.mismatch = true;
      console.error(`EMBED_DIM=${this.emb.dim} but the collection holds ${size}-dim vectors. Run: npm run reindex:all`);
    }
  }
  /** Drop and recreate the collection at the configured dimension (used by reindex:all). */
  async recreate() { await this.c.deleteCollection(COL).catch(() => null); await this.create(); this.mismatch = false; }
  upsert(points: any[]) { if (this.mismatch) throw new Error('embedding dimension mismatch; run npm run reindex:all'); return this.c.upsert(COL, { wait: true, points }); }
  deleteWorkspace(ws: string) { return this.c.delete(COL, { wait: true, filter: { must: [{ key: 'workspace_id', match: { value: ws } }] } }); }
  deleteNote(noteId: string) { return this.c.delete(COL, { wait: true, filter: { must: [{ key: 'note_id', match: { value: noteId } }] } }); }
  async search(vector: number[], ws: string, limit: number, source?: string, excludeNote?: string) {
    if (this.mismatch) throw new HttpException('The embedding model changed and notes are being re-indexed. Run reindex:all, then retry.', 503);
    const must: any[] = [{ key: 'workspace_id', match: { value: ws } }];
    if (source) must.push({ key: 'source', match: { value: source } });
    const filter: any = { must };
    if (excludeNote) filter.must_not = [{ key: 'note_id', match: { value: excludeNote } }];
    return (await this.c.query(COL, { query: vector, limit, filter, with_payload: true })).points;
  }
  /** Mean chunk vector per note (optionally one workspace / one note). */
  async noteVectors(ws?: string, noteId?: string): Promise<Map<string, number[]>> {
    const must: any[] = [];
    if (ws) must.push({ key: 'workspace_id', match: { value: ws } });
    if (noteId) must.push({ key: 'note_id', match: { value: noteId } });
    const acc = new Map<string, { s: number[]; n: number }>();
    let offset: any = undefined;
    do {
      const r: any = await this.c.scroll(COL, { filter: { must }, limit: 500, offset, with_vector: true, with_payload: ['note_id'] });
      for (const pt of r.points) {
        const id = (pt.payload as any).note_id, v = pt.vector as number[];
        const e = acc.get(id) || { s: new Array(v.length).fill(0), n: 0 };
        v.forEach((x, i) => (e.s[i] += x)); e.n++; acc.set(id, e);
      }
      offset = r.next_page_offset;
    } while (offset);
    return new Map([...acc].map(([id, e]) => { const m = e.s.map(x => x / e.n); const l = Math.sqrt(m.reduce((a, b) => a + b * b, 0)) || 1; return [id, m.map(x => x / l)]; }));
  }
  /** Nearest chunks to an existing point, using its stored vector server-side (no vector transfer, one round trip). */
  async similarToPoint(pointId: string, ws: string, limit: number, excludeNote: string) {
    if (this.mismatch) throw new HttpException('The embedding model changed and notes are being re-indexed. Run reindex:all, then retry.', 503);
    return (await this.c.query(COL, { query: pointId, limit, with_payload: true, filter: { must: [{ key: 'workspace_id', match: { value: ws } }], must_not: [{ key: 'note_id', match: { value: excludeNote } }] } })).points;
  }
  /** Many nearest-neighbour queries in one round trip (used to build the similarity graph for Louvain). `excludes[i]` is the note to leave out of query i. */
  async searchBatch(vectors: number[][], ws: string, limit: number, excludes: string[]): Promise<any[][]> {
    if (this.mismatch) throw new HttpException('The embedding model changed and notes are being re-indexed. Run reindex:all, then retry.', 503);
    const res = await this.c.queryBatch(COL, { searches: vectors.map((v, i) => ({ query: v, limit, with_payload: ['note_id'], filter: { must: [{ key: 'workspace_id', match: { value: ws } }], must_not: [{ key: 'note_id', match: { value: excludes[i] } }] } })) });
    return res.map((r: any) => r.points);
  }
  async firstVector(noteId: string): Promise<number[] | null> {
    const r = await this.c.scroll(COL, { filter: { must: [{ key: 'note_id', match: { value: noteId } }] }, limit: 1, with_vector: true });
    return (r.points[0]?.vector as number[]) || null;
  }
}
