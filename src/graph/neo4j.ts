import { Injectable, OnModuleDestroy, ServiceUnavailableException } from '@nestjs/common';
import neo4j, { Driver } from 'neo4j-driver';

@Injectable()
export class Neo4j implements OnModuleDestroy {
  driver: Driver = neo4j.driver(process.env.NEO4J_URL || 'bolt://localhost:7687', neo4j.auth.basic(process.env.NEO4J_USER || 'neo4j', process.env.NEO4J_PASSWORD || 'secondbrain'));
  async run(cypher: string, params: Record<string, any> = {}) {
    const s = this.driver.session();
    try {
      const r = await s.run(cypher, params);
      return r.records.map(rec => Object.fromEntries(rec.keys.map(k => { const v = rec.get(k as string); return [k, neo4j.isInt(v) ? v.toNumber() : v]; })));
    } catch (e: any) {
      if (['ServiceUnavailable', 'SessionExpired'].includes(e?.code) || /Failed to connect|ECONNREFUSED/.test(String(e?.message))) throw new ServiceUnavailableException('The graph database is unavailable right now'); // 503, not a bare 500
      throw e;
    } finally { await s.close(); }
  }
  onModuleDestroy() { return this.driver.close(); }
}
