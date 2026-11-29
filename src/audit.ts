import { Body, ConflictException, Controller, Delete, Get, Injectable, Query, Req, UnauthorizedException, UseGuards } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { AuthGuard } from './auth/auth';
import { Db } from './db';
import { Role } from './roles';
import { GraphService } from './graph/graph';
import { VectorStore } from './search/vector.store';

/** Records who did what (method, route, resource id, status, IP). Never stores bodies, queries or note content. */
export const auditMiddleware = (db: Db) => (req: any, res: any, next: any) => {
  res.on('finish', () => {
    const u = req.user, route = req.route?.path ?? req.path;
    if (!u || route === '/api/audit' || route === '/api/account') return;
    db.q('INSERT INTO audit_log(user_id,workspace_id,action,resource,ip,status) VALUES($1,$2,$3,$4,$5,$6)', [u.sub, u.ws, `${req.method} ${route}`, req.params?.id ?? null, req.ip, res.statusCode]).catch(() => {});
  });
  next();
};

@Controller()
@UseGuards(AuthGuard)
export class AuditController {
  constructor(private db: Db, private vs: VectorStore, private graph: GraphService) {}

  @Role('owner') @Get('audit') audit(@Req() r: any, @Query('limit') limit?: string) {
    return this.db.q('SELECT ts, action, resource, status FROM audit_log WHERE workspace_id=$1 ORDER BY id DESC LIMIT $2', [r.user.ws, Math.min(+(limit || 50), 200)]);
  }

  /** Right to erasure: vectors, graph nodes, notes, chunks, sources, clusters, audit rows and the user itself. */
  @Delete('account')
  async remove(@Req() r: any, @Body() b: { password?: string }) {
    const [u] = await this.db.q('SELECT password_hash FROM users WHERE id=$1', [r.user.sub]);
    if (!u || !(await bcrypt.compare(b?.password || '', u.password_hash))) throw new UnauthorizedException('Password incorrect');
    const shared = await this.db.q('SELECT w.name FROM workspaces w WHERE w.owner_id=$1 AND EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id=w.id AND m.user_id<>$1)', [r.user.sub]);
    if (shared.length) throw new ConflictException(`You own shared workspaces (${shared.map((x: any) => x.name).join(', ')}). Transfer ownership or remove the other members first.`);
    const wss = await this.db.q('SELECT id FROM workspaces WHERE owner_id=$1', [r.user.sub]);
    for (const w of wss) { await this.vs.deleteWorkspace(w.id); await this.graph.removeWorkspace(w.id); } // throws before any DB deletion if Qdrant is down, so the user can retry
    for (const w of wss) await this.db.q('DELETE FROM audit_log WHERE workspace_id=$1', [w.id]);
    await this.db.q('DELETE FROM users WHERE id=$1', [r.user.sub]); // cascades to workspaces, sources, notes, chunks, clusters
    return { deleted: true };
  }
}
