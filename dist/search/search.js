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
exports.SearchController = exports.SearchService = void 0;
const common_1 = require("@nestjs/common");
const auth_1 = require("../auth/auth");
const db_1 = require("../db");
const embedder_1 = require("../embeddings/embedder");
const vector_store_1 = require("./vector.store");
let SearchService = class SearchService {
    constructor(db, emb, vs) {
        this.db = db;
        this.emb = emb;
        this.vs = vs;
    }
    group(hits) {
        const m = new Map();
        for (const h of hits) {
            if (h.score <= 0)
                continue;
            const id = h.payload.note_id;
            if (!m.has(id))
                m.set(id, { note_id: id, title: h.payload.title, source: h.payload.source, similarity: +h.score.toFixed(4), snippet: String(h.payload.text).slice(0, 280) });
        }
        return [...m.values()];
    }
    async semantic(ws, query, source, limit = 10, chunkFactor = 3) {
        const v = await this.emb.embedQuery(query);
        return this.group(await this.vs.search(v, ws, Math.ceil(limit * chunkFactor), source)).slice(0, limit);
    }
    async keyword(ws, query, source, limit = 30) {
        return this.db.q(`SELECT n.id AS note_id, n.title, n.source_type AS source, ts_rank(c.tsv, q) AS rank, left(c.text,280) AS snippet
      FROM chunks c JOIN notes n ON n.id=c.note_id, plainto_tsquery('english',$2) q
      WHERE n.workspace_id=$1 AND c.tsv @@ q AND ($3::text IS NULL OR n.source_type=$3)
      ORDER BY rank DESC LIMIT $4`, [ws, query, source || null, limit]);
    }
    /** Reciprocal Rank Fusion, weighted alpha (vector) / 1-alpha (keyword). */
    async hybrid(ws, query, alpha = 0.7, source, limit = 10) {
        const [sem, kw] = await Promise.all([this.semantic(ws, query, source, 30, 1.5), this.keyword(ws, query, source)]);
        const K = 60, score = new Map();
        const add = (list, w) => list.forEach((r, i) => {
            const e = score.get(r.note_id) || { ...r, rrf: 0 };
            e.rrf += w / (K + i + 1);
            score.set(r.note_id, e);
        });
        add(sem, alpha);
        add(kw, 1 - alpha);
        return [...score.values()].sort((a, b) => b.rrf - a.rrf).slice(0, limit).map(({ rank, ...r }) => ({ ...r, rrf: +r.rrf.toFixed(5) }));
    }
    /** One Postgres lookup (which also proves the note belongs to this workspace), then one Qdrant query by point id. */
    async similar(ws, noteId, limit = 10) {
        const [c] = await this.db.q('SELECT c.id FROM chunks c JOIN notes n ON n.id=c.note_id WHERE c.note_id=$1 AND n.workspace_id=$2 ORDER BY c.idx LIMIT 1', [noteId, ws]);
        if (!c)
            return [];
        return this.group(await this.vs.similarToPoint(c.id, ws, limit * 3, noteId)).slice(0, limit);
    }
};
exports.SearchService = SearchService;
exports.SearchService = SearchService = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [db_1.Db, embedder_1.Embedder, vector_store_1.VectorStore])
], SearchService);
let SearchController = class SearchController {
    constructor(s) {
        this.s = s;
    }
    async sem(r, b) { return { results: await this.s.semantic(r.user.ws, b.query, b.filters?.source, b.limit) }; }
    async hyb(r, b) { return { results: await this.s.hybrid(r.user.ws, b.query, b.alpha ?? 0.7, b.filters?.source, b.limit) }; }
    async sim(r, b) { return { results: await this.s.similar(r.user.ws, b.note_id, b.limit) }; }
};
exports.SearchController = SearchController;
__decorate([
    (0, common_1.Post)('semantic'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], SearchController.prototype, "sem", null);
__decorate([
    (0, common_1.Post)('hybrid'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], SearchController.prototype, "hyb", null);
__decorate([
    (0, common_1.Post)('similar-notes'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], SearchController.prototype, "sim", null);
exports.SearchController = SearchController = __decorate([
    (0, common_1.Controller)('search'),
    (0, common_1.UseGuards)(auth_1.AuthGuard),
    __metadata("design:paramtypes", [SearchService])
], SearchController);
