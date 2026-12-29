import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Inject, NotFoundException, Param, Post, Put, Query, Req } from '@nestjs/common';
import { fetchRobots, llmsDraft, normalizeTarget, robotsSnippet } from '@visiblehound/core';
import type { Request } from 'express';
import { z } from 'zod';
import { Alerts, type Site } from './alerts.ts';
import { Audits, PERIOD } from './audits.ts';
import { DB, type Db } from './db.ts';
import { env, policy } from './env.ts';
import { parse, toId } from './http.ts';
import { Ingest, PATTERN } from './ingest.ts';
import { Insights } from './insights.ts';
import { seal } from './secrets.ts';
import { Settings } from './settings.ts';

const Target = z.string().trim().min(3).max(500).transform((v, ctx) => {
  try {
    return normalizeTarget(v);
  } catch {
    ctx.addIssue({ code: 'custom', message: 'not a valid http(s) address' });
    return z.NEVER;
  }
});
const blank = (v: unknown) => (typeof v === 'string' && !v.trim() ? null : v);

const SiteInput = z.object({
  name: z.string().trim().min(1).max(120),
  url: Target,
  competitors: z.array(Target).max(3).default([]),
  maxPages: z.number().int().min(1).max(500).default(50),
  ownSite: z.boolean().default(false),
  schedule: z.enum(['off', 'daily', 'weekly']).default('weekly'),
  alertDrop: z.number().int().min(1).max(100).default(5),
  alertEmail: z.preprocess(blank, z.email().max(254).nullable()).default(null),
  /** Secrets: undefined keeps the stored value, empty clears it. */
  webhook: z.union([z.literal(''), z.url({ protocol: /^https?$/ }).max(1000)]).optional(),
  logPattern: z.preprocess(blank, z.string().max(200).regex(PATTERN).nullable()).default(null),
  cfZoneId: z.preprocess(blank, z.string().regex(/^[0-9a-f]{32}$/i).nullable()).default(null),
  cfToken: z.string().max(200).optional(),
});

const nextAudit = (schedule: Site['schedule']) => (schedule === 'off' ? null : new Date(Date.now() + PERIOD[schedule]));

const view = (s: Site) => ({
  id: s.id, name: s.name, url: s.url, competitors: JSON.parse(s.competitors) as string[], maxPages: s.max_pages, ownSite: !!s.own_site, schedule: s.schedule, nextAuditAt: s.next_audit_at,
  alertDrop: s.alert_drop, alertEmail: s.alert_email, hasWebhook: !!s.webhook_sealed, logPattern: s.log_pattern, logError: s.log_error, cfZoneId: s.cf_zone_id, hasCfToken: !!s.cf_token_sealed, cfError: s.cf_error,
});

@Controller('api/sites')
export class SitesController {
  constructor(@Inject(DB) private readonly db: Db, @Inject(Ingest) private readonly ingest: Ingest, @Inject(Insights) private readonly insights: Insights,
    @Inject(Alerts) private readonly alerts: Alerts, @Inject(Settings) private readonly settings: Settings, @Inject(Audits) private readonly audits: Audits) {}

  private async site(id: string): Promise<Site> {
    const s = await this.db.selectFrom('sites').selectAll().where('id', '=', toId(id)).executeTakeFirst();
    if (!s) throw new NotFoundException('Site not found');
    return s;
  }

  @Get()
  async list() {
    const sites = await this.db.selectFrom('sites').selectAll().orderBy('name').execute();
    return Promise.all(sites.map(async (s) => {
      const recent = await this.db.selectFrom('audits').select(['id', 'status', 'total', 'flags', 'finished_at']).where('site_id', '=', s.id).orderBy('id', 'desc').limit(3).execute();
      const done = recent.filter((a) => a.status === 'done');
      return { ...view(s), status: recent[0]?.status ?? null, last: done[0] ? { ...done[0], flags: JSON.parse(done[0].flags ?? '[]') } : null, previousTotal: done[1]?.total ?? null };
    }));
  }

  @Get(':id')
  async get(@Param('id') id: string) {
    return view(await this.site(id));
  }

  @Post()
  async create(@Body() body: unknown) {
    const b = parse(SiteInput, body);
    this.checkLogs(b);
    const id = Number((await this.db.insertInto('sites').values({ ...this.columns(b), next_audit_at: nextAudit(b.schedule) }).executeTakeFirstOrThrow()).insertId);
    await this.secrets(id, b);
    await this.audits.enqueue(id, 'manual');
    return { id };
  }

  @Put(':id')
  async update(@Param('id') id: string, @Body() body: unknown) {
    const old = await this.site(id);
    const b = parse(SiteInput, body);
    this.checkLogs(b);
    const next = b.schedule === old.schedule ? old.next_audit_at : nextAudit(b.schedule);
    await this.db.updateTable('sites').set({ ...this.columns(b), next_audit_at: next }).where('id', '=', old.id).execute();
    await this.secrets(old.id, b);
    return view(await this.site(id));
  }

  private checkLogs(b: z.infer<typeof SiteInput>): void {
    if (b.logPattern && !env.logDir) throw new BadRequestException('Mount a log directory and set LOG_DIR first');
  }

  private columns(b: z.infer<typeof SiteInput>) {
    return {
      name: b.name, url: b.url, competitors: JSON.stringify(b.competitors), max_pages: b.maxPages, own_site: b.ownSite ? 1 : 0, schedule: b.schedule, alert_drop: b.alertDrop, alert_email: b.alertEmail,
      log_pattern: b.logPattern, logs_next_at: b.logPattern ? new Date() : null, log_error: null, cf_zone_id: b.cfZoneId, cf_error: null,
    };
  }

  private async secrets(id: number, b: z.infer<typeof SiteInput>): Promise<void> {
    if (b.webhook !== undefined) await this.db.updateTable('sites').set({ webhook_sealed: b.webhook ? seal(b.webhook, `webhook:${id}`) : null }).where('id', '=', id).execute();
    if (b.cfToken !== undefined) await this.db.updateTable('sites').set({ cf_token_sealed: b.cfToken ? seal(b.cfToken, `cloudflare:${id}`) : null }).where('id', '=', id).execute();
    await this.db.updateTable('sites').set((eb) => ({ cf_next_at: eb.case().when(eb.and([eb('cf_zone_id', 'is not', null), eb('cf_token_sealed', 'is not', null)])).then(new Date()).else(null).end() })).where('id', '=', id).execute();
  }

  @Delete(':id') @HttpCode(204)
  async remove(@Param('id') id: string) {
    const s = await this.site(id);
    await this.db.deleteFrom('sites').where('id', '=', s.id).execute();
  }

  @Post(':id/alert-test')
  async testAlert(@Param('id') id: string) {
    const s = await this.site(id);
    if (!s.webhook_sealed && !s.alert_email) throw new BadRequestException('Save a webhook or an email address first');
    const { lang } = await this.settings.preferences();
    return { errors: await this.alerts.send(s, [lang === 'zh' ? '这是一条测试消息' : 'This is a test message'], `/sites/${s.id}`) };
  }

  @Get(':id/insights')
  async stats(@Param('id') id: string, @Query() query: unknown) {
    const q = parse(z.object({ days: z.coerce.number().int().min(1).max(400).default(30), channel: z.enum(['log', 'cloudflare']).optional() }), query);
    return this.insights.read((await this.site(id)).id, q.days, q.channel);
  }

  @Get(':id/log-sources')
  async sources(@Param('id') id: string) {
    const rows = await this.db.selectFrom('log_sources').select(['id', 'kind', 'name', 'line_count', 'skipped', 'first_at', 'last_at', 'created_at']).where('site_id', '=', toId(id)).orderBy('id', 'desc').limit(200).execute();
    // Two files covering the same hours usually hold the same requests twice.
    const files = rows.filter((r) => r.kind !== 'cloudflare' && r.first_at && r.last_at);
    return rows.map((r) => ({
      ...r, line_count: Number(r.line_count), skipped: Number(r.skipped),
      overlaps: r.kind === 'cloudflare' ? [] : files.filter((o) => o.id !== r.id && r.first_at && r.last_at && o.first_at! < r.last_at && r.first_at < o.last_at!).map((o) => o.name),
    }));
  }

  /** Raw request body, so large files stream through without touching the disk. */
  @Post(':id/log-sources')
  async upload(@Param('id') id: string, @Query('name') name: unknown, @Req() req: Request) {
    if (!req.is('application/octet-stream')) throw new BadRequestException('Send the file as application/octet-stream');
    return this.ingest.upload(await this.site(id), typeof name === 'string' && name ? name : 'access.log', req);
  }

  /** Also removes everything counted from that source. */
  @Delete(':id/log-sources/:source') @HttpCode(204)
  async removeSource(@Param('id') id: string, @Param('source') source: string) {
    await this.db.deleteFrom('log_sources').where('site_id', '=', toId(id)).where('id', '=', toId(source)).execute();
  }

  @Post(':id/log-sync') @HttpCode(202)
  async sync(@Param('id') id: string) {
    const s = await this.site(id);
    if (!s.log_pattern && !s.cf_next_at) throw new BadRequestException('Configure a log file pattern or Cloudflare first');
    await this.db.updateTable('sites').set({ ...(s.log_pattern && { logs_next_at: new Date() }), ...(s.cf_next_at && { cf_next_at: new Date() }) }).where('id', '=', s.id).execute();
    return {};
  }

  @Get(':id/fix')
  async fix(@Param('id') id: string, @Query() query: unknown) {
    const choice = z.enum(['allow', 'block']).default('allow');
    const q = parse(z.object({ file: z.enum(['robots', 'llms']), search: choice, training: choice, user: choice }), query);
    const s = await this.site(id);
    const { lang } = await this.settings.preferences();
    try {
      return { text: q.file === 'robots' ? robotsSnippet(q, lang, await fetchRobots(s.url, policy)) : await llmsDraft(s.url, lang, policy) };
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }
  }
}

const Preferences = z.object({
  lang: z.enum(['zh', 'en']), brandName: z.string().trim().max(80), brandLogo: z.union([z.literal(''), z.string().max(400_000).regex(/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/)]),
  retentionDays: z.number().int().min(30).max(3650), autoUpdateLists: z.boolean(),
});

@Controller('api/settings')
export class SettingsController {
  constructor(@Inject(Settings) private readonly settings: Settings) {}
  @Get()
  async get() {
    return { preferences: await this.settings.preferences(), lists: await this.settings.lists(), smtp: !!(env.smtpUrl && env.mailFrom), logDir: !!env.logDir };
  }
  @Put() @HttpCode(204)
  async put(@Body() body: unknown) {
    await this.settings.set('preferences', parse(Preferences, body));
  }
  @Post('refresh-lists')
  async refresh() {
    return { errors: await this.settings.refreshLists() };
  }
}
