import { BadRequestException, Body, Controller, Get, Injectable, NotFoundException, OnModuleInit, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { AuthGuard } from '../auth/auth';
import { Role } from '../roles';
import { Db } from '../db';
import { VectorStore } from '../search/vector.store';
import { Llm } from './llm';
import { kmeans, louvain, pagerank } from './math';
import { isEmerging, topicTerms } from './topics';
import { Neo4j } from './neo4j';

const STOP = new Set('the and for that with this from have are was were will your about into than then them they what when which their there been also more most such can not but you its our how why use used using one two'.split(' '));

@Injectable()
export class GraphService implements OnModuleInit {
  constructor(private db: Db, private vs: VectorStore, private neo: Neo4j, private llm: Llm) {}

  async onModuleInit() { // idempotent DDL (also upgrades Phase 1 databases)
    await this.db.q('CREATE TABLE IF NOT EXISTS clusters(id uuid PRIMARY KEY, workspace_id uuid REFERENCES workspaces ON DELETE CASCADE, label text, node_count int, created_at timestamptz DEFAULT now())');
    await this.db.q('ALTER TABLE notes ADD COLUMN IF NOT EXISTS cluster_id uuid REFERENCES clusters ON DELETE SET NULL');
    try { await this.neo.run('CREATE CONSTRAINT note_id IF NOT EXISTS FOR (n:Note) REQUIRE n.id IS UNIQUE'); }
    catch (e: any) { console.warn('Neo4j unavailable at boot; graph features degraded:', e.message); } // API still serves search/ingestion
  }

  async removeWorkspace(ws: string) {
    try { await this.neo.run('MATCH (n {workspace_id:$ws}) DETACH DELETE n', { ws }); } catch (e: any) { console.warn('graph cleanup skipped:', e.message); }
  }
  async removeNote(id: string) { // never block deletion on the graph store
    try { await this.neo.run('MATCH (n:Note {id:$id}) DETACH DELETE n', { id }); } catch (e: any) { console.warn('graph cleanup skipped:', e.message); }
  }

  /** Upsert the Note node, then connect it to its nearest neighbours above the similarity threshold. */
  async indexNote(noteId: string) {
    const [n] = await this.db.q('SELECT id,workspace_id,title,source_type,cluster_id FROM notes WHERE id=$1', [noteId]);
    if (!n) return;
    await this.neo.run('MERGE (n:Note {id:$id}) SET n.title=$t, n.workspace_id=$ws, n.source=$s', { id: n.id, t: n.title, ws: n.workspace_id, s: n.source_type });
    await this.neo.run('MATCH (n:Note {id:$id})-[r:RELATED_TO {auto:true}]-() DELETE r', { id: n.id }); // note changed => recompute
    // explicit [[wikilinks]] (Obsidian) become directed REFERENCES edges, in both directions of discovery
    const out = await this.db.q('SELECT n2.id, n2.title FROM note_links l JOIN notes n2 ON n2.workspace_id=l.workspace_id AND lower(n2.title)=lower(l.target) WHERE l.note_id=$1 AND n2.id<>$1', [n.id]);
    const inn = await this.db.q('SELECT l.note_id AS id, s.title FROM note_links l JOIN notes s ON s.id=l.note_id WHERE l.workspace_id=$1 AND lower(l.target)=lower($2) AND l.note_id<>$3', [n.workspace_id, n.title, n.id]);
    await this.neo.run('MATCH (n:Note {id:$id})-[r:REFERENCES]->() DELETE r', { id: n.id });
    for (const m of out) await this.neo.run('MATCH (a:Note {id:$a}) MERGE (b:Note {id:$b}) ON CREATE SET b.title=$bt, b.workspace_id=$ws MERGE (a)-[:REFERENCES]->(b)', { a: n.id, b: m.id, bt: m.title, ws: n.workspace_id });
    for (const m of inn) await this.neo.run('MATCH (b:Note {id:$b}) MERGE (a:Note {id:$a}) ON CREATE SET a.title=$at, a.workspace_id=$ws MERGE (a)-[:REFERENCES]->(b)', { a: m.id, b: n.id, at: m.title, ws: n.workspace_id });
    const v = (await this.vs.noteVectors(n.workspace_id, n.id)).get(n.id);
    if (!v) return;
    const th = Number(process.env.GRAPH_THRESHOLD || 0.82), best = new Map<string, any>();
    for (const h of await this.vs.search(v, n.workspace_id, 60, undefined, n.id)) {
      const id = (h.payload as any).note_id;
      if (h.score >= th && !best.has(id)) best.set(id, { id, title: (h.payload as any).title, score: h.score });
    }
    const top = [...best.values()].slice(0, 10);
    for (const m of top) {
      await this.neo.run(`MATCH (a:Note {id:$a}) MERGE (b:Note {id:$b}) ON CREATE SET b.title=$bt, b.workspace_id=$ws
        MERGE (a)-[r:RELATED_TO]-(b) SET r.similarity=$s, r.auto=true`, { a: n.id, b: m.id, bt: m.title, ws: n.workspace_id, s: +m.score.toFixed(4) });
    }
    if (this.llm.enabled && process.env.GRAPH_LLM_EDGES === 'true') for (const m of top.slice(0, 3)) await this.classifyPair(n.id, m.id).catch(() => null);
  }

  /** Ask the LLM whether two notes contradict / support each other; store the edge if confident. */
  async classifyPair(a: string, b: string) {
    const rows = await this.db.q('SELECT id,title,left(content_text,1500) AS t FROM notes WHERE id = ANY($1)', [[a, b]]);
    if (rows.length < 2) return null;
    const [A, B] = [rows.find(r => r.id === a), rows.find(r => r.id === b)];
    const out = await this.llm.complete(`Note A: ${A.title}\n${A.t}\n\nNote B: ${B.title}\n${B.t}\n\nDo they contradict, support, or are they unrelated? Reply with JSON only: {"relation":"contradict|support|unrelated","explanation":"one sentence","confidence":0-1}`);
    const j = JSON.parse(out.replace(/```json|```/g, '').trim());
    const type = j.relation === 'contradict' ? 'CONTRADICTS' : j.relation === 'support' ? 'SUPPORTS' : null;
    if (type && j.confidence >= 0.6) await this.neo.run(`MATCH (a:Note {id:$a}),(b:Note {id:$b}) MERGE (a)-[r:${type}]-(b) SET r.explanation=$e, r.confidence=$c`, { a, b, e: j.explanation, c: j.confidence });
    return j;
  }

  /** User-accepted connection (from the Discoveries UI). Both notes must belong to the workspace. */
  async addEdge(ws: string, a: string, b: string, type = 'RELATED_TO') {
    if (!['RELATED_TO', 'SUPPORTS', 'CONTRADICTS'].includes(type) || a === b) throw new BadRequestException('type must be RELATED_TO, SUPPORTS or CONTRADICTS, between two different notes');
    const ok = await this.db.q('SELECT id FROM notes WHERE id = ANY($1) AND workspace_id=$2', [[a, b], ws]);
    if (ok.length !== 2) throw new NotFoundException('Notes not found in this workspace');
    await this.neo.run(`MATCH (x:Note {id:$a}),(y:Note {id:$b}) MERGE (x)-[r:${type}]-(y) SET r.manual=true, r.accepted_at=datetime()`, { a, b });
    return { created: true };
  }
  /** Topics = clusters described by c-TF-IDF keywords, plus emerging-topic detection (recent notes clustering together). Not BERTopic itself: no UMAP/HDBSCAN. */
  async topics(ws: string, days = 30) {
    const rows = await this.db.q('SELECT c.id, c.label, left(n.content_text,3000) AS t, n.title, n.created_at FROM clusters c JOIN notes n ON n.cluster_id=c.id WHERE c.workspace_id=$1', [ws]);
    const groups = new Map<string, string[]>(), meta = new Map<string, { label: string; size: number; recent: number }>(), cut = Date.now() - days * 864e5;
    for (const r of rows) {
      groups.set(r.id, [...(groups.get(r.id) || []), `${r.title} ${r.title} ${r.t || ''}`]);
      const m = meta.get(r.id) || { label: r.label, size: 0, recent: 0 }; m.size++; if (+new Date(r.created_at) >= cut) m.recent++; meta.set(r.id, m);
    }
    const terms = topicTerms(groups), overall = rows.length ? rows.filter(r => +new Date(r.created_at) >= cut).length / rows.length : 0;
    return [...meta].map(([id, m]) => ({ id, label: m.label, size: m.size, keywords: terms.get(id) || [], recent_count: m.recent, recent_share: +(m.recent / m.size).toFixed(2), emerging: isEmerging(m.recent, m.size, overall) })).sort((a, b) => +b.emerging - +a.emerging || b.size - a.size);
  }
  async network(ws: string, limit: number, type?: string, min = 0) {
    const nodes = await this.db.q('SELECT n.id,n.title,n.source_type AS source,n.cluster_id,n.created_at FROM notes n WHERE n.workspace_id=$1 AND n.status=\'indexed\' ORDER BY n.updated_at DESC LIMIT $2', [ws, limit]);
    const ids = nodes.map(n => n.id);
    const edges = ids.length ? await this.neo.run(`MATCH (a:Note)-[r]-(b:Note) WHERE a.id IN $ids AND b.id IN $ids AND a.id < b.id AND ($type IS NULL OR type(r)=$type) AND coalesce(r.similarity,1.0) >= $min
      RETURN a.id AS source, b.id AS target, type(r) AS type, r.similarity AS similarity, r.explanation AS explanation`, { ids, type: type || null, min }).catch((e: any) => { console.warn('graph edges unavailable:', e.message); return [] as any[]; }) : [] as any[];
    const rank = pagerank(ids, edges.map(e => [e.source, e.target]));
    return { nodes: nodes.map(n => ({ ...n, rank: rank.get(n.id) ?? 0 })), edges };
  }
  async neighbors(ws: string, id: string) {
    const edges = await this.neo.run('MATCH (a:Note {id:$id, workspace_id:$ws})-[r]-(b:Note) RETURN a.id AS source, b.id AS target, type(r) AS type, r.similarity AS similarity, b.title AS title ORDER BY coalesce(r.similarity,1) DESC LIMIT 50', { id, ws });
    return { edges };
  }

  async rebuildEdges(ws: string) { // backfill after changing the threshold or model
    const notes = await this.db.q("SELECT id FROM notes WHERE workspace_id=$1 AND status='indexed'", [ws]);
    for (const n of notes) await this.indexNote(n.id);
    return { notes: notes.length };
  }

  /** method 'kmeans' (default; k ~ sqrt(n/2)) or 'louvain' (no k; communities of the nearest-neighbour similarity graph). */
  async rebuildClusters(ws: string, k?: number, method: 'kmeans' | 'louvain' = 'kmeans') {
    const m = await this.vs.noteVectors(ws), ids = [...m.keys()];
    if (ids.length < 2) return [];
    let assign: number[];
    if (method === 'louvain') {
      // kNN similarity graph (top-8 neighbours per note, weighted by cosine), then fold stray single-note communities into their strongest neighbour
      const idx = new Map(ids.map((id, i) => [id, i])), min = Number(process.env.LOUVAIN_MIN_SIM || 0.05), edges: [number, number, number][] = [], nbr: [number, number][][] = ids.map(() => []);
      for (let s = 0; s < ids.length; s += 64) { // batched: one round trip per 64 notes instead of one per note
        const part = ids.slice(s, s + 64), res = await this.vs.searchBatch(part.map(id => m.get(id)!), ws, 9, part);
        part.forEach((_, k) => { const i = s + k; for (const h of res[k].slice(0, 8)) {
          const j = idx.get((h.payload as any).note_id); if (j !== undefined && h.score >= min) { edges.push([i, j, h.score]); nbr[i].push([j, h.score]); nbr[j].push([i, h.score]); }
        } });
      }
      assign = louvain(ids.length, edges);
      const size = new Map<number, number>(); assign.forEach(c => size.set(c, (size.get(c) || 0) + 1));
      assign = assign.map((c, i) => {
        if (size.get(c)! > 1 || !nbr[i].length) return c;
        const w = new Map<number, number>(); nbr[i].forEach(([j, s]) => w.set(assign[j], (w.get(assign[j]) || 0) + s));
        return [...w].sort((x, y) => y[1] - x[1])[0][0];
      });
    } else {
      k = Math.max(2, Math.min(k ?? Math.ceil(Math.sqrt(ids.length / 2)), 12, ids.length));
      assign = kmeans(ids.map(i => m.get(i)!), k).assign;
    }
    const groups = new Map<number, string[]>(); assign.forEach((c, i) => groups.set(c, [...(groups.get(c) || []), ids[i]]));
    const texts = new Map<number, string[]>(); const titles = new Map<number, string[]>();
    for (const [c, nids] of groups) {
      const rows = await this.db.q('SELECT title, left(content_text,3000) AS t FROM notes WHERE id = ANY($1)', [nids]);
      titles.set(c, rows.map(r => r.title)); texts.set(c, rows.map(r => `${r.title} ${r.title} ${r.t || ''}`));
    }
    const labels = await this.labels(texts, titles);
    await this.db.q('UPDATE notes SET cluster_id=NULL WHERE workspace_id=$1', [ws]);
    await this.db.q('DELETE FROM clusters WHERE workspace_id=$1', [ws]);
    const out = [], rows: any[] = [];
    for (const [c, nids] of groups) {
      const id = randomUUID();
      await this.db.q('INSERT INTO clusters(id,workspace_id,label,node_count) VALUES($1,$2,$3,$4)', [id, ws, labels.get(c), nids.length]);
      await this.db.q('UPDATE notes SET cluster_id=$1 WHERE id = ANY($2)', [id, nids]);
      nids.forEach(n => rows.push({ id: n, c: id }));
      out.push({ id, label: labels.get(c), node_count: nids.length });
    }
    await this.neo.run('UNWIND $rows AS row MATCH (n:Note {id:row.id}) SET n.cluster_id=row.c', { rows }).catch((e: any) => console.warn('cluster ids not mirrored to graph:', e.message));
    return out;
  }
  /** TF-IDF keywords per cluster; replaced by a short LLM label when ANTHROPIC_API_KEY is set. */
  private async labels(texts: Map<number, string[]>, titles: Map<number, string[]>) {
    const tf = new Map<number, Map<string, number>>(), df = new Map<string, number>();
    for (const [c, docs] of texts) {
      const f = new Map<string, number>();
      for (const w of docs.join(' ').toLowerCase().match(/[a-z]{4,}/g) || []) if (!STOP.has(w)) f.set(w, (f.get(w) || 0) + 1);
      tf.set(c, f); f.forEach((_, w) => df.set(w, (df.get(w) || 0) + 1));
    }
    const out = new Map<number, string>();
    for (const [c, f] of tf) {
      const kw = [...f].map(([w, n]) => [w, n * (Math.log(tf.size / df.get(w)!) + 0.05)] as [string, number]).sort((a, b) => b[1] - a[1]).slice(0, 3).map(x => x[0]);
      let label = kw.join(' · ') || `Cluster ${c + 1}`;
      if (this.llm.enabled) try { label = (await this.llm.complete(`Give a 2-4 word topic label (no quotes) for notes titled:\n${titles.get(c)!.slice(0, 15).join('\n')}`, 20)) || label; } catch {}
      out.set(c, label);
    }
    return out;
  }
}

@Controller('graph')
@UseGuards(AuthGuard)
export class GraphController {
  constructor(private g: GraphService, private db: Db) {}
  @Get('network') network(@Req() r: any, @Query() q: any) { return this.g.network(r.user.ws, Math.min(+q.limit || 500, 2000), q.type, +q.min_similarity || 0); }
  @Get('relationships') async rel(@Req() r: any, @Query('type') t = 'CONTRADICTS') { return (await this.g.network(r.user.ws, 2000, t.toUpperCase())).edges; }
  @Get('neighbors/:id') neighbors(@Req() r: any, @Param('id') id: string) { return this.g.neighbors(r.user.ws, id); }
  @Get('topics') topics(@Req() r: any, @Query('days') days?: string) { return this.g.topics(r.user.ws, Math.min(Math.max(+(days || 30), 1), 365)); }
  @Get('clusters') clusters(@Req() r: any) { return this.db.q('SELECT id,label,node_count FROM clusters WHERE workspace_id=$1 ORDER BY node_count DESC', [r.user.ws]); }
  @Role('editor') @Post('clusters/rebuild') rebuild(@Req() r: any, @Body() b: { k?: number; method?: 'kmeans' | 'louvain' }) { return this.g.rebuildClusters(r.user.ws, b?.k, b?.method === 'louvain' ? 'louvain' : 'kmeans'); }
  @Role('editor') @Post('edges/rebuild') edges(@Req() r: any) { return this.g.rebuildEdges(r.user.ws); }
  @Role('editor') @Post('edges') add(@Req() r: any, @Body() b: { a: string; b: string; type?: string }) { return this.g.addEdge(r.user.ws, b.a, b.b, b.type); }
  @Role('editor') @Post('analyze-pair') pair(@Body() b: { a: string; b: string }) { return this.g.classifyPair(b.a, b.b); }
}
