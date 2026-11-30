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
Object.defineProperty(exports, "__esModule", { value: true });
exports.SyncService = void 0;
const common_1 = require("@nestjs/common");
const db_1 = require("../db");
const connectors_1 = require("./connectors");
const ingestion_1 = require("./ingestion");
/** One entry point for every source type: dispatch, status bookkeeping, error capture. */
let SyncService = class SyncService {
    constructor(db, ing, conn) {
        this.db = db;
        this.ing = ing;
        this.conn = conn;
    }
    async sync(ws, id) {
        const [s] = await this.db.q('SELECT type FROM sources WHERE id=$1 AND workspace_id=$2', [id, ws]);
        if (!s)
            throw new common_1.NotFoundException('Source not found');
        try {
            const r = s.type === 'github' ? await this.ing.syncGithub(ws, id) : s.type === 'zotero' ? await this.conn.syncZotero(ws, id) : s.type === 'drive' ? await this.conn.syncDrive(ws, id) : s.type === 'onenote' ? await this.conn.syncOnenote(ws, id) : await this.ing.syncNotion(ws, id);
            await this.db.q('UPDATE sources SET last_error=NULL WHERE id=$1', [id]);
            return r;
        }
        catch (e) {
            await this.db.q("UPDATE sources SET status='error', last_error=$2 WHERE id=$1", [id, String(e.message).slice(0, 300)]);
            throw e instanceof common_1.HttpException ? e : new common_1.HttpException(`Sync failed: ${String(e.message).slice(0, 200)}`, 502); // upstream problem, not a server bug
        }
    }
};
exports.SyncService = SyncService;
exports.SyncService = SyncService = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [db_1.Db, ingestion_1.IngestionService, connectors_1.Connectors])
], SyncService);
