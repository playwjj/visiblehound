import 'reflect-metadata';
import { Controller, Get, Inject, Module, Param, Res } from '@nestjs/common';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import express, { type NextFunction, type Request, type Response } from 'express';
import { sql } from 'kysely';
import { Alerts } from './alerts.ts';
import { Audits, AuditsController } from './audits.ts';
import { Auth, AuthController, AuthGuard, Public } from './auth.ts';
import { createDb, DB, type Db } from './db.ts';
import { env } from './env.ts';
import { ErrorFilter } from './http.ts';
import { Ingest } from './ingest.ts';
import { Insights } from './insights.ts';
import { Sampling, SamplingController } from './sampling.ts';
import { Settings } from './settings.ts';
import { SettingsController, SitesController } from './sites.ts';
import { Worker } from './worker.ts';

@Controller()
class PublicController {
  constructor(@Inject(DB) private readonly db: Db, @Inject(Audits) private readonly audits: Audits) {}

  @Public() @Get('healthz')
  async health() {
    await sql`SELECT 1`.execute(this.db);
    return { ok: true };
  }

  /** Read-only report behind an unguessable link; script-free and kept out of search engines. */
  @Public() @Get('share/:token')
  async share(@Param('token') token: string, @Res() res: Response) {
    const html = await this.audits.html(await this.audits.reports({ share: token }));
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox");
    res.type('html').send(html);
  }
}

export async function createApp(db = createDb(env.databaseUrl)): Promise<NestExpressApplication> {
  @Module({
    controllers: [PublicController, AuthController, SitesController, AuditsController, SamplingController, SettingsController],
    providers: [
      { provide: DB, useValue: db }, Reflector, Settings, Auth, Alerts, Audits, Ingest, Insights, Sampling, Worker,
      { provide: APP_GUARD, useClass: AuthGuard },
    ],
  })
  class AppModule {}

  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false, logger: ['error', 'warn'] });
  app.set('trust proxy', env.trustProxy);
  app.disable('x-powered-by');
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });
  app.use('/api', express.json({ limit: '1mb' }), (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  if (env.webDir) {
    app.use(express.static(env.webDir, { index: false, setHeaders: (res, path) => { if (path.includes('/assets/')) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable'); } }));
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (req.method !== 'GET' || /^\/(api|share|assets)(\/|$)|^\/healthz$/.test(req.path)) return next();
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
      res.sendFile('index.html', { root: env.webDir });
    });
  }
  app.useGlobalFilters(new ErrorFilter());
  app.enableShutdownHooks();
  return app;
}
