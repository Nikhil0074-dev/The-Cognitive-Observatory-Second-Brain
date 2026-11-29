import { Injectable, OnModuleInit } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import IORedis from 'ioredis';
import { randomUUID } from 'crypto';
import { Db } from '../db';
import { Embedder } from './embedder';
import { chunkText } from './chunking';
import { VectorStore } from '../search/vector.store';
import { GraphService } from '../graph/graph';

@Injectable()
export class EmbedQueue implements OnModuleInit {
  private conn = new IORedis(process.env.REDIS_URL, { maxRetriesPerRequest: null });
  private queue = new Queue('embed', { connection: this.conn });
  constructor(private db: Db, private emb: Embedder, private vs: VectorStore, private graph: GraphService) {}

  enqueue(noteId: string) {
    return this.queue.add('note', { noteId }, { attempts: 5, backoff: { type: 'exponential', delay: 2000 }, removeOnComplete: 100 });
  }
  counts() { return this.queue.getJobCounts('waiting', 'active', 'delayed'); }
  onModuleInit() {
    const w = new Worker('embed', async job => this.process(job.data.noteId), { connection: this.conn, concurrency: 2 });
    w.on('failed', (job, err) => console.warn(`embed job for note ${job?.data?.noteId} failed (attempt ${job?.attemptsMade}/5): ${err.message}`)); // never fail silently
  }
  async process(noteId: string) {
    const [n] = await this.db.q('SELECT * FROM notes WHERE id=$1', [noteId]);
    if (!n) return;
    if (n.status === 'indexed' && n.embedding_version === this.emb.version) { await this.graph.indexNote(noteId); return; } // retry after a graph failure: don't pay to embed again
    await this.vs.deleteNote(noteId);
    await this.db.q('DELETE FROM chunks WHERE note_id=$1', [noteId]);
    const body = n.content_text || '';
    const chunks = chunkText(new RegExp('^#\\s+' + String(n.title).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(body) ? body : `# ${n.title}\n\n${body}`);
    if (!chunks.length) return this.db.q("UPDATE notes SET status='empty' WHERE id=$1", [noteId]);
    const vecs = await this.emb.embed(chunks.map(c => c.text));
    const points = [];
    for (let i = 0; i < chunks.length; i++) {
      const id = randomUUID();
      await this.db.q('INSERT INTO chunks(id,note_id,idx,text,token_count) VALUES($1,$2,$3,$4,$5)', [id, noteId, i, chunks[i].text, chunks[i].tokens]);
      points.push({ id, vector: vecs[i], payload: { note_id: noteId, workspace_id: n.workspace_id, source: n.source_type, title: n.title, text: chunks[i].text, created_at: n.created_at } });
    }
    await this.vs.upsert(points);
    const [still] = await this.db.q('SELECT id FROM notes WHERE id=$1', [noteId]);
    if (!still) { await this.vs.deleteNote(noteId); return; } // note/account deleted while this job ran: leave no orphan vectors
    await this.db.q("UPDATE notes SET status='indexed', embedding_version=$2 WHERE id=$1", [noteId, this.emb.version]);
    await this.graph.indexNote(noteId); // idempotent, so BullMQ retries are safe
  }
}
