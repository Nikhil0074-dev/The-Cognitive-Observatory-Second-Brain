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
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.GraphController = exports.GraphService = void 0;
const common_1 = require("@nestjs/common");
const crypto_1 = require("crypto");
const auth_1 = require("../auth/auth");
const roles_1 = require("../roles");
const db_1 = require("../db");
const vector_store_1 = require("../search/vector.store");
const llm_1 = require("./llm");
const math_1 = require("./math");
const topics_1 = require("./topics");
const neo4j_1 = require("./neo4j");
const STOP = new Set('the and for that with this from have are was were will your about into than then them they what when which their there been also more most such can not but you its our how why use used using one two'.split(' '));
let GraphService = class GraphService {
    constructor(db, vs, neo, llm) {
        this.db = db;
        this.vs = vs;
        this.neo = neo;
        this.llm = llm;
    }
    async onModuleInit() {
        await this.db.q('CREATE TABLE IF NOT EXISTS clusters(id uuid PRIMARY KEY, workspace_id uuid REFERENCES workspaces ON DELETE CASCADE, label text, node_count int, created_at timestamptz DEFAULT now())');
        await this.db.q('ALTER TABLE notes ADD COLUMN IF NOT EXISTS cluster_id uuid REFERENCES clusters ON DELETE SET NULL');
        try {
            await this.neo.run('CREATE CONSTRAINT note_id IF NOT EXISTS FOR (n:Note) REQUIRE n.id IS UNIQUE');
        }
        catch (e) {
            console.warn('Neo4j unavailable at boot; graph features degraded:', e.message);
        } // API still serves search/ingestion
    }
    async removeWorkspace(ws) {
        try {
            await this.neo.run('MATCH (n {workspace_id:$ws}) DETACH DELETE n', { ws });
        }
        catch (e) {
            console.warn('graph cleanup skipped:', e.message);
        }
    }
    async removeNote(id) {
        try {
            await this.neo.run('MATCH (n:Note {id:$id}) DETACH DELETE n', { id });
        }
        catch (e) {
            console.warn('graph cleanup skipped:', e.message);
        }
    }
    /** Upsert the Note node, then connect it to its nearest neighbours above the similarity threshold. */
    async indexNote(noteId) {
        const [n] = await this.db.q('SELECT id,workspace_id,title,source_type,cluster_id FROM notes WHERE id=$1', [noteId]);
        if (!n)
            return;
        await this.neo.run('MERGE (n:Note {id:$id}) SET n.title=$t, n.workspace_id=$ws, n.source=$s', { id: n.id, t: n.title, ws: n.workspace_id, s: n.source_type });
        await this.neo.run('MATCH (n:Note {id:$id})-[r:RELATED_TO {auto:true}]-() DELETE r', { id: n.id }); // note changed => recompute
        // explicit [[wikilinks]] (Obsidian) become directed REFERENCES edges, in both directions of discovery
        const out = await this.db.q('SELECT n2.id, n2.title FROM note_links l JOIN notes n2 ON n2.workspace_id=l.workspace_id AND lower(n2.title)=lower(l.target) WHERE l.note_id=$1 AND n2.id<>$1', [n.id]);
        const inn = await this.db.q('SELECT l.note_id AS id, s.title FROM note_links l JOIN notes s ON s.id=l.note_id WHERE l.workspace_id=$1 AND lower(l.target)=lower($2) AND l.note_id<>$3', [n.workspace_id, n.title, n.id]);
        await this.neo.run('MATCH (n:Note {id:$id})-[r:REFERENCES]->() DELETE r', { id: n.id });
        for (const m of out)
            await this.neo.run('MATCH (a:Note {id:$a}) MERGE (b:Note {id:$b}) ON CREATE SET b.title=$bt, b.workspace_id=$ws MERGE (a)-[:REFERENCES]->(b)', { a: n.id, b: m.id, bt: m.title, ws: n.workspace_id });
        for (const m of inn)
            await this.neo.run('MATCH (b:Note {id:$b}) MERGE (a:Note {id:$a}) ON CREATE SET a.title=$at, a.workspace_id=$ws MERGE (a)-[:REFERENCES]->(b)', { a: m.id, b: n.id, at: m.title, ws: n.workspace_id });
        const v = (await this.vs.noteVectors(n.workspace_id, n.id)).get(n.id);
        if (!v)
            return;
        const th = Number(process.env.GRAPH_THRESHOLD || 0.82), best = new Map();
        for (const h of await this.vs.search(v, n.workspace_id, 60, undefined, n.id)) {
            const id = h.payload.note_id;
            if (h.score >= th && !best.has(id))
                best.set(id, { id, title: h.payload.title, score: h.score });
        }
        const top = [...best.values()].slice(0, 10);
        for (const m of top) {
            await this.neo.run(`MATCH (a:Note {id:$a}) MERGE (b:Note {id:$b}) ON CREATE SET b.title=$bt, b.workspace_id=$ws
        MERGE (a)-[r:RELATED_TO]-(b) SET r.similarity=$s, r.auto=true`, { a: n.id, b: m.id, bt: m.title, ws: n.workspace_id, s: +m.score.toFixed(4) });
        }
        if (this.llm.enabled && process.env.GRAPH_LLM_EDGES === 'true')
            for (const m of top.slice(0, 3))
                await this.classifyPair(n.id, m.id).catch(() => null);
    }
    /** Ask the LLM whether two notes contradict / support each other; store the edge if confident. */
    async classifyPair(a, b) {
        const rows = await this.db.q('SELECT id,title,left(content_text,1500) AS t FROM notes WHERE id = ANY($1)', [[a, b]]);
        if (rows.length < 2)
            return null;
        const [A, B] = [rows.find(r => r.id === a), rows.find(r => r.id === b)];
        const out = await this.llm.complete(`Note A: ${A.title}\n${A.t}\n\nNote B: ${B.title}\n${B.t}\n\nDo they contradict, support, or are they unrelated? Reply with JSON only: {"relation":"contradict|support|unrelated","explanation":"one sentence","confidence":0-1}`);
        const j = JSON.parse(out.replace(/```json|```/g, '').trim());
        const type = j.relation === 'contradict' ? 'CONTRADICTS' : j.relation === 'support' ? 'SUPPORTS' : null;
        if (type && j.confidence >= 0.6)
            await this.neo.run(`MATCH (a:Note {id:$a}),(b:Note {id:$b}) MERGE (a)-[r:${type}]-(b) SET r.explanation=$e, r.confidence=$c`, { a, b, e: j.explanation, c: j.confidence });
        return j;
    }
    /** User-accepted connection (from the Discoveries UI). Both notes must belong to the workspace. */
    async addEdge(ws, a, b, type = 'RELATED_TO') {
        if (!['RELATED_TO', 'SUPPORTS', 'CONTRADICTS'].includes(type) || a === b)
            throw new common_1.BadRequestException('type must be RELATED_TO, SUPPORTS or CONTRADICTS, between two different notes');
        const ok = await this.db.q('SELECT id FROM notes WHERE id = ANY($1) AND workspace_id=$2', [[a, b], ws]);
        if (ok.length !== 2)
            throw new common_1.NotFoundException('Notes not found in this workspace');
        await this.neo.run(`MATCH (x:Note {id:$a}),(y:Note {id:$b}) MERGE (x)-[r:${type}]-(y) SET r.manual=true, r.accepted_at=datetime()`, { a, b });
        return { created: true };
    }
    /** Topics = clusters described by c-TF-IDF keywords, plus emerging-topic detection (recent notes clustering together). Not BERTopic itself: no UMAP/HDBSCAN. */
    async topics(ws, days = 30) {
        const rows = await this.db.q('SELECT c.id, c.label, left(n.content_text,3000) AS t, n.title, n.created_at FROM clusters c JOIN notes n ON n.cluster_id=c.id WHERE c.workspace_id=$1', [ws]);
        const groups = new Map(), meta = new Map(), cut = Date.now() - days * 864e5;
        for (const r of rows) {
            groups.set(r.id, [...(groups.get(r.id) || []), `${r.title} ${r.title} ${r.t || ''}`]);
            const m = meta.get(r.id) || { label: r.label, size: 0, recent: 0 };
            m.size++;
            if (+new Date(r.created_at) >= cut)
                m.recent++;
            meta.set(r.id, m);
        }
        const terms = (0, topics_1.topicTerms)(groups), overall = rows.length ? rows.filter(r => +new Date(r.created_at) >= cut).length / rows.length : 0;
        return [...meta].map(([id, m]) => ({ id, label: m.label, size: m.size, keywords: terms.get(id) || [], recent_count: m.recent, recent_share: +(m.recent / m.size).toFixed(2), emerging: (0, topics_1.isEmerging)(m.recent, m.size, overall) })).sort((a, b) => +b.emerging - +a.emerging || b.size - a.size);
    }
    async network(ws, limit, type, min = 0) {
        const nodes = await this.db.q('SELECT n.id,n.title,n.source_type AS source,n.cluster_id,n.created_at FROM notes n WHERE n.workspace_id=$1 AND n.status=\'indexed\' ORDER BY n.updated_at DESC LIMIT $2', [ws, limit]);
        const ids = nodes.map(n => n.id);
        const edges = ids.length ? await this.neo.run(`MATCH (a:Note)-[r]-(b:Note) WHERE a.id IN $ids AND b.id IN $ids AND a.id < b.id AND ($type IS NULL OR type(r)=$type) AND coalesce(r.similarity,1.0) >= $min
      RETURN a.id AS source, b.id AS target, type(r) AS type, r.similarity AS similarity, r.explanation AS explanation`, { ids, type: type || null, min }).catch((e) => { console.warn('graph edges unavailable:', e.message); return []; }) : [];
        const rank = (0, math_1.pagerank)(ids, edges.map(e => [e.source, e.target]));
        return { nodes: nodes.map(n => ({ ...n, rank: rank.get(n.id) ?? 0 })), edges };
    }
    async neighbors(ws, id) {
        const edges = await this.neo.run('MATCH (a:Note {id:$id, workspace_id:$ws})-[r]-(b:Note) RETURN a.id AS source, b.id AS target, type(r) AS type, r.similarity AS similarity, b.title AS title ORDER BY coalesce(r.similarity,1) DESC LIMIT 50', { id, ws });
        return { edges };
    }
    async rebuildEdges(ws) {
        const notes = await this.db.q("SELECT id FROM notes WHERE workspace_id=$1 AND status='indexed'", [ws]);
        for (const n of notes)
            await this.indexNote(n.id);
        return { notes: notes.length };
    }
    /** method 'kmeans' (default; k ~ sqrt(n/2)) or 'louvain' (no k; communities of the nearest-neighbour similarity graph). */
    async rebuildClusters(ws, k, method = 'kmeans') {
        const m = await this.vs.noteVectors(ws), ids = [...m.keys()];
        if (ids.length < 2)
            return [];
        let assign;
        if (method === 'louvain') {
            // kNN similarity graph (top-8 neighbours per note, weighted by cosine), then fold stray single-note communities into their strongest neighbour
            const idx = new Map(ids.map((id, i) => [id, i])), min = Number(process.env.LOUVAIN_MIN_SIM || 0.05), edges = [], nbr = ids.map(() => []);
            for (let s = 0; s < ids.length; s += 64) { // batched: one round trip per 64 notes instead of one per note
                const part = ids.slice(s, s + 64), res = await this.vs.searchBatch(part.map(id => m.get(id)), ws, 9, part);
                part.forEach((_, k) => {
                    const i = s + k;
                    for (const h of res[k].slice(0, 8)) {
                        const j = idx.get(h.payload.note_id);
                        if (j !== undefined && h.score >= min) {
                            edges.push([i, j, h.score]);
                            nbr[i].push([j, h.score]);
                            nbr[j].push([i, h.score]);
                        }
                    }
                });
            }
            assign = (0, math_1.louvain)(ids.length, edges);
            const size = new Map();
            assign.forEach(c => size.set(c, (size.get(c) || 0) + 1));
            assign = assign.map((c, i) => {
                if (size.get(c) > 1 || !nbr[i].length)
                    return c;
                const w = new Map();
                nbr[i].forEach(([j, s]) => w.set(assign[j], (w.get(assign[j]) || 0) + s));
                return [...w].sort((x, y) => y[1] - x[1])[0][0];
            });
        }
        else {
            k = Math.max(2, Math.min(k ?? Math.ceil(Math.sqrt(ids.length / 2)), 12, ids.length));
            assign = (0, math_1.kmeans)(ids.map(i => m.get(i)), k).assign;
        }
        const groups = new Map();
        assign.forEach((c, i) => groups.set(c, [...(groups.get(c) || []), ids[i]]));
        const texts = new Map();
        const titles = new Map();
        for (const [c, nids] of groups) {
            const rows = await this.db.q('SELECT title, left(content_text,3000) AS t FROM notes WHERE id = ANY($1)', [nids]);
            titles.set(c, rows.map(r => r.title));
            texts.set(c, rows.map(r => `${r.title} ${r.title} ${r.t || ''}`));
        }
        const labels = await this.labels(texts, titles);
        await this.db.q('UPDATE notes SET cluster_id=NULL WHERE workspace_id=$1', [ws]);
        await this.db.q('DELETE FROM clusters WHERE workspace_id=$1', [ws]);
        const out = [], rows = [];
        for (const [c, nids] of groups) {
            const id = (0, crypto_1.randomUUID)();
            await this.db.q('INSERT INTO clusters(id,workspace_id,label,node_count) VALUES($1,$2,$3,$4)', [id, ws, labels.get(c), nids.length]);
            await this.db.q('UPDATE notes SET cluster_id=$1 WHERE id = ANY($2)', [id, nids]);
            nids.forEach(n => rows.push({ id: n, c: id }));
            out.push({ id, label: labels.get(c), node_count: nids.length });
        }
        await this.neo.run('UNWIND $rows AS row MATCH (n:Note {id:row.id}) SET n.cluster_id=row.c', { rows }).catch((e) => console.warn('cluster ids not mirrored to graph:', e.message));
        return out;
    }
    /** TF-IDF keywords per cluster; replaced by a short LLM label when ANTHROPIC_API_KEY is set. */
    async labels(texts, titles) {
        const tf = new Map(), df = new Map();
        for (const [c, docs] of texts) {
            const f = new Map();
            for (const w of docs.join(' ').toLowerCase().match(/[a-z]{4,}/g) || [])
                if (!STOP.has(w))
                    f.set(w, (f.get(w) || 0) + 1);
            tf.set(c, f);
            f.forEach((_, w) => df.set(w, (df.get(w) || 0) + 1));
        }
        const out = new Map();
        for (const [c, f] of tf) {
            const kw = [...f].map(([w, n]) => [w, n * (Math.log(tf.size / df.get(w)) + 0.05)]).sort((a, b) => b[1] - a[1]).slice(0, 3).map(x => x[0]);
            let label = kw.join(' · ') || `Cluster ${c + 1}`;
            if (this.llm.enabled)
                try {
                    label = (await this.llm.complete(`Give a 2-4 word topic label (no quotes) for notes titled:\n${titles.get(c).slice(0, 15).join('\n')}`, 20)) || label;
                }
                catch { }
            out.set(c, label);
        }
        return out;
    }
};
exports.GraphService = GraphService;
exports.GraphService = GraphService = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [db_1.Db, vector_store_1.VectorStore, neo4j_1.Neo4j, llm_1.Llm])
], GraphService);
let GraphController = class GraphController {
    constructor(g, db) {
        this.g = g;
        this.db = db;
    }
    network(r, q) { return this.g.network(r.user.ws, Math.min(+q.limit || 500, 2000), q.type, +q.min_similarity || 0); }
    async rel(r, t = 'CONTRADICTS') { return (await this.g.network(r.user.ws, 2000, t.toUpperCase())).edges; }
    neighbors(r, id) { return this.g.neighbors(r.user.ws, id); }
    topics(r, days) { return this.g.topics(r.user.ws, Math.min(Math.max(+(days || 30), 1), 365)); }
    clusters(r) { return this.db.q('SELECT id,label,node_count FROM clusters WHERE workspace_id=$1 ORDER BY node_count DESC', [r.user.ws]); }
    rebuild(r, b) { return this.g.rebuildClusters(r.user.ws, b?.k, b?.method === 'louvain' ? 'louvain' : 'kmeans'); }
    edges(r) { return this.g.rebuildEdges(r.user.ws); }
    add(r, b) { return this.g.addEdge(r.user.ws, b.a, b.b, b.type); }
    pair(b) { return this.g.classifyPair(b.a, b.b); }
};
exports.GraphController = GraphController;
__decorate([
    (0, common_1.Get)('network'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Query)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", void 0)
], GraphController.prototype, "network", null);
__decorate([
    (0, common_1.Get)('relationships'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Query)('type')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], GraphController.prototype, "rel", null);
__decorate([
    (0, common_1.Get)('neighbors/:id'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", void 0)
], GraphController.prototype, "neighbors", null);
__decorate([
    (0, common_1.Get)('topics'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Query)('days')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", void 0)
], GraphController.prototype, "topics", null);
__decorate([
    (0, common_1.Get)('clusters'),
    __param(0, (0, common_1.Req)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", void 0)
], GraphController.prototype, "clusters", null);
__decorate([
    (0, roles_1.Role)('editor'),
    (0, common_1.Post)('clusters/rebuild'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", void 0)
], GraphController.prototype, "rebuild", null);
__decorate([
    (0, roles_1.Role)('editor'),
    (0, common_1.Post)('edges/rebuild'),
    __param(0, (0, common_1.Req)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", void 0)
], GraphController.prototype, "edges", null);
__decorate([
    (0, roles_1.Role)('editor'),
    (0, common_1.Post)('edges'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", void 0)
], GraphController.prototype, "add", null);
__decorate([
    (0, roles_1.Role)('editor'),
    (0, common_1.Post)('analyze-pair'),
    __param(0, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", void 0)
], GraphController.prototype, "pair", null);
exports.GraphController = GraphController = __decorate([
    (0, common_1.Controller)('graph'),
    (0, common_1.UseGuards)(auth_1.AuthGuard),
    __metadata("design:paramtypes", [GraphService, db_1.Db])
], GraphController);
