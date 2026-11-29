import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { Db } from '../db';
import { EmbedQueue } from '../embeddings/embed.queue';
import { VectorStore } from '../search/vector.store';

/** Use after changing EMBED_PROVIDER / EMBED_MODEL / EMBED_DIM: recreates the vector collection and re-embeds every note. */
(async () => {
  const app = await NestFactory.createApplicationContext(AppModule), db = app.get(Db), vs = app.get(VectorStore), q = app.get(EmbedQueue);
  await vs.recreate();
  const rows = await db.q("UPDATE notes SET status='pending' RETURNING id");
  for (const r of rows) await q.enqueue(r.id);
  console.log(`re-embedding ${rows.length} notes...`);
  for (;;) { const c = await q.counts(); if (c.waiting + c.active + c.delayed === 0) break; await new Promise(r => setTimeout(r, 1000)); }
  console.log('done'); await app.close(); process.exit(0);
})();
