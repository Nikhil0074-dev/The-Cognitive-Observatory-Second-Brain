"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
require("reflect-metadata");
const core_1 = require("@nestjs/core");
const app_module_1 = require("../app.module");
const db_1 = require("../db");
const embed_queue_1 = require("../embeddings/embed.queue");
const vector_store_1 = require("../search/vector.store");
/** Use after changing EMBED_PROVIDER / EMBED_MODEL / EMBED_DIM: recreates the vector collection and re-embeds every note. */
(async () => {
    const app = await core_1.NestFactory.createApplicationContext(app_module_1.AppModule), db = app.get(db_1.Db), vs = app.get(vector_store_1.VectorStore), q = app.get(embed_queue_1.EmbedQueue);
    await vs.recreate();
    const rows = await db.q("UPDATE notes SET status='pending' RETURNING id");
    for (const r of rows)
        await q.enqueue(r.id);
    console.log(`re-embedding ${rows.length} notes...`);
    for (;;) {
        const c = await q.counts();
        if (c.waiting + c.active + c.delayed === 0)
            break;
        await new Promise(r => setTimeout(r, 1000));
    }
    console.log('done');
    await app.close();
    process.exit(0);
})();
