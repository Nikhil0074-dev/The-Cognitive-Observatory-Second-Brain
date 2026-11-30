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
exports.IngestionController = void 0;
const common_1 = require("@nestjs/common");
const platform_express_1 = require("@nestjs/platform-express");
const auth_1 = require("../auth/auth");
const roles_1 = require("../roles");
const db_1 = require("../db");
const embedder_1 = require("../embeddings/embedder");
const connectors_1 = require("./connectors");
const ingestion_1 = require("./ingestion");
const sync_1 = require("./sync");
let IngestionController = class IngestionController {
    constructor(ing, db, emb, syncSvc, conn) {
        this.ing = ing;
        this.db = db;
        this.emb = emb;
        this.syncSvc = syncSvc;
        this.conn = conn;
    }
    sources(r) { return this.db.q('SELECT id,type,status,last_sync_at,last_error FROM sources WHERE workspace_id=$1', [r.user.ws]); }
    async settings(r) {
        const [c] = await this.db.q("SELECT count(*)::int AS total, count(*) FILTER (WHERE status='indexed')::int AS indexed, count(*) FILTER (WHERE embedding_version IS DISTINCT FROM $2)::int AS outdated FROM notes WHERE workspace_id=$1", [r.user.ws, this.emb.version]);
        const hrs = process.env.SYNC_EVERY_MS ? +process.env.SYNC_EVERY_MS / 3.6e6 : +(process.env.SYNC_INTERVAL_HOURS || 6);
        return { embedding_version: this.emb.version, sync_interval_hours: hrs, graph_threshold: +(process.env.GRAPH_THRESHOLD || 0.82), llm_enabled: !!process.env.ANTHROPIC_API_KEY, role: r.user.role, workspace_id: r.user.ws, user_id: r.user.sub, mfa_enabled: !!(await this.db.q('SELECT 1 FROM users WHERE id=$1 AND mfa_enabled', [r.user.sub])).length, recovery_codes_left: (await this.db.q('SELECT coalesce(array_length(mfa_recovery,1),0) AS n FROM users WHERE id=$1', [r.user.sub]))[0].n, notes: c };
    }
    reindex(r) { return this.ing.reindex(r.user.ws, this.emb.version); }
    notion(r, b) { return this.ing.connectNotion(r.user.ws, b.token); }
    sync(r, id) { return this.syncSvc.sync(r.user.ws, id); }
    zotero(r, b) { return this.conn.connectZotero(r.user.ws, String(b?.user_id || ''), String(b?.api_key || '')); }
    github(r, b) { return this.ing.connectGithub(r.user.ws, b.repo, b.token); }
    async upload(r, files) {
        const res = [];
        for (const f of files || []) {
            if (/\.zip$/i.test(f.originalname)) {
                try {
                    res.push({ file: f.originalname, ...(await this.ing.importVault(r.user.ws, f.buffer)) });
                }
                catch (e) {
                    res.push({ file: f.originalname, error: e.message });
                }
                continue;
            }
            const ext = (f.originalname.split('.').pop() || '').toLowerCase(), type = ext === 'pdf' ? 'pdf' : ext === 'docx' ? 'docx' : ext === 'txt' ? 'text' : /^(png|jpe?g|tiff?|bmp|webp)$/.test(ext) ? 'image' : 'markdown';
            let text;
            try {
                text = await this.ing.extract(f);
            }
            catch (e) {
                console.warn('extract failed:', f.originalname, e.message);
                res.push({ file: f.originalname, error: /^OCR/.test(e.message) ? e.message : 'could not read this file (corrupt, encrypted or unsupported)' });
                continue;
            }
            if (text === null) {
                res.push({ file: f.originalname, error: 'unsupported type (md, txt, pdf, docx, images, or a vault .zip)' });
                continue;
            }
            if (!text.trim()) {
                res.push({ file: f.originalname, error: 'no text found (blank or unreadable image / scan)' });
                continue;
            }
            const first = text.split('\n').map(x => x.trim()).find(Boolean) || '';
            const title = text.match(/^#\s+(.+)$/m)?.[1] || (type === 'pdf' || type === 'docx' ? first.slice(0, 120) : '') || f.originalname.replace(/\.\w+$/, '');
            res.push({ file: f.originalname, ...(await this.ing.upsertNote(r.user.ws, { type, ref: f.originalname, title, text })) });
        }
        return res;
    }
    list(r, s) {
        return this.db.q('SELECT id,title,source_type,status,created_at,updated_at FROM notes WHERE workspace_id=$1 AND ($2::text IS NULL OR source_type=$2) ORDER BY updated_at DESC LIMIT 200', [r.user.ws, s || null]);
    }
    async one(r, id) {
        const [n] = await this.db.q('SELECT * FROM notes WHERE id=$1 AND workspace_id=$2', [id, r.user.ws]);
        if (!n)
            throw new common_1.NotFoundException();
        const links = await this.db.q('SELECT l.target, n2.id AS note_id FROM note_links l LEFT JOIN notes n2 ON n2.workspace_id=l.workspace_id AND lower(n2.title)=lower(l.target) WHERE l.note_id=$1', [id]);
        const backlinks = await this.db.q('SELECT n.id, n.title FROM note_links l JOIN notes n ON n.id=l.note_id WHERE l.workspace_id=$1 AND lower(l.target)=lower($2) AND n.id<>$3', [r.user.ws, n.title, id]);
        return { ...n, links, backlinks };
    }
    async del(r, id) { await this.ing.deleteNote(r.user.ws, id); return { deleted: true }; }
};
exports.IngestionController = IngestionController;
__decorate([
    (0, common_1.Get)('sources'),
    __param(0, (0, common_1.Req)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", void 0)
], IngestionController.prototype, "sources", null);
__decorate([
    (0, common_1.Get)('settings'),
    __param(0, (0, common_1.Req)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], IngestionController.prototype, "settings", null);
__decorate([
    (0, roles_1.Role)('editor'),
    (0, common_1.Post)('notes/reindex'),
    __param(0, (0, common_1.Req)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", void 0)
], IngestionController.prototype, "reindex", null);
__decorate([
    (0, roles_1.Role)('editor'),
    (0, common_1.Post)('sources/notion'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", void 0)
], IngestionController.prototype, "notion", null);
__decorate([
    (0, roles_1.Role)('editor'),
    (0, common_1.Post)('sources/:id/sync'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", void 0)
], IngestionController.prototype, "sync", null);
__decorate([
    (0, roles_1.Role)('editor'),
    (0, common_1.Post)('sources/zotero'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", void 0)
], IngestionController.prototype, "zotero", null);
__decorate([
    (0, roles_1.Role)('editor'),
    (0, common_1.Post)('sources/github'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", void 0)
], IngestionController.prototype, "github", null);
__decorate([
    (0, roles_1.Role)('editor'),
    (0, common_1.Post)('notes/upload'),
    (0, common_1.UseInterceptors)((0, platform_express_1.FilesInterceptor)('files', 200, { limits: { fileSize: 25 * 1024 * 1024 } })),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.UploadedFiles)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Array]),
    __metadata("design:returntype", Promise)
], IngestionController.prototype, "upload", null);
__decorate([
    (0, common_1.Get)('notes'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Query)('source')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", void 0)
], IngestionController.prototype, "list", null);
__decorate([
    (0, common_1.Get)('notes/:id'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], IngestionController.prototype, "one", null);
__decorate([
    (0, roles_1.Role)('editor'),
    (0, common_1.Delete)('notes/:id'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], IngestionController.prototype, "del", null);
exports.IngestionController = IngestionController = __decorate([
    (0, common_1.Controller)(),
    (0, common_1.UseGuards)(auth_1.AuthGuard),
    __metadata("design:paramtypes", [ingestion_1.IngestionService, db_1.Db, embedder_1.Embedder, sync_1.SyncService, connectors_1.Connectors])
], IngestionController);
