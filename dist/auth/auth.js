"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.AuthController = exports.AuthGuard = void 0;
const common_1 = require("@nestjs/common");
const core_1 = require("@nestjs/core");
const jwt_1 = require("@nestjs/jwt");
const bcrypt = __importStar(require("bcryptjs"));
const crypto_1 = require("crypto");
const crypto_2 = require("../crypto");
const db_1 = require("../db");
const roles_1 = require("../roles");
const recovery_1 = require("./recovery");
const totp_1 = require("./totp");
let AuthGuard = class AuthGuard {
    constructor(jwt, db, reflector) {
        this.jwt = jwt;
        this.db = db;
        this.reflector = reflector;
    }
    async canActivate(c) {
        const req = c.switchToHttp().getRequest();
        const t = (req.headers.authorization || '').replace('Bearer ', '');
        let p;
        try {
            p = this.jwt.verify(t);
        }
        catch {
            throw new common_1.UnauthorizedException();
        }
        const [u] = await this.db.q('SELECT u.token_version, m.role FROM users u LEFT JOIN workspace_members m ON m.user_id=u.id AND m.workspace_id=$2 WHERE u.id=$1', [p.sub, p.ws || null]);
        if (!u || u.token_version !== (p.tv ?? 0) || !u.role)
            throw new common_1.UnauthorizedException(); // deleted account, signed out everywhere, or removed from this workspace
        req.user = { ...p, role: u.role };
        const min = this.reflector.getAllAndOverride('role', [c.getHandler(), c.getClass()]);
        if (min)
            (0, roles_1.need)(req, min);
        return true;
    }
};
exports.AuthGuard = AuthGuard;
exports.AuthGuard = AuthGuard = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [jwt_1.JwtService, db_1.Db, core_1.Reflector])
], AuthGuard);
const sha = (t) => (0, crypto_1.createHash)('sha256').update(t).digest('hex');
const fails = new Map(); // 5 failed logins / 10 min / email => 429 (also protects the 6-digit MFA code)
const throttle = (k) => { if ((fails.get(k) || []).filter(t => Date.now() - t < 600000).length >= 5)
    throw new common_1.HttpException('Too many failed attempts. Try again in a few minutes.', 429); };
setInterval(() => { const cut = Date.now() - 600000; for (const [k, v] of fails)
    if (!v.some(t => t > cut))
        fails.delete(k); }, 300000).unref();
const fail = (k) => fails.set(k, [...(fails.get(k) || []).filter(t => Date.now() - t < 600000), Date.now()]);
let AuthController = class AuthController {
    constructor(db, jwt) {
        this.db = db;
        this.jwt = jwt;
    }
    /** Short-lived access JWT + rotating opaque refresh token (only its hash is stored; a family id ties a rotation chain together). */
    async issue(u, ws, family = (0, crypto_1.randomUUID)()) {
        const ttl = Number(process.env.ACCESS_TTL_SEC || 900), refresh = (0, crypto_1.randomBytes)(32).toString('base64url');
        await this.db.q("INSERT INTO refresh_tokens(user_id,family,token_hash,expires_at) VALUES($1,$2,$3, now() + ($4 || ' days')::interval)", [u.id, family, sha(refresh), String(Number(process.env.REFRESH_TTL_DAYS || 30))]);
        return { token: this.jwt.sign({ sub: u.id, ws, tv: u.token_version ?? 0 }, { expiresIn: ttl }), refresh_token: refresh, expires_in: ttl };
    }
    /** Accepts a code only if it matches AND its 30s step is newer than the last one used (no replay). */
    async checkCode(u, code) {
        const step = (0, totp_1.verifyTotp)((0, crypto_2.dec)(u.mfa_secret_enc), String(code || ''));
        if (step === null)
            return false;
        return (await this.db.q('UPDATE users SET mfa_last_step=$2 WHERE id=$1 AND mfa_last_step < $2 RETURNING id', [u.id, step])).length === 1;
    }
    /** Second factor: a 6-digit authenticator code OR a one-time recovery code (consumed atomically). */
    async second(u, code) {
        if ((0, recovery_1.looksLikeRecovery)(code)) {
            const used = await this.db.q('UPDATE users SET mfa_recovery = array_remove(mfa_recovery, $2) WHERE id=$1 AND $2 = ANY(mfa_recovery) RETURNING id', [u.id, (0, recovery_1.hashCode)(code)]);
            return used.length ? 'recovery' : null;
        }
        return (await this.checkCode(u, code)) ? 'totp' : null;
    }
    async newRecovery(id) { const codes = (0, recovery_1.genCodes)(); await this.db.q('UPDATE users SET mfa_recovery=$2 WHERE id=$1', [id, codes.map(recovery_1.hashCode)]); return codes; }
    /** The workspace for a new token: the user's active one if still a member, otherwise their first (owned first). */
    async pickWs(userId, preferred) {
        const rows = await this.db.q("SELECT workspace_id FROM workspace_members WHERE user_id=$1 ORDER BY (role='owner') DESC, created_at LIMIT 50", [userId]);
        return (preferred && rows.some((r) => r.workspace_id === preferred) ? preferred : rows[0]?.workspace_id);
    }
    async register(b) {
        if (!b.email || !b.password || b.password.length < 8)
            throw new common_1.UnauthorizedException('email + password (8+ chars) required');
        const [u] = await this.db.q('INSERT INTO users(email,password_hash) VALUES($1,$2) RETURNING id', [b.email.toLowerCase(), await bcrypt.hash(b.password, 10)]);
        const [w] = await this.db.q('INSERT INTO workspaces(owner_id,name) VALUES($1,$2) RETURNING id', [u.id, 'My Observatory']);
        const email = b.email.toLowerCase();
        await this.db.q("INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,'owner')", [w.id, u.id]);
        await this.db.q('UPDATE users SET active_workspace=$2 WHERE id=$1', [u.id, w.id]);
        await this.db.q('INSERT INTO workspace_members(workspace_id,user_id,role) SELECT workspace_id,$1,role FROM workspace_invites WHERE email=$2 ON CONFLICT DO NOTHING', [u.id, email]); // pending team invites
        await this.db.q('DELETE FROM workspace_invites WHERE email=$1', [email]);
        return this.issue(u, w.id);
    }
    async login(b) {
        const email = (b.email || '').toLowerCase();
        throttle(email);
        let used = null;
        const [u] = await this.db.q('SELECT * FROM users WHERE email=$1', [email]);
        if (!u || !(await bcrypt.compare(b.password || '', u.password_hash))) {
            fail(email);
            throw new common_1.UnauthorizedException();
        }
        if (u.mfa_enabled) {
            if (!b.code)
                throw new common_1.UnauthorizedException({ message: 'MFA code required', mfa_required: true });
            const kind = await this.second(u, b.code);
            if (!kind) {
                fail(email);
                throw new common_1.UnauthorizedException({ message: 'Invalid or reused code', mfa_required: true });
            }
            used = kind;
        }
        fails.delete(email);
        const wsId = await this.pickWs(u.id, u.active_workspace);
        if (!wsId)
            throw new common_1.UnauthorizedException('No workspace');
        const left = used === 'recovery' ? (await this.db.q('SELECT coalesce(array_length(mfa_recovery,1),0) AS n FROM users WHERE id=$1', [u.id]))[0].n : undefined;
        return { ...(await this.issue(u, wsId)), recovery_codes_left: left };
    }
    async refresh(b) {
        const [t] = await this.db.q('SELECT * FROM refresh_tokens WHERE token_hash=$1', [sha(String(b?.refresh_token || ''))]);
        if (!t)
            throw new common_1.UnauthorizedException('Invalid refresh token');
        if (t.revoked_at) { // an already-rotated token came back: assume theft and kill the whole chain
            await this.db.q('UPDATE refresh_tokens SET revoked_at = coalesce(revoked_at, now()) WHERE family=$1', [t.family]);
            throw new common_1.UnauthorizedException('Refresh token reuse detected; please sign in again');
        }
        if (new Date(t.expires_at) < new Date())
            throw new common_1.UnauthorizedException('Refresh token expired');
        const used = await this.db.q('UPDATE refresh_tokens SET revoked_at=now() WHERE id=$1 AND revoked_at IS NULL RETURNING id', [t.id]); // atomic: concurrent use of one token fails
        if (!used.length) {
            await this.db.q('UPDATE refresh_tokens SET revoked_at = coalesce(revoked_at, now()) WHERE family=$1', [t.family]);
            throw new common_1.UnauthorizedException();
        }
        const [u] = await this.db.q('SELECT id, token_version, active_workspace FROM users WHERE id=$1', [t.user_id]);
        const wsId = u ? await this.pickWs(u.id, u.active_workspace) : undefined;
        if (!u || !wsId)
            throw new common_1.UnauthorizedException();
        return this.issue(u, wsId, t.family);
    }
    async logout(b) {
        const [t] = await this.db.q('SELECT family FROM refresh_tokens WHERE token_hash=$1', [sha(String(b?.refresh_token || ''))]);
        if (t)
            await this.db.q('UPDATE refresh_tokens SET revoked_at = coalesce(revoked_at, now()) WHERE family=$1', [t.family]);
        return { ok: true };
    }
    async logoutAll(r) {
        await this.db.q('UPDATE users SET token_version = token_version + 1 WHERE id=$1', [r.user.sub]);
        await this.db.q('UPDATE refresh_tokens SET revoked_at = coalesce(revoked_at, now()) WHERE user_id=$1', [r.user.sub]);
        return { ok: true };
    }
    async setup(r) {
        const [u] = await this.db.q('SELECT email, mfa_enabled FROM users WHERE id=$1', [r.user.sub]);
        if (u.mfa_enabled)
            throw new common_1.HttpException('MFA is already enabled', 409);
        const secret = (0, totp_1.newSecret)();
        await this.db.q('UPDATE users SET mfa_secret_enc=$2, mfa_last_step=0 WHERE id=$1', [r.user.sub, (0, crypto_2.enc)(secret)]);
        return { secret, otpauth: (0, totp_1.otpauth)(u.email, secret) };
    }
    async enable(r, b) {
        const [u] = await this.db.q('SELECT * FROM users WHERE id=$1', [r.user.sub]);
        if (!u.mfa_secret_enc || u.mfa_enabled)
            throw new common_1.HttpException('Start setup first', 409);
        if (!(await this.checkCode(u, b?.code)))
            throw new common_1.UnauthorizedException('Invalid code');
        await this.db.q('UPDATE users SET mfa_enabled=true WHERE id=$1', [u.id]);
        return { enabled: true, recovery_codes: await this.newRecovery(u.id) }; // shown once; only hashes are stored
    }
    async disable(r, b) {
        const [u] = await this.db.q('SELECT * FROM users WHERE id=$1', [r.user.sub]);
        if (!u.mfa_enabled)
            throw new common_1.HttpException('MFA is not enabled', 409);
        if (!(await bcrypt.compare(b?.password || '', u.password_hash)) || !(await this.second(u, b?.code)))
            throw new common_1.UnauthorizedException('Password or code incorrect');
        await this.db.q("UPDATE users SET mfa_enabled=false, mfa_secret_enc=NULL, mfa_recovery='{}' WHERE id=$1", [u.id]);
        return { enabled: false };
    }
    async regenerate(r, b) {
        const [u] = await this.db.q('SELECT * FROM users WHERE id=$1', [r.user.sub]);
        if (!u.mfa_enabled)
            throw new common_1.HttpException('MFA is not enabled', 409);
        if (!(await bcrypt.compare(b?.password || '', u.password_hash)) || !(await this.second(u, b?.code)))
            throw new common_1.UnauthorizedException('Password or code incorrect');
        return { recovery_codes: await this.newRecovery(u.id) }; // invalidates all previous codes
    }
};
exports.AuthController = AuthController;
__decorate([
    (0, common_1.Post)('register'),
    __param(0, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], AuthController.prototype, "register", null);
__decorate([
    (0, common_1.Post)('login'),
    __param(0, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], AuthController.prototype, "login", null);
__decorate([
    (0, common_1.Post)('refresh'),
    __param(0, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], AuthController.prototype, "refresh", null);
__decorate([
    (0, common_1.Post)('logout'),
    __param(0, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], AuthController.prototype, "logout", null);
__decorate([
    (0, common_1.Post)('logout-all'),
    (0, common_1.UseGuards)(AuthGuard),
    __param(0, (0, common_1.Req)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], AuthController.prototype, "logoutAll", null);
__decorate([
    (0, common_1.Post)('mfa/setup'),
    (0, common_1.UseGuards)(AuthGuard),
    __param(0, (0, common_1.Req)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], AuthController.prototype, "setup", null);
__decorate([
    (0, common_1.Post)('mfa/enable'),
    (0, common_1.UseGuards)(AuthGuard),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], AuthController.prototype, "enable", null);
__decorate([
    (0, common_1.Post)('mfa/disable'),
    (0, common_1.UseGuards)(AuthGuard),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], AuthController.prototype, "disable", null);
__decorate([
    (0, common_1.Post)('mfa/recovery'),
    (0, common_1.UseGuards)(AuthGuard),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], AuthController.prototype, "regenerate", null);
exports.AuthController = AuthController = __decorate([
    (0, common_1.Controller)('auth'),
    __metadata("design:paramtypes", [db_1.Db, jwt_1.JwtService])
], AuthController);
