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
exports.WorkspacesController = void 0;
const common_1 = require("@nestjs/common");
const jwt_1 = require("@nestjs/jwt");
const auth_1 = require("./auth/auth");
const db_1 = require("./db");
const graph_1 = require("./graph/graph");
const vector_store_1 = require("./search/vector.store");
const ROLES = ['editor', 'viewer'];
/** Team workspaces: owner (everything, members, deletion) / editor (add and change content, sync) / viewer (read, search, ask). */
let WorkspacesController = class WorkspacesController {
    constructor(db, jwt, vs, graph) {
        this.db = db;
        this.jwt = jwt;
        this.vs = vs;
        this.graph = graph;
    }
    async roleIn(user, ws) { return (await this.db.q('SELECT role FROM workspace_members WHERE workspace_id=$1 AND user_id=$2', [ws, user]))[0]?.role; }
    async asMember(r, ws) { const role = await this.roleIn(r.user.sub, ws); if (!role)
        throw new common_1.NotFoundException('Workspace not found'); return role; } // 404, not 403: don't reveal that it exists
    async asOwner(r, ws) { if ((await this.asMember(r, ws)) !== 'owner')
        throw new common_1.ForbiddenException('Only the workspace owner can do this'); }
    list(r) {
        return this.db.q(`SELECT w.id, w.name, m.role, (w.id = $2) AS current, (SELECT count(*)::int FROM workspace_members x WHERE x.workspace_id=w.id) AS members
      FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id WHERE m.user_id=$1 ORDER BY (m.role='owner') DESC, w.created_at`, [r.user.sub, r.user.ws]);
    }
    async create(r, b) {
        const name = String(b?.name || '').trim().slice(0, 80);
        if (!name)
            throw new common_1.BadRequestException('A name is required');
        if ((await this.db.q('SELECT count(*)::int AS n FROM workspaces WHERE owner_id=$1', [r.user.sub]))[0].n >= 20)
            throw new common_1.ConflictException('You can own at most 20 workspaces');
        const [w] = await this.db.q('INSERT INTO workspaces(owner_id,name) VALUES($1,$2) RETURNING id', [r.user.sub, name]);
        await this.db.q("INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,'owner')", [w.id, r.user.sub]);
        return { id: w.id, name };
    }
    /** Makes `id` the active workspace (remembered across sessions) and returns an access token for it. */
    async switch(r, id) {
        const role = await this.asMember(r, id);
        await this.db.q('UPDATE users SET active_workspace=$2 WHERE id=$1', [r.user.sub, id]);
        const [u] = await this.db.q('SELECT token_version FROM users WHERE id=$1', [r.user.sub]), ttl = Number(process.env.ACCESS_TTL_SEC || 900);
        return { token: this.jwt.sign({ sub: r.user.sub, ws: id, tv: u.token_version }, { expiresIn: ttl }), expires_in: ttl, role };
    }
    async rename(r, id, b) {
        await this.asOwner(r, id);
        const name = String(b?.name || '').trim().slice(0, 80);
        if (!name)
            throw new common_1.BadRequestException('A name is required');
        await this.db.q('UPDATE workspaces SET name=$2 WHERE id=$1', [id, name]);
        return { id, name };
    }
    async remove(r, id) {
        await this.asOwner(r, id);
        if ((await this.db.q("SELECT count(*)::int AS n FROM workspace_members WHERE user_id=$1 AND role='owner'", [r.user.sub]))[0].n < 2)
            throw new common_1.ConflictException('This is your only workspace. Delete your account instead.');
        await this.vs.deleteWorkspace(id);
        await this.graph.removeWorkspace(id); // before the rows, so a failure leaves it retryable
        await this.db.q('DELETE FROM audit_log WHERE workspace_id=$1', [id]);
        await this.db.q('DELETE FROM workspaces WHERE id=$1', [id]); // cascades to members, notes, chunks, sources, clusters
        return { deleted: true };
    }
    async members(r, id) {
        const role = await this.asMember(r, id);
        const members = await this.db.q("SELECT m.user_id, u.email, m.role FROM workspace_members m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=$1 ORDER BY (m.role='owner') DESC, u.email", [id]);
        const invites = role === 'owner' ? await this.db.q('SELECT email, role FROM workspace_invites WHERE workspace_id=$1 ORDER BY email', [id]) : [];
        return { role, members, invites };
    }
    /** Adds an existing user directly; for an unknown email a pending invite is stored and applied when that person registers. */
    async add(r, id, b) {
        await this.asOwner(r, id);
        const email = String(b?.email || '').trim().toLowerCase();
        if (!/^\S+@\S+$/.test(email))
            throw new common_1.BadRequestException('A valid email is required');
        if (!ROLES.includes(b?.role))
            throw new common_1.BadRequestException('role must be editor or viewer');
        const [u] = await this.db.q('SELECT id FROM users WHERE email=$1', [email]);
        if (u) {
            if ((await this.roleIn(u.id, id)) === 'owner')
                throw new common_1.ConflictException('That user already owns this workspace');
            await this.db.q('INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,$3) ON CONFLICT (workspace_id,user_id) DO UPDATE SET role=EXCLUDED.role', [id, u.id, b.role]);
            return { added: true };
        }
        await this.db.q('INSERT INTO workspace_invites(workspace_id,email,role) VALUES($1,$2,$3) ON CONFLICT (workspace_id,email) DO UPDATE SET role=EXCLUDED.role', [id, email, b.role]);
        return { invited: true };
    }
    async setRole(r, id, uid, b) {
        await this.asOwner(r, id);
        if (!ROLES.includes(b?.role))
            throw new common_1.BadRequestException('role must be editor or viewer');
        if ((await this.roleIn(uid, id)) === 'owner')
            throw new common_1.ForbiddenException("The owner's role can only change by transferring ownership");
        const n = await this.db.q('UPDATE workspace_members SET role=$3 WHERE workspace_id=$1 AND user_id=$2 RETURNING user_id', [id, uid, b.role]);
        if (!n.length)
            throw new common_1.NotFoundException('Not a member');
        return { role: b.role };
    }
    /** The owner removes anyone else; any other member may remove themselves (leave). Access ends immediately. */
    async removeMember(r, id, uid) {
        const mine = await this.asMember(r, id);
        if (uid !== r.user.sub && mine !== 'owner')
            throw new common_1.ForbiddenException('Only the workspace owner can remove other members');
        if ((await this.roleIn(uid, id)) === 'owner')
            throw new common_1.ConflictException('The owner cannot leave or be removed. Transfer ownership or delete the workspace.');
        const n = await this.db.q('DELETE FROM workspace_members WHERE workspace_id=$1 AND user_id=$2 RETURNING user_id', [id, uid]);
        if (!n.length)
            throw new common_1.NotFoundException('Not a member');
        return { removed: true };
    }
    async cancelInvite(r, id, email) {
        await this.asOwner(r, id);
        await this.db.q('DELETE FROM workspace_invites WHERE workspace_id=$1 AND email=$2', [id, email.toLowerCase()]);
        return { cancelled: true };
    }
    async transfer(r, id, b) {
        await this.asOwner(r, id);
        if (!(await this.roleIn(b?.user_id, id)))
            throw new common_1.BadRequestException('The new owner must already be a member');
        await this.db.q("UPDATE workspace_members SET role='owner' WHERE workspace_id=$1 AND user_id=$2", [id, b.user_id]);
        await this.db.q("UPDATE workspace_members SET role='editor' WHERE workspace_id=$1 AND user_id=$2", [id, r.user.sub]);
        await this.db.q('UPDATE workspaces SET owner_id=$2 WHERE id=$1', [id, b.user_id]);
        return { owner: b.user_id };
    }
};
exports.WorkspacesController = WorkspacesController;
__decorate([
    (0, common_1.Get)(),
    __param(0, (0, common_1.Req)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", void 0)
], WorkspacesController.prototype, "list", null);
__decorate([
    (0, common_1.Post)(),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], WorkspacesController.prototype, "create", null);
__decorate([
    (0, common_1.Post)(':id/switch'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], WorkspacesController.prototype, "switch", null);
__decorate([
    (0, common_1.Patch)(':id'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id')),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], WorkspacesController.prototype, "rename", null);
__decorate([
    (0, common_1.Delete)(':id'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], WorkspacesController.prototype, "remove", null);
__decorate([
    (0, common_1.Get)(':id/members'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], WorkspacesController.prototype, "members", null);
__decorate([
    (0, common_1.Post)(':id/members'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id')),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], WorkspacesController.prototype, "add", null);
__decorate([
    (0, common_1.Patch)(':id/members/:uid'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id')),
    __param(2, (0, common_1.Param)('uid')),
    __param(3, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, String, Object]),
    __metadata("design:returntype", Promise)
], WorkspacesController.prototype, "setRole", null);
__decorate([
    (0, common_1.Delete)(':id/members/:uid'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id')),
    __param(2, (0, common_1.Param)('uid')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, String]),
    __metadata("design:returntype", Promise)
], WorkspacesController.prototype, "removeMember", null);
__decorate([
    (0, common_1.Delete)(':id/invites/:email'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id')),
    __param(2, (0, common_1.Param)('email')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, String]),
    __metadata("design:returntype", Promise)
], WorkspacesController.prototype, "cancelInvite", null);
__decorate([
    (0, common_1.Post)(':id/transfer'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id')),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], WorkspacesController.prototype, "transfer", null);
exports.WorkspacesController = WorkspacesController = __decorate([
    (0, common_1.Controller)('workspaces'),
    (0, common_1.UseGuards)(auth_1.AuthGuard),
    __metadata("design:paramtypes", [db_1.Db, jwt_1.JwtService, vector_store_1.VectorStore, graph_1.GraphService])
], WorkspacesController);
