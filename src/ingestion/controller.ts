import { Body, Controller, Delete, Get, NotFoundException, Param, Post, Query, Req, UploadedFiles, UseGuards, UseInterceptors } from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { AuthGuard } from '../auth/auth';
import { Role } from '../roles';
import { Db } from '../db';
import { Embedder } from '../embeddings/embedder';
import { Connectors } from './connectors';
import { IngestionService } from './ingestion';
import { SyncService } from './sync';

@Controller()
@UseGuards(AuthGuard)
export class IngestionController {
  constructor(private ing: IngestionService, private db: Db, private emb: Embedder, private syncSvc: SyncService, private conn: Connectors) {}
  @Get('sources') sources(@Req() r: any) { return this.db.q('SELECT id,type,status,last_sync_at,last_error FROM sources WHERE workspace_id=$1', [r.user.ws]); }
  @Get('settings') async settings(@Req() r: any) {
    const [c] = await this.db.q("SELECT count(*)::int AS total, count(*) FILTER (WHERE status='indexed')::int AS indexed, count(*) FILTER (WHERE embedding_version IS DISTINCT FROM $2)::int AS outdated FROM notes WHERE workspace_id=$1", [r.user.ws, this.emb.version]);
    const hrs = process.env.SYNC_EVERY_MS ? +process.env.SYNC_EVERY_MS / 3.6e6 : +(process.env.SYNC_INTERVAL_HOURS || 6);
    return { embedding_version: this.emb.version, sync_interval_hours: hrs, graph_threshold: +(process.env.GRAPH_THRESHOLD || 0.82), llm_enabled: !!process.env.ANTHROPIC_API_KEY, role: r.user.role, workspace_id: r.user.ws, user_id: r.user.sub, mfa_enabled: !!(await this.db.q('SELECT 1 FROM users WHERE id=$1 AND mfa_enabled', [r.user.sub])).length, recovery_codes_left: (await this.db.q('SELECT coalesce(array_length(mfa_recovery,1),0) AS n FROM users WHERE id=$1', [r.user.sub]))[0].n, notes: c };
  }
  @Role('editor') @Post('notes/reindex') reindex(@Req() r: any) { return this.ing.reindex(r.user.ws, this.emb.version); }
  @Role('editor') @Post('sources/notion') notion(@Req() r: any, @Body() b: { token: string }) { return this.ing.connectNotion(r.user.ws, b.token); }
  @Role('editor') @Post('sources/:id/sync') sync(@Req() r: any, @Param('id') id: string) { return this.syncSvc.sync(r.user.ws, id); }
  @Role('editor') @Post('sources/zotero') zotero(@Req() r: any, @Body() b: { user_id: string; api_key: string }) { return this.conn.connectZotero(r.user.ws, String(b?.user_id || ''), String(b?.api_key || '')); }
  @Role('editor') @Post('sources/github') github(@Req() r: any, @Body() b: { repo: string; token?: string }) { return this.ing.connectGithub(r.user.ws, b.repo, b.token); }

  @Role('editor') @Post('notes/upload')
  @UseInterceptors(FilesInterceptor('files', 200, { limits: { fileSize: 25 * 1024 * 1024 } }))
  async upload(@Req() r: any, @UploadedFiles() files: Express.Multer.File[]) {
    const res = [];
    for (const f of files || []) {
      if (/\.zip$/i.test(f.originalname)) { try { res.push({ file: f.originalname, ...(await this.ing.importVault(r.user.ws, f.buffer)) }); } catch (e: any) { res.push({ file: f.originalname, error: e.message }); } continue; }
      const ext = (f.originalname.split('.').pop() || '').toLowerCase(), type = ext === 'pdf' ? 'pdf' : ext === 'docx' ? 'docx' : ext === 'txt' ? 'text' : /^(png|jpe?g|tiff?|bmp|webp)$/.test(ext) ? 'image' : 'markdown';
      let text: string | null;
      try { text = await this.ing.extract(f); } catch (e: any) { console.warn('extract failed:', f.originalname, e.message); res.push({ file: f.originalname, error: /^OCR/.test(e.message) ? e.message : 'could not read this file (corrupt, encrypted or unsupported)' }); continue; }
      if (text === null) { res.push({ file: f.originalname, error: 'unsupported type (md, txt, pdf, docx, images, or a vault .zip)' }); continue; }
      if (!text.trim()) { res.push({ file: f.originalname, error: 'no text found (blank or unreadable image / scan)' }); continue; }
      const first = text.split('\n').map(x => x.trim()).find(Boolean) || '';
      const title = text.match(/^#\s+(.+)$/m)?.[1] || (type === 'pdf' || type === 'docx' ? first.slice(0, 120) : '') || f.originalname.replace(/\.\w+$/, '');
      res.push({ file: f.originalname, ...(await this.ing.upsertNote(r.user.ws, { type, ref: f.originalname, title, text })) });
    }
    return res;
  }
  @Get('notes') list(@Req() r: any, @Query('source') s?: string) {
    return this.db.q('SELECT id,title,source_type,status,created_at,updated_at FROM notes WHERE workspace_id=$1 AND ($2::text IS NULL OR source_type=$2) ORDER BY updated_at DESC LIMIT 200', [r.user.ws, s || null]);
  }
  @Get('notes/:id') async one(@Req() r: any, @Param('id') id: string) {
    const [n] = await this.db.q('SELECT * FROM notes WHERE id=$1 AND workspace_id=$2', [id, r.user.ws]);
    if (!n) throw new NotFoundException();
    const links = await this.db.q('SELECT l.target, n2.id AS note_id FROM note_links l LEFT JOIN notes n2 ON n2.workspace_id=l.workspace_id AND lower(n2.title)=lower(l.target) WHERE l.note_id=$1', [id]);
    const backlinks = await this.db.q('SELECT n.id, n.title FROM note_links l JOIN notes n ON n.id=l.note_id WHERE l.workspace_id=$1 AND lower(l.target)=lower($2) AND n.id<>$3', [r.user.ws, n.title, id]);
    return { ...n, links, backlinks };
  }
  @Role('editor') @Delete('notes/:id') async del(@Req() r: any, @Param('id') id: string) { await this.ing.deleteNote(r.user.ws, id); return { deleted: true }; }
}
