import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, NotFoundException, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AuthGuard } from './auth/auth';
import { Db } from './db';
import { GraphService } from './graph/graph';
import { VectorStore } from './search/vector.store';

const ROLES = ['editor', 'viewer'];
/** Team workspaces: owner (everything, members, deletion) / editor (add and change content, sync) / viewer (read, search, ask). */
@Controller('workspaces')
@UseGuards(AuthGuard)
export class WorkspacesController {
  constructor(private db: Db, private jwt: JwtService, private vs: VectorStore, private graph: GraphService) {}
  private async roleIn(user: string, ws: string) { return (await this.db.q('SELECT role FROM workspace_members WHERE workspace_id=$1 AND user_id=$2', [ws, user]))[0]?.role as string | undefined; }
  private async asMember(r: any, ws: string) { const role = await this.roleIn(r.user.sub, ws); if (!role) throw new NotFoundException('Workspace not found'); return role; } // 404, not 403: don't reveal that it exists
  private async asOwner(r: any, ws: string) { if ((await this.asMember(r, ws)) !== 'owner') throw new ForbiddenException('Only the workspace owner can do this'); }

  @Get() list(@Req() r: any) {
    return this.db.q(`SELECT w.id, w.name, m.role, (w.id = $2) AS current, (SELECT count(*)::int FROM workspace_members x WHERE x.workspace_id=w.id) AS members
      FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id WHERE m.user_id=$1 ORDER BY (m.role='owner') DESC, w.created_at`, [r.user.sub, r.user.ws]);
  }
  @Post() async create(@Req() r: any, @Body() b: { name: string }) {
    const name = String(b?.name || '').trim().slice(0, 80); if (!name) throw new BadRequestException('A name is required');
    if ((await this.db.q('SELECT count(*)::int AS n FROM workspaces WHERE owner_id=$1', [r.user.sub]))[0].n >= 20) throw new ConflictException('You can own at most 20 workspaces');
    const [w] = await this.db.q('INSERT INTO workspaces(owner_id,name) VALUES($1,$2) RETURNING id', [r.user.sub, name]);
    await this.db.q("INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,'owner')", [w.id, r.user.sub]);
    return { id: w.id, name };
  }
  /** Makes `id` the active workspace (remembered across sessions) and returns an access token for it. */
  @Post(':id/switch') async switch(@Req() r: any, @Param('id') id: string) {
    const role = await this.asMember(r, id);
    await this.db.q('UPDATE users SET active_workspace=$2 WHERE id=$1', [r.user.sub, id]);
    const [u] = await this.db.q('SELECT token_version FROM users WHERE id=$1', [r.user.sub]), ttl = Number(process.env.ACCESS_TTL_SEC || 900);
    return { token: this.jwt.sign({ sub: r.user.sub, ws: id, tv: u.token_version }, { expiresIn: ttl }), expires_in: ttl, role };
  }
  @Patch(':id') async rename(@Req() r: any, @Param('id') id: string, @Body() b: { name: string }) {
    await this.asOwner(r, id); const name = String(b?.name || '').trim().slice(0, 80); if (!name) throw new BadRequestException('A name is required');
    await this.db.q('UPDATE workspaces SET name=$2 WHERE id=$1', [id, name]); return { id, name };
  }
  @Delete(':id') async remove(@Req() r: any, @Param('id') id: string) {
    await this.asOwner(r, id);
    if ((await this.db.q("SELECT count(*)::int AS n FROM workspace_members WHERE user_id=$1 AND role='owner'", [r.user.sub]))[0].n < 2) throw new ConflictException('This is your only workspace. Delete your account instead.');
    await this.vs.deleteWorkspace(id); await this.graph.removeWorkspace(id); // before the rows, so a failure leaves it retryable
    await this.db.q('DELETE FROM audit_log WHERE workspace_id=$1', [id]); await this.db.q('DELETE FROM workspaces WHERE id=$1', [id]); // cascades to members, notes, chunks, sources, clusters
    return { deleted: true };
  }

  @Get(':id/members') async members(@Req() r: any, @Param('id') id: string) {
    const role = await this.asMember(r, id);
    const members = await this.db.q("SELECT m.user_id, u.email, m.role FROM workspace_members m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=$1 ORDER BY (m.role='owner') DESC, u.email", [id]);
    const invites = role === 'owner' ? await this.db.q('SELECT email, role FROM workspace_invites WHERE workspace_id=$1 ORDER BY email', [id]) : [];
    return { role, members, invites };
  }
  /** Adds an existing user directly; for an unknown email a pending invite is stored and applied when that person registers. */
  @Post(':id/members') async add(@Req() r: any, @Param('id') id: string, @Body() b: { email: string; role: string }) {
    await this.asOwner(r, id);
    const email = String(b?.email || '').trim().toLowerCase(); if (!/^\S+@\S+$/.test(email)) throw new BadRequestException('A valid email is required');
    if (!ROLES.includes(b?.role)) throw new BadRequestException('role must be editor or viewer');
    const [u] = await this.db.q('SELECT id FROM users WHERE email=$1', [email]);
    if (u) {
      if ((await this.roleIn(u.id, id)) === 'owner') throw new ConflictException('That user already owns this workspace');
      await this.db.q('INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,$3) ON CONFLICT (workspace_id,user_id) DO UPDATE SET role=EXCLUDED.role', [id, u.id, b.role]);
      return { added: true };
    }
    await this.db.q('INSERT INTO workspace_invites(workspace_id,email,role) VALUES($1,$2,$3) ON CONFLICT (workspace_id,email) DO UPDATE SET role=EXCLUDED.role', [id, email, b.role]);
    return { invited: true };
  }
  @Patch(':id/members/:uid') async setRole(@Req() r: any, @Param('id') id: string, @Param('uid') uid: string, @Body() b: { role: string }) {
    await this.asOwner(r, id);
    if (!ROLES.includes(b?.role)) throw new BadRequestException('role must be editor or viewer');
    if ((await this.roleIn(uid, id)) === 'owner') throw new ForbiddenException("The owner's role can only change by transferring ownership");
    const n = await this.db.q('UPDATE workspace_members SET role=$3 WHERE workspace_id=$1 AND user_id=$2 RETURNING user_id', [id, uid, b.role]);
    if (!n.length) throw new NotFoundException('Not a member'); return { role: b.role };
  }
  /** The owner removes anyone else; any other member may remove themselves (leave). Access ends immediately. */
  @Delete(':id/members/:uid') async removeMember(@Req() r: any, @Param('id') id: string, @Param('uid') uid: string) {
    const mine = await this.asMember(r, id);
    if (uid !== r.user.sub && mine !== 'owner') throw new ForbiddenException('Only the workspace owner can remove other members');
    if ((await this.roleIn(uid, id)) === 'owner') throw new ConflictException('The owner cannot leave or be removed. Transfer ownership or delete the workspace.');
    const n = await this.db.q('DELETE FROM workspace_members WHERE workspace_id=$1 AND user_id=$2 RETURNING user_id', [id, uid]);
    if (!n.length) throw new NotFoundException('Not a member'); return { removed: true };
  }
  @Delete(':id/invites/:email') async cancelInvite(@Req() r: any, @Param('id') id: string, @Param('email') email: string) {
    await this.asOwner(r, id); await this.db.q('DELETE FROM workspace_invites WHERE workspace_id=$1 AND email=$2', [id, email.toLowerCase()]); return { cancelled: true };
  }
  @Post(':id/transfer') async transfer(@Req() r: any, @Param('id') id: string, @Body() b: { user_id: string }) {
    await this.asOwner(r, id);
    if (!(await this.roleIn(b?.user_id, id))) throw new BadRequestException('The new owner must already be a member');
    await this.db.q("UPDATE workspace_members SET role='owner' WHERE workspace_id=$1 AND user_id=$2", [id, b.user_id]);
    await this.db.q("UPDATE workspace_members SET role='editor' WHERE workspace_id=$1 AND user_id=$2", [id, r.user.sub]);
    await this.db.q('UPDATE workspaces SET owner_id=$2 WHERE id=$1', [id, b.user_id]); return { owner: b.user_id };
  }
}
