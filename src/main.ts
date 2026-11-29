import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { auditMiddleware } from './audit';
import { Db } from './db';

const LIMIT = Number(process.env.RATE_LIMIT_PER_MIN || 100); // requests per minute per client IP
const hits = new Map<string, number[]>();
setInterval(() => { const cut = Date.now() - 60000; for (const [k, a] of hits) if (!a.length || a[a.length - 1] < cut) hits.delete(k); }, 60000).unref(); // don't let the map grow forever

(async () => {
  const app = await NestFactory.create(AppModule);
  // Behind nginx / a load balancer, req.ip is the proxy unless told to trust X-Forwarded-For. Set TRUST_PROXY=1 (number of proxy hops) there,
  // and leave it unset when the API is exposed directly, otherwise clients could spoof the header to dodge the limiter.
  const tp = process.env.TRUST_PROXY; if (tp) (app.getHttpAdapter().getInstance() as any).set('trust proxy', /^\d+$/.test(tp) ? Number(tp) : tp);
  app.use(helmet());
  app.use((req: any, res: any, next: any) => {
    const now = Date.now(), k = req.ip, a = (hits.get(k) || []).filter(t => now - t < 60000); a.push(now); hits.set(k, a);
    if (a.length > LIMIT) return res.status(429).json({ message: 'Rate limit exceeded' });
    next();
  });
  app.use(auditMiddleware(app.get(Db)));
  app.setGlobalPrefix('api');
  app.enableCors({ origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(',') : false });
  await app.listen(3000); console.log('API on :3000');
})();
