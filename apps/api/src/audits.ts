import {
  BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, Inject, Injectable, NotFoundException, Param, Post, Res,
} from '@nestjs/common';
import { audit, renderHtml, renderMarkdown, TimeLimitError, type AuditReport } from '@visiblehound/core';
import type { Response } from 'express';
import { z } from 'zod';
import { Alerts, compareReports, type Site } from './alerts.ts';
import { DB, type Db } from './db.ts';
import { policy } from './env.ts';
import { parse, toId } from './http.ts';
import { newToken } from './secrets.ts';
import { Settings } from './settings.ts';

/** The site's own result waits for its competitors, so a slow one must not hold it up for long. */
const COMPETITOR_MS = 5 * 60_000;
export const PERIOD = { daily: 86_400_000, weekly: 7 * 86_400_000 };

@Injectable()
export class Audits {
  constructor(@Inject(DB) private readonly db: Db, @Inject(Settings) private readonly settings: Settings, @Inject(Alerts) private readonly alerts: Alerts) {}

  /** One audit per site at a time. */
  async enqueue(siteId: number, origin: 'manual' | 'schedule'): Promise<number | null> {
    return this.db.transaction().execute(async (trx) => {
      const site = await trx.selectFrom('sites').select('id').where('id', '=', siteId).forUpdate().executeTakeFirst();
      if (!site) throw new NotFoundException('Site not found');
      const busy = await trx.selectFrom('audits').select('id').where('site_id', '=', siteId).where('status', 'in', ['queued', 'running']).executeTakeFirst();
      if (busy) return null;
      const id = Number((await trx.insertInto('audits').values({ site_id: siteId, status: 'queued', origin }).executeTakeFirstOrThrow()).insertId);
      await trx.insertInto('jobs').values({ kind: 'audit', site_id: siteId, audit_id: id, run_at: new Date() }).execute();
      return id;
    });
  }

  async run(site: Site, auditId: number): Promise<void> {
    await this.db.updateTable('audits').set({ status: 'running' }).where('id', '=', auditId).execute();
    const crawlers = await this.settings.crawlers();
    const targets = [site.url, ...(JSON.parse(site.competitors) as string[])];
    const results = await Promise.allSettled(targets.map((t, i) => audit(t, { maxPages: site.max_pages, crawlers, policy, ignoreRobots: i === 0 && !!site.own_site, ...(i > 0 && { maxDurationMs: COMPETITOR_MS }) })));
    const [own] = results;
    if (own!.status === 'rejected') throw own!.reason;
    const mine = own!.value;
    // A competitor that cannot be reached is noted; it must not cost the site its own result.
    results.forEach((r, i) => {
      if (!i || r.status !== 'rejected') return;
      const e = r.reason as Error;
      const why = e instanceof TimeLimitError ? e.text : { zh: e.message, en: e.message };
      mine.notes.push({ zh: `竞品 ${targets[i]} 审计失败：${why.zh}`, en: `Competitor ${targets[i]} could not be audited: ${why.en}` });
    });
    const reports = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    const previous = await this.db.selectFrom('audits').select('report').where('site_id', '=', site.id).where('status', '=', 'done').orderBy('id', 'desc').limit(1).executeTakeFirst();
    const score = (n: number | null) => (n === null ? null : String(n));
    await this.db.updateTable('audits').set({
      status: 'done', error: null, finished_at: new Date(), total: mine.total, score_a: score(mine.groups.A.score), score_b: score(mine.groups.B.score), score_c: score(mine.groups.C.score),
      flags: JSON.stringify(mine.vetoes.map((v) => ({ id: v.id, confidence: v.confidence }))), tool_version: mine.tool.version, report: JSON.stringify(reports),
    }).where('id', '=', auditId).execute();
    if (previous?.report) {
      const { lang } = await this.settings.preferences();
      const changes = compareReports((JSON.parse(previous.report) as AuditReport[])[0]!, mine, site.alert_drop, lang);
      if (changes.length) await this.alerts.send(site, changes, `/sites/${site.id}`);
    }
  }

  async fail(auditId: number, message: string): Promise<void> {
    await this.db.updateTable('audits').set({ status: 'failed', error: message.slice(0, 2000), finished_at: new Date() }).where('id', '=', auditId).execute();
  }

  async reports(where: { id: number } | { share: string }): Promise<AuditReport[]> {
    const q = this.db.selectFrom('audits').select('report').where('status', '=', 'done');
    const row = await ('id' in where ? q.where('id', '=', where.id) : q.where('share_token', '=', where.share)).executeTakeFirst();
    if (!row?.report) throw new NotFoundException('Report not found');
    return JSON.parse(row.report) as AuditReport[];
  }

  async html(reports: AuditReport[]): Promise<string> {
    return renderHtml(reports, (await this.settings.preferences()).lang, await this.settings.brand());
  }
}

@Controller('api')
export class AuditsController {
  constructor(@Inject(DB) private readonly db: Db, @Inject(Audits) private readonly audits: Audits, @Inject(Settings) private readonly settings: Settings) {}

  @Get('sites/:id/audits')
  async list(@Param('id') id: string) {
    const rows = await this.db.selectFrom('audits').select(['id', 'status', 'origin', 'total', 'score_a', 'score_b', 'score_c', 'flags', 'tool_version', 'error', 'share_token', 'created_at', 'finished_at'])
      .where('site_id', '=', toId(id)).orderBy('id', 'desc').limit(200).execute();
    return rows.map(({ score_a, score_b, score_c, flags, ...r }) => ({ ...r, a: num(score_a), b: num(score_b), c: num(score_c), flags: flags ? JSON.parse(flags) : [] }));
  }

  @Post('sites/:id/audits')
  async start(@Param('id') id: string) {
    const audit = await this.audits.enqueue(toId(id), 'manual');
    if (!audit) throw new ConflictException('An audit is already running for this site');
    return { id: audit };
  }

  @Get('audits/:id')
  get(@Param('id') id: string) {
    return this.audits.reports({ id: toId(id) });
  }

  @Delete('audits/:id') @HttpCode(204)
  async remove(@Param('id') id: string) {
    const r = await this.db.deleteFrom('audits').where('id', '=', toId(id)).where('status', 'in', ['done', 'failed']).executeTakeFirst();
    if (!r.numDeletedRows) throw new ConflictException('Not found, or still running');
  }

  @Post('audits/:id/share')
  async share(@Param('id') id: string, @Body() body: unknown) {
    const { enabled } = parse(z.object({ enabled: z.boolean() }), body);
    const row = await this.db.selectFrom('audits').select(['id', 'share_token']).where('id', '=', toId(id)).where('status', '=', 'done').executeTakeFirst();
    if (!row) throw new NotFoundException('Report not found');
    const token = enabled ? row.share_token ?? newToken() : null;
    await this.db.updateTable('audits').set({ share_token: token }).where('id', '=', row.id).execute();
    return { token };
  }

  @Get('audits/:id/report.:format')
  async download(@Param('id') id: string, @Param('format') format: string, @Res() res: Response) {
    const n = toId(id);
    if (!['html', 'md', 'json'].includes(format)) throw new BadRequestException('Unknown format');
    const reports = await this.audits.reports({ id: n });
    const { lang } = await this.settings.preferences();
    const body = format === 'html' ? await this.audits.html(reports) : format === 'md' ? renderMarkdown(reports, lang) : JSON.stringify(reports, null, 2);
    const host = new URL(reports[0]!.finalUrl).hostname.replace(/[^\w.-]/g, '_');
    res.setHeader('Content-Type', { html: 'text/html; charset=utf-8', md: 'text/markdown; charset=utf-8', json: 'application/json' }[format]!);
    res.setHeader('Content-Disposition', `${format === 'html' ? 'inline' : 'attachment'}; filename="visiblehound-${host}-${n}.${format}"`);
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox");
    res.send(body);
  }
}

const num = (v: string | null) => (v === null ? null : Number(v));
