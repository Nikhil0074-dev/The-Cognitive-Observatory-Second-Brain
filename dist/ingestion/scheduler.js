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
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.SyncScheduler = void 0;
const common_1 = require("@nestjs/common");
const bullmq_1 = require("bullmq");
const ioredis_1 = __importDefault(require("ioredis"));
const db_1 = require("../db");
const sync_1 = require("./sync");
/** FR1: automatic incremental sync of every connected source (default every 6h; unchanged notes are skipped by checksum). */
let SyncScheduler = class SyncScheduler {
    constructor(db, sync) {
        this.db = db;
        this.sync = sync;
        this.conn = new ioredis_1.default(process.env.REDIS_URL, { maxRetriesPerRequest: null });
        this.queue = new bullmq_1.Queue('source-sync', { connection: this.conn });
    }
    async onModuleInit() {
        const every = Number(process.env.SYNC_EVERY_MS) || Number(process.env.SYNC_INTERVAL_HOURS || 6) * 3_600_000;
        await this.queue.upsertJobScheduler('all-sources', { every }, { name: 'sync-all' });
        new bullmq_1.Worker('source-sync', () => this.syncAll(), { connection: this.conn, concurrency: 1 });
    }
    async syncAll() {
        const rows = await this.db.q("SELECT id, workspace_id FROM sources WHERE type IN ('notion','github','zotero','drive','onenote')");
        let ok = 0, failed = 0;
        for (const s of rows) {
            try {
                await this.sync.sync(s.workspace_id, s.id);
                ok++;
            }
            catch (e) {
                failed++;
                console.warn(`sync ${s.id} failed: ${e.message}`);
            }
        } // one bad source never blocks the rest
        return { ok, failed };
    }
};
exports.SyncScheduler = SyncScheduler;
exports.SyncScheduler = SyncScheduler = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [db_1.Db, sync_1.SyncService])
], SyncScheduler);
