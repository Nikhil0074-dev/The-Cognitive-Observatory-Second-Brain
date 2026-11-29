import { Body, Controller, Injectable, Post, UseGuards, Req } from '@nestjs/common';
import { AuthGuard } from '../auth/auth';
import { Db } from '../db';
import { Embedder } from '../embeddings/embedder';
import { VectorStore } from './vector.store';

@Injectable()
export class SearchService {
  constructor(private db: Db, private emb: Embedder, private vs: VectorStore) {}

  private group(hits: any[]) { // best chunk per note
    const m = new Map<string, any>();
    for (const h of hits) { if (h.score <= 0) continue; const id = h.payload.note_id; if (!m.has(id)) m.set(id, { note_id: id, title: h.payload.title, source: h.payload.source, similarity: +h.score.toFixed(4), snippet: String(h.payload.text).slice(0, 280) }); }
    return [...m.values()];
  }
  async semantic(ws: string, query: string, source?: string, limit = 10, chunkFactor = 3) {
    const v = await this.emb.embedQuery(query);
    return this.group(await this.vs.search(v, ws, Math.ceil(limit * chunkFactor), source)).slice(0, limit);
  }
  async keyword(ws: string, query: string, source?: string, limit = 30) {
    return this.db.q(`SELECT n.id AS note_id, n.title, n.source_type AS source, ts_rank(c.tsv, q) AS rank, left(c.text,280) AS snippet
      FROM chunks c JOIN notes n ON n.id=c.note_id, plainto_tsquery('english',$2) q
      WHERE n.workspace_id=$1 AND c.tsv @@ q AND ($3::text IS NULL OR n.source_type=$3)
      ORDER BY rank DESC LIMIT $4`, [ws, query, source || null, limit]);
  }
  /** Reciprocal Rank Fusion, weighted alpha (vector) / 1-alpha (keyword). */
  async hybrid(ws: string, query: string, alpha = 0.7, source?: string, limit = 10) {
    const [sem, kw] = await Promise.all([this.semantic(ws, query, source, 30, 1.5), this.keyword(ws, query, source)]);
    const K = 60, score = new Map<string, any>();
    const add = (list: any[], w: number) => list.forEach((r, i) => {
      const e = score.get(r.note_id) || { ...r, rrf: 0 }; e.rrf += w / (K + i + 1); score.set(r.note_id, e);
    });
    add(sem, alpha); add(kw, 1 - alpha);
    return [...score.values()].sort((a, b) => b.rrf - a.rrf).slice(0, limit).map(({ rank, ...r }) => ({ ...r, rrf: +r.rrf.toFixed(5) }));
  }
  /** One Postgres lookup (which also proves the note belongs to this workspace), then one Qdrant query by point id. */
  async similar(ws: string, noteId: string, limit = 10) {
    const [c] = await this.db.q('SELECT c.id FROM chunks c JOIN notes n ON n.id=c.note_id WHERE c.note_id=$1 AND n.workspace_id=$2 ORDER BY c.idx LIMIT 1', [noteId, ws]);
    if (!c) return [];
    return this.group(await this.vs.similarToPoint(c.id, ws, limit * 3, noteId)).slice(0, limit);
  }
}

@Controller('search')
@UseGuards(AuthGuard)
export class SearchController {
  constructor(private s: SearchService) {}
  @Post('semantic') async sem(@Req() r: any, @Body() b: any) { return { results: await this.s.semantic(r.user.ws, b.query, b.filters?.source, b.limit) }; }
  @Post('hybrid') async hyb(@Req() r: any, @Body() b: any) { return { results: await this.s.hybrid(r.user.ws, b.query, b.alpha ?? 0.7, b.filters?.source, b.limit) }; }
  @Post('similar-notes') async sim(@Req() r: any, @Body() b: any) { return { results: await this.s.similar(r.user.ws, b.note_id, b.limit) }; }
}
