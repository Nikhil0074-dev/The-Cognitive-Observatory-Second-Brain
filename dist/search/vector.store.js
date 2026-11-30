"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.VectorStore = void 0;
const common_1 = require("@nestjs/common");
const js_client_rest_1 = require("@qdrant/js-client-rest");
const embedder_1 = require("../embeddings/embedder");
const COL = 'notes_chunks';
let VectorStore = class VectorStore {
    constructor(emb) {
        this.emb = emb;
        this.c = new js_client_rest_1.QdrantClient({ url: process.env.QDRANT_URL });
        this.mismatch = false;
    }
    async create() {
        await this.c.createCollection(COL, { vectors: { size: this.emb.dim, distance: 'Cosine' }, hnsw_config: { m: 16, ef_construct: 128 } });
        for (const f of ['workspace_id', 'source', 'note_id'])
            await this.c.createPayloadIndex(COL, { field_name: f, field_schema: 'keyword' });
    }
    async onModuleInit() {
        const { collections } = await this.c.getCollections();
        if (!collections.some(x => x.name === COL))
            return this.create();
        const size = (await this.c.getCollection(COL)).config.params.vectors?.size;
        if (size && size !== this.emb.dim) { // model/dimension changed: refuse to write mixed vectors
            this.mismatch = true;
            console.error(`EMBED_DIM=${this.emb.dim} but the collection holds ${size}-dim vectors. Run: npm run reindex:all`);
        }
    }
    /** Drop and recreate the collection at the configured dimension (used by reindex:all). */
    async recreate() { await this.c.deleteCollection(COL).catch(() => null); await this.create(); this.mismatch = false; }
    upsert(points) { if (this.mismatch)
        throw new Error('embedding dimension mismatch; run npm run reindex:all'); return this.c.upsert(COL, { wait: true, points }); }
    deleteWorkspace(ws) { return this.c.delete(COL, { wait: true, filter: { must: [{ key: 'workspace_id', match: { value: ws } }] } }); }
    deleteNote(noteId) { return this.c.delete(COL, { wait: true, filter: { must: [{ key: 'note_id', match: { value: noteId } }] } }); }
    async search(vector, ws, limit, source, excludeNote) {
        if (this.mismatch)
            throw new common_1.HttpException('The embedding model changed and notes are being re-indexed. Run reindex:all, then retry.', 503);
        const must = [{ key: 'workspace_id', match: { value: ws } }];
        if (source)
            must.push({ key: 'source', match: { value: source } });
        const filter = { must };
        if (excludeNote)
            filter.must_not = [{ key: 'note_id', match: { value: excludeNote } }];
        return (await this.c.query(COL, { query: vector, limit, filter, with_payload: true })).points;
    }
    /** Mean chunk vector per note (optionally one workspace / one note). */
    async noteVectors(ws, noteId) {
        const must = [];
        if (ws)
            must.push({ key: 'workspace_id', match: { value: ws } });
        if (noteId)
            must.push({ key: 'note_id', match: { value: noteId } });
        const acc = new Map();
        let offset = undefined;
        do {
            const r = await this.c.scroll(COL, { filter: { must }, limit: 500, offset, with_vector: true, with_payload: ['note_id'] });
            for (const pt of r.points) {
                const id = pt.payload.note_id, v = pt.vector;
                const e = acc.get(id) || { s: new Array(v.length).fill(0), n: 0 };
                v.forEach((x, i) => (e.s[i] += x));
                e.n++;
                acc.set(id, e);
            }
            offset = r.next_page_offset;
        } while (offset);
        return new Map([...acc].map(([id, e]) => { const m = e.s.map(x => x / e.n); const l = Math.sqrt(m.reduce((a, b) => a + b * b, 0)) || 1; return [id, m.map(x => x / l)]; }));
    }
    /** Nearest chunks to an existing point, using its stored vector server-side (no vector transfer, one round trip). */
    async similarToPoint(pointId, ws, limit, excludeNote) {
        if (this.mismatch)
            throw new common_1.HttpException('The embedding model changed and notes are being re-indexed. Run reindex:all, then retry.', 503);
        return (await this.c.query(COL, { query: pointId, limit, with_payload: true, filter: { must: [{ key: 'workspace_id', match: { value: ws } }], must_not: [{ key: 'note_id', match: { value: excludeNote } }] } })).points;
    }
    /** Many nearest-neighbour queries in one round trip (used to build the similarity graph for Louvain). `excludes[i]` is the note to leave out of query i. */
    async searchBatch(vectors, ws, limit, excludes) {
        if (this.mismatch)
            throw new common_1.HttpException('The embedding model changed and notes are being re-indexed. Run reindex:all, then retry.', 503);
        const res = await this.c.queryBatch(COL, { searches: vectors.map((v, i) => ({ query: v, limit, with_payload: ['note_id'], filter: { must: [{ key: 'workspace_id', match: { value: ws } }], must_not: [{ key: 'note_id', match: { value: excludes[i] } }] } })) });
        return res.map((r) => r.points);
    }
    async firstVector(noteId) {
        const r = await this.c.scroll(COL, { filter: { must: [{ key: 'note_id', match: { value: noteId } }] }, limit: 1, with_vector: true });
        return r.points[0]?.vector || null;
    }
};
exports.VectorStore = VectorStore;
exports.VectorStore = VectorStore = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [embedder_1.Embedder])
], VectorStore);
