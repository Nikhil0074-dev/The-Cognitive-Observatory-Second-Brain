import { Body, CanActivate, Controller, ExecutionContext, HttpException, Injectable, Post, Req, UnauthorizedException, UseGuards } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { dec, enc } from '../crypto';
import { Db } from '../db';
import { need } from '../roles';
import { genCodes, hashCode, looksLikeRecovery } from './recovery';
import { newSecret, otpauth, verifyTotp } from './totp';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private jwt: JwtService, private db: Db, private reflector: Reflector) {}
  async canActivate(c: ExecutionContext) {
    const req = c.switchToHttp().getRequest();
    const t = (req.headers.authorization || '').replace('Bearer ', '');
    let p: any; try { p = this.jwt.verify(t); } catch { throw new UnauthorizedException(); }
    const [u] = await this.db.q('SELECT u.token_version, m.role FROM users u LEFT JOIN workspace_members m ON m.user_id=u.id AND m.workspace_id=$2 WHERE u.id=$1', [p.sub, p.ws || null]);
    if (!u || u.token_version !== (p.tv ?? 0) || !u.role) throw new UnauthorizedException(); // deleted account, signed out everywhere, or removed from this workspace
    req.user = { ...p, role: u.role };
    const min = this.reflector.getAllAndOverride<string>('role', [c.getHandler(), c.getClass()]);
    if (min) need(req, min);
    return true;
  }
}

const sha = (t: string) => createHash('sha256').update(t).digest('hex');
const fails = new Map<string, number[]>(); // 5 failed logins / 10 min / email => 429 (also protects the 6-digit MFA code)
const throttle = (k: string) => { if ((fails.get(k) || []).filter(t => Date.now() - t < 600000).length >= 5) throw new HttpException('Too many failed attempts. Try again in a few minutes.', 429); };
setInterval(() => { const cut = Date.now() - 600000; for (const [k, v] of fails) if (!v.some(t => t > cut)) fails.delete(k); }, 300000).unref();
const fail = (k: string) => fails.set(k, [...(fails.get(k) || []).filter(t => Date.now() - t < 600000), Date.now()]);

@Controller('auth')
export class AuthController {
  constructor(private db: Db, private jwt: JwtService) {}
  /** Short-lived access JWT + rotating opaque refresh token (only its hash is stored; a family id ties a rotation chain together). */
  private async issue(u: any, ws: string, family: string = randomUUID()) {
    const ttl = Number(process.env.ACCESS_TTL_SEC || 900), refresh = randomBytes(32).toString('base64url');
    await this.db.q("INSERT INTO refresh_tokens(user_id,family,token_hash,expires_at) VALUES($1,$2,$3, now() + ($4 || ' days')::interval)", [u.id, family, sha(refresh), String(Number(process.env.REFRESH_TTL_DAYS || 30))]);
    return { token: this.jwt.sign({ sub: u.id, ws, tv: u.token_version ?? 0 }, { expiresIn: ttl }), refresh_token: refresh, expires_in: ttl };
  }
  /** Accepts a code only if it matches AND its 30s step is newer than the last one used (no replay). */
  private async checkCode(u: any, code: string) {
    const step = verifyTotp(dec(u.mfa_secret_enc), String(code || ''));
    if (step === null) return false;
    return (await this.db.q('UPDATE users SET mfa_last_step=$2 WHERE id=$1 AND mfa_last_step < $2 RETURNING id', [u.id, step])).length === 1;
  }

  /** Second factor: a 6-digit authenticator code OR a one-time recovery code (consumed atomically). */
  private async second(u: any, code: string): Promise<'totp' | 'recovery' | null> {
    if (looksLikeRecovery(code)) {
      const used = await this.db.q('UPDATE users SET mfa_recovery = array_remove(mfa_recovery, $2) WHERE id=$1 AND $2 = ANY(mfa_recovery) RETURNING id', [u.id, hashCode(code)]);
      return used.length ? 'recovery' : null;
    }
    return (await this.checkCode(u, code)) ? 'totp' : null;
  }
  private async newRecovery(id: string) { const codes = genCodes(); await this.db.q('UPDATE users SET mfa_recovery=$2 WHERE id=$1', [id, codes.map(hashCode)]); return codes; }

  /** The workspace for a new token: the user's active one if still a member, otherwise their first (owned first). */
  private async pickWs(userId: string, preferred?: string | null) {
    const rows = await this.db.q("SELECT workspace_id FROM workspace_members WHERE user_id=$1 ORDER BY (role='owner') DESC, created_at LIMIT 50", [userId]);
    return (preferred && rows.some((r: any) => r.workspace_id === preferred) ? preferred : rows[0]?.workspace_id) as string | undefined;
  }

  @Post('register')
  async register(@Body() b: { email: string; password: string }) {
    if (!b.email || !b.password || b.password.length < 8) throw new UnauthorizedException('email + password (8+ chars) required');
    const [u] = await this.db.q('INSERT INTO users(email,password_hash) VALUES($1,$2) RETURNING id', [b.email.toLowerCase(), await bcrypt.hash(b.password, 10)]);
    const [w] = await this.db.q('INSERT INTO workspaces(owner_id,name) VALUES($1,$2) RETURNING id', [u.id, 'My Observatory']);
    const email = b.email.toLowerCase();
    await this.db.q("INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,'owner')", [w.id, u.id]);
    await this.db.q('UPDATE users SET active_workspace=$2 WHERE id=$1', [u.id, w.id]);
    await this.db.q('INSERT INTO workspace_members(workspace_id,user_id,role) SELECT workspace_id,$1,role FROM workspace_invites WHERE email=$2 ON CONFLICT DO NOTHING', [u.id, email]); // pending team invites
    await this.db.q('DELETE FROM workspace_invites WHERE email=$1', [email]);
    return this.issue(u, w.id);
  }
  @Post('login')
  async login(@Body() b: { email: string; password: string; code?: string }) {
    const email = (b.email || '').toLowerCase(); throttle(email);
    let used: string | null = null;
    const [u] = await this.db.q('SELECT * FROM users WHERE email=$1', [email]);
    if (!u || !(await bcrypt.compare(b.password || '', u.password_hash))) { fail(email); throw new UnauthorizedException(); }
    if (u.mfa_enabled) {
      if (!b.code) throw new UnauthorizedException({ message: 'MFA code required', mfa_required: true });
      const kind = await this.second(u, b.code);
      if (!kind) { fail(email); throw new UnauthorizedException({ message: 'Invalid or reused code', mfa_required: true }); }
      used = kind;
    }
    fails.delete(email);
    const wsId = await this.pickWs(u.id, u.active_workspace);
    if (!wsId) throw new UnauthorizedException('No workspace');
    const left = used === 'recovery' ? (await this.db.q('SELECT coalesce(array_length(mfa_recovery,1),0) AS n FROM users WHERE id=$1', [u.id]))[0].n : undefined;
    return { ...(await this.issue(u, wsId)), recovery_codes_left: left };
  }

  @Post('refresh')
  async refresh(@Body() b: { refresh_token: string }) {
    const [t] = await this.db.q('SELECT * FROM refresh_tokens WHERE token_hash=$1', [sha(String(b?.refresh_token || ''))]);
    if (!t) throw new UnauthorizedException('Invalid refresh token');
    if (t.revoked_at) { // an already-rotated token came back: assume theft and kill the whole chain
      await this.db.q('UPDATE refresh_tokens SET revoked_at = coalesce(revoked_at, now()) WHERE family=$1', [t.family]);
      throw new UnauthorizedException('Refresh token reuse detected; please sign in again');
    }
    if (new Date(t.expires_at) < new Date()) throw new UnauthorizedException('Refresh token expired');
    const used = await this.db.q('UPDATE refresh_tokens SET revoked_at=now() WHERE id=$1 AND revoked_at IS NULL RETURNING id', [t.id]); // atomic: concurrent use of one token fails
    if (!used.length) { await this.db.q('UPDATE refresh_tokens SET revoked_at = coalesce(revoked_at, now()) WHERE family=$1', [t.family]); throw new UnauthorizedException(); }
    const [u] = await this.db.q('SELECT id, token_version, active_workspace FROM users WHERE id=$1', [t.user_id]);
    const wsId = u ? await this.pickWs(u.id, u.active_workspace) : undefined;
    if (!u || !wsId) throw new UnauthorizedException();
    return this.issue(u, wsId, t.family);
  }
  @Post('logout')
  async logout(@Body() b: { refresh_token?: string }) {
    const [t] = await this.db.q('SELECT family FROM refresh_tokens WHERE token_hash=$1', [sha(String(b?.refresh_token || ''))]);
    if (t) await this.db.q('UPDATE refresh_tokens SET revoked_at = coalesce(revoked_at, now()) WHERE family=$1', [t.family]);
    return { ok: true };
  }
  @Post('logout-all') @UseGuards(AuthGuard)
  async logoutAll(@Req() r: any) { // invalidates every access token immediately (token_version) and every refresh token
    await this.db.q('UPDATE users SET token_version = token_version + 1 WHERE id=$1', [r.user.sub]);
    await this.db.q('UPDATE refresh_tokens SET revoked_at = coalesce(revoked_at, now()) WHERE user_id=$1', [r.user.sub]);
    return { ok: true };
  }

  @Post('mfa/setup') @UseGuards(AuthGuard)
  async setup(@Req() r: any) {
    const [u] = await this.db.q('SELECT email, mfa_enabled FROM users WHERE id=$1', [r.user.sub]);
    if (u.mfa_enabled) throw new HttpException('MFA is already enabled', 409);
    const secret = newSecret();
    await this.db.q('UPDATE users SET mfa_secret_enc=$2, mfa_last_step=0 WHERE id=$1', [r.user.sub, enc(secret)]);
    return { secret, otpauth: otpauth(u.email, secret) };
  }
  @Post('mfa/enable') @UseGuards(AuthGuard)
  async enable(@Req() r: any, @Body() b: { code: string }) {
    const [u] = await this.db.q('SELECT * FROM users WHERE id=$1', [r.user.sub]);
    if (!u.mfa_secret_enc || u.mfa_enabled) throw new HttpException('Start setup first', 409);
    if (!(await this.checkCode(u, b?.code))) throw new UnauthorizedException('Invalid code');
    await this.db.q('UPDATE users SET mfa_enabled=true WHERE id=$1', [u.id]);
    return { enabled: true, recovery_codes: await this.newRecovery(u.id) }; // shown once; only hashes are stored
  }
  @Post('mfa/disable') @UseGuards(AuthGuard)
  async disable(@Req() r: any, @Body() b: { password: string; code: string }) {
    const [u] = await this.db.q('SELECT * FROM users WHERE id=$1', [r.user.sub]);
    if (!u.mfa_enabled) throw new HttpException('MFA is not enabled', 409);
    if (!(await bcrypt.compare(b?.password || '', u.password_hash)) || !(await this.second(u, b?.code))) throw new UnauthorizedException('Password or code incorrect');
    await this.db.q("UPDATE users SET mfa_enabled=false, mfa_secret_enc=NULL, mfa_recovery='{}' WHERE id=$1", [u.id]);
    return { enabled: false };
  }
  @Post('mfa/recovery') @UseGuards(AuthGuard)
  async regenerate(@Req() r: any, @Body() b: { password: string; code: string }) {
    const [u] = await this.db.q('SELECT * FROM users WHERE id=$1', [r.user.sub]);
    if (!u.mfa_enabled) throw new HttpException('MFA is not enabled', 409);
    if (!(await bcrypt.compare(b?.password || '', u.password_hash)) || !(await this.second(u, b?.code))) throw new UnauthorizedException('Password or code incorrect');
    return { recovery_codes: await this.newRecovery(u.id) }; // invalidates all previous codes
  }
}
