import { HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { Db } from '../db';
import { Connectors } from './connectors';
import { IngestionService } from './ingestion';

/** One entry point for every source type: dispatch, status bookkeeping, error capture. */
@Injectable()
export class SyncService {
  constructor(private db: Db, private ing: IngestionService, private conn: Connectors) {}
  async sync(ws: string, id: string) {
    const [s] = await this.db.q('SELECT type FROM sources WHERE id=$1 AND workspace_id=$2', [id, ws]);
    if (!s) throw new NotFoundException('Source not found');
    try {
      const r = s.type === 'github' ? await this.ing.syncGithub(ws, id) : s.type === 'zotero' ? await this.conn.syncZotero(ws, id) : s.type === 'drive' ? await this.conn.syncDrive(ws, id) : s.type === 'onenote' ? await this.conn.syncOnenote(ws, id) : await this.ing.syncNotion(ws, id);
      await this.db.q('UPDATE sources SET last_error=NULL WHERE id=$1', [id]);
      return r;
    } catch (e: any) {
      await this.db.q("UPDATE sources SET status='error', last_error=$2 WHERE id=$1", [id, String(e.message).slice(0, 300)]);
      throw e instanceof HttpException ? e : new HttpException(`Sync failed: ${String(e.message).slice(0, 200)}`, 502); // upstream problem, not a server bug
    }
  }
}
