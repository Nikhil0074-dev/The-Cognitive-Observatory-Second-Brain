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
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.EmbedQueue = void 0;
const common_1 = require("@nestjs/common");
const bullmq_1 = require("bullmq");
const ioredis_1 = __importDefault(require("ioredis"));
const crypto_1 = require("crypto");
const db_1 = require("../db");
const embedder_1 = require("./embedder");
const chunking_1 = require("./chunking");
const vector_store_1 = require("../search/vector.store");
const graph_1 = require("../graph/graph");
let EmbedQueue = class EmbedQueue {
    constructor(db, emb, vs, graph) {
        this.db = db;
        this.emb = emb;
        this.vs = vs;
        this.graph = graph;
        this.conn = new ioredis_1.default(process.env.REDIS_URL, { maxRetriesPerRequest: null });
        this.queue = new bullmq_1.Queue('embed', { connection: this.conn });
    }
    enqueue(noteId) {
        return this.queue.add('note', { noteId }, { attempts: 5, backoff: { type: 'exponential', delay: 2000 }, removeOnComplete: 100 });
    }
    counts() { return this.queue.getJobCounts('waiting', 'active', 'delayed'); }
    onModuleInit() {
        const w = new bullmq_1.Worker('embed', async (job) => this.process(job.data.noteId), { connection: this.conn, concurrency: 2 });
        w.on('failed', (job, err) => console.warn(`embed job for note ${job?.data?.noteId} failed (attempt ${job?.attemptsMade}/5): ${err.message}`)); // never fail silently
    }
    async process(noteId) {
        const [n] = await this.db.q('SELECT * FROM notes WHERE id=$1', [noteId]);
        if (!n)
            return;
        if (n.status === 'indexed' && n.embedding_version === this.emb.version) {
            await this.graph.indexNote(noteId);
            return;
        } // retry after a graph failure: don't pay to embed again
        await this.vs.deleteNote(noteId);
        await this.db.q('DELETE FROM chunks WHERE note_id=$1', [noteId]);
        const body = n.content_text || '';
        const chunks = (0, chunking_1.chunkText)(new RegExp('^#\\s+' + String(n.title).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(body) ? body : `# ${n.title}\n\n${body}`);
        if (!chunks.length)
            return this.db.q("UPDATE notes SET status='empty' WHERE id=$1", [noteId]);
        const vecs = await this.emb.embed(chunks.map(c => c.text));
        const points = [];
        for (let i = 0; i < chunks.length; i++) {
            const id = (0, crypto_1.randomUUID)();
            await this.db.q('INSERT INTO chunks(id,note_id,idx,text,token_count) VALUES($1,$2,$3,$4,$5)', [id, noteId, i, chunks[i].text, chunks[i].tokens]);
            points.push({ id, vector: vecs[i], payload: { note_id: noteId, workspace_id: n.workspace_id, source: n.source_type, title: n.title, text: chunks[i].text, created_at: n.created_at } });
        }
        await this.vs.upsert(points);
        const [still] = await this.db.q('SELECT id FROM notes WHERE id=$1', [noteId]);
        if (!still) {
            await this.vs.deleteNote(noteId);
            return;
        } // note/account deleted while this job ran: leave no orphan vectors
        await this.db.q("UPDATE notes SET status='indexed', embedding_version=$2 WHERE id=$1", [noteId, this.emb.version]);
        await this.graph.indexNote(noteId); // idempotent, so BullMQ retries are safe
    }
};
exports.EmbedQueue = EmbedQueue;
exports.EmbedQueue = EmbedQueue = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [db_1.Db, embedder_1.Embedder, vector_store_1.VectorStore, graph_1.GraphService])
], EmbedQueue);
