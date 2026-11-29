import { Injectable, OnModuleInit } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import IORedis from 'ioredis';
import { Db } from '../db';
import { SyncService } from './sync';

/** FR1: automatic incremental sync of every connected source (default every 6h; unchanged notes are skipped by checksum). */
@Injectable()
export class SyncScheduler implements OnModuleInit {
  private conn = new IORedis(process.env.REDIS_URL, { maxRetriesPerRequest: null });
  private queue = new Queue('source-sync', { connection: this.conn });
  constructor(private db: Db, private sync: SyncService) {}

  async onModuleInit() {
    const every = Number(process.env.SYNC_EVERY_MS) || Number(process.env.SYNC_INTERVAL_HOURS || 6) * 3_600_000;
    await this.queue.upsertJobScheduler('all-sources', { every }, { name: 'sync-all' });
    new Worker('source-sync', () => this.syncAll(), { connection: this.conn, concurrency: 1 });
  }
  async syncAll() {
    const rows = await this.db.q("SELECT id, workspace_id FROM sources WHERE type IN ('notion','github','zotero','drive','onenote')");
    let ok = 0, failed = 0;
    for (const s of rows) { try { await this.sync.sync(s.workspace_id, s.id); ok++; } catch (e: any) { failed++; console.warn(`sync ${s.id} failed: ${e.message}`); } } // one bad source never blocks the rest
    return { ok, failed };
  }
}
