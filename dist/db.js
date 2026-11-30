"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.Db = void 0;
const common_1 = require("@nestjs/common");
const pg_1 = require("pg");
let Db = class Db {
    constructor() {
        this.pool = new pg_1.Pool({ connectionString: process.env.DATABASE_URL });
        this.q = (t, p = []) => this.pool.query(t, p).then(r => r.rows).catch(e => { if (e.code === '22P02')
            throw new common_1.BadRequestException('Invalid id'); throw e; }); // malformed uuid => 400, not 500
    }
    async onModuleInit() {
        await this.q('ALTER TABLE sources ADD COLUMN IF NOT EXISTS last_error text');
        await this.q('ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_secret_enc text, ADD COLUMN IF NOT EXISTS mfa_enabled boolean DEFAULT false, ADD COLUMN IF NOT EXISTS mfa_last_step bigint DEFAULT 0, ADD COLUMN IF NOT EXISTS mfa_recovery text[] DEFAULT \'{}\'');
        await this.q('CREATE TABLE IF NOT EXISTS audit_log(id bigserial PRIMARY KEY, ts timestamptz DEFAULT now(), user_id uuid, workspace_id uuid, action text, resource text, ip text, status int)');
        await this.q('ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version int DEFAULT 0');
        await this.q('CREATE TABLE IF NOT EXISTS refresh_tokens(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid REFERENCES users ON DELETE CASCADE, family uuid NOT NULL, token_hash text UNIQUE NOT NULL, expires_at timestamptz NOT NULL, revoked_at timestamptz, created_at timestamptz DEFAULT now())');
        await this.q('CREATE INDEX IF NOT EXISTS refresh_family ON refresh_tokens(family)');
        await this.q('CREATE TABLE IF NOT EXISTS note_links(note_id uuid REFERENCES notes ON DELETE CASCADE, workspace_id uuid, target text)');
        await this.q('CREATE INDEX IF NOT EXISTS note_links_target ON note_links(workspace_id, lower(target))');
        await this.q("CREATE TABLE IF NOT EXISTS workspace_members(workspace_id uuid REFERENCES workspaces ON DELETE CASCADE, user_id uuid REFERENCES users ON DELETE CASCADE, role text NOT NULL CHECK (role IN ('owner','editor','viewer')), created_at timestamptz DEFAULT now(), PRIMARY KEY(workspace_id,user_id))");
        await this.q("CREATE TABLE IF NOT EXISTS workspace_invites(workspace_id uuid REFERENCES workspaces ON DELETE CASCADE, email text NOT NULL, role text NOT NULL CHECK (role IN ('editor','viewer')), created_at timestamptz DEFAULT now(), PRIMARY KEY(workspace_id,email))");
        await this.q('ALTER TABLE users ADD COLUMN IF NOT EXISTS active_workspace uuid');
        await this.q("INSERT INTO workspace_members(workspace_id,user_id,role) SELECT id, owner_id, 'owner' FROM workspaces ON CONFLICT DO NOTHING"); // upgrade single-user installs
        // stored full-text vector: ranking no longer recomputes to_tsvector() for every matching chunk (one-time table rewrite on upgrade)
        await this.q("ALTER TABLE chunks ADD COLUMN IF NOT EXISTS tsv tsvector GENERATED ALWAYS AS (to_tsvector('english', text)) STORED");
        await this.q('CREATE INDEX IF NOT EXISTS chunks_tsv ON chunks USING gin (tsv)');
        await this.q('DROP INDEX IF EXISTS chunks_fts');
        await this.q('CREATE INDEX IF NOT EXISTS audit_ws ON audit_log(workspace_id, id DESC)');
    }
};
exports.Db = Db;
exports.Db = Db = __decorate([
    (0, common_1.Injectable)()
], Db);
