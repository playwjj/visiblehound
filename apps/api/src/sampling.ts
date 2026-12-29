import { setTimeout as sleep } from 'node:timers/promises';
import { BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, Inject, Injectable, NotFoundException, Param, Post, Put, Query } from '@nestjs/common';
import {
  apiError, bareHost, EFFORTS, Fetcher, mentions, onDomain, parsePerplexity, PERPLEXITY_URL, perplexityBody, rate, RESERVE_USD, type Effort, type Source,
} from '@visiblehound/core';
import { sql } from 'kysely';
import { z } from 'zod';
import { Alerts, type Site } from './alerts.ts';
import { DB, type Db } from './db.ts';
import { policy } from './env.ts';
import { parse, toId } from './http.ts';
import { seal, unseal } from './secrets.ts';
import { Settings } from './settings.ts';

const ENGINE = 'perplexity';
const OWNER = `engine:${ENGINE}`;
const MAX_PROMPTS = 100;
const PARALLEL = 3;
/** Agent runs search several times before they answer. */
const TIMEOUT_MS = 180_000;
const RATE_LIMIT_WAITS = 4;
const GIVE_UP_AFTER = 5;
/** Below this many answers a rate is shown as low confidence. */
export const FEW = 30;

interface StoredEngine { keySealed: string | null; effort: Effort; monthlyBudget: number }
const DEFAULT_ENGINE: StoredEngine = { keySealed: null, effort: 'low', monthlyBudget: 5 };
const month = (d = new Date()) => d.toISOString().slice(0, 7);
const usd = (n: number) => n.toFixed(6);
const terms = (site: Site): string[] => [...(site.brand_terms ? (JSON.parse(site.brand_terms) as string[]) : [site.name]), bareHost(site.url)].filter(Boolean);
const judge = (site: Site, answer: string, sources: Source[]) => ({
  mentioned: mentions(answer, terms(site)) ? 1 : 0, cited: sources.some((s) => s.cited && onDomain(s.url, bareHost(site.url))) ? 1 : 0,
});

@Injectable()
export class Sampling {
  /** Replaced in tests. */
  endpoint = PERPLEXITY_URL;
  constructor(@Inject(DB) private readonly db: Db, @Inject(Settings) private readonly settings: Settings, @Inject(Alerts) private readonly alerts: Alerts) {}

  async engine(): Promise<StoredEngine> {
    return { ...DEFAULT_ENGINE, ...(await this.settings.get<Partial<StoredEngine>>('engine_perplexity')) };
  }
  async saveEngine(v: { key?: string; effort: Effort; monthlyBudget: number }): Promise<void> {
    const old = await this.engine();
    await this.settings.set('engine_perplexity', { effort: v.effort, monthlyBudget: v.monthlyBudget, keySealed: v.key === undefined ? old.keySealed : v.key ? seal(v.key, OWNER) : null });
  }
  async spent(): Promise<{ usd: number; calls: number }> {
    const row = await this.db.selectFrom('engine_spend').selectAll().where('engine', '=', ENGINE).where('month', '=', month()).executeTakeFirst();
    return { usd: Number(row?.usd ?? 0), calls: Number(row?.calls ?? 0) };
  }

  /** Books the amount before the call, in one statement, so parallel calls and crashes cannot pass the limit unnoticed. */
  private async reserve(m: string, amount: number, budget: number): Promise<boolean> {
    await this.db.insertInto('engine_spend').ignore().values({ engine: ENGINE, month: m, usd: 0, calls: 0 }).execute();
    const r = await this.db.updateTable('engine_spend').set({ usd: sql`usd + ${usd(amount)}`, calls: sql`calls + 1` })
      .where('engine', '=', ENGINE).where('month', '=', m).where(sql<boolean>`usd + ${usd(amount)} <= ${usd(budget)}`).executeTakeFirst();
    return r.numUpdatedRows > 0n;
  }
  private async settle(m: string, reserved: number, actual: number): Promise<void> {
    await this.db.updateTable('engine_spend').set({ usd: sql`GREATEST(0, usd + ${usd(actual - reserved)})` }).where('engine', '=', ENGINE).where('month', '=', m).execute();
  }

  /** What one answer has cost lately; before there is experience, the amount set aside per call. */
  async perCall(effort: Effort): Promise<{ usd: number; measured: boolean }> {
    const rows = await this.db.selectFrom('samples').select('cost').where('effort', 'like', `${effort}%`).where('cost', 'is not', null).orderBy('id', 'desc').limit(50).execute();
    if (rows.length < 5) return { usd: RESERVE_USD[effort], measured: false };
    return { usd: rows.reduce((n, r) => n + Number(r.cost), 0) / rows.length, measured: true };
  }

  /** One run per site at a time. A scheduled run that cannot start is skipped; a manual one says why. */
  async enqueue(siteId: number, origin: 'manual' | 'schedule'): Promise<number | null> {
    const engine = await this.engine();
    const refuse = (message: string): null => { if (origin === 'manual') throw new BadRequestException(message); return null; };
    if (!engine.keySealed) return refuse('Enter a Perplexity API key in Settings first');
    return this.db.transaction().execute(async (trx) => {
      const site = await trx.selectFrom('sites').select(['id', 'sample_repeats']).where('id', '=', siteId).forUpdate().executeTakeFirst();
      if (!site) throw new NotFoundException('Site not found');
      if (await trx.selectFrom('sample_runs').select('id').where('site_id', '=', siteId).where('status', 'in', ['queued', 'running', 'stopping']).executeTakeFirst()) {
        if (origin === 'manual') throw new ConflictException('Sampling is already running for this site');
        return null;
      }
      const plan = (await trx.selectFrom('prompts').select('id').where('site_id', '=', siteId).where('enabled', '=', 1).orderBy('id').execute()).map((p) => p.id);
      if (!plan.length) return refuse('Add at least one question first');
      const id = Number((await trx.insertInto('sample_runs').values({ site_id: siteId, status: 'queued', origin, engine: ENGINE, effort: engine.effort, plan: JSON.stringify(plan), repeats: site.sample_repeats }).executeTakeFirstOrThrow()).insertId);
      await trx.insertInto('jobs').values({ kind: 'sample', site_id: siteId, run_id: id, run_at: new Date() }).execute();
      return id;
    });
  }

  /** Answers already paid for are kept: after an interruption the run continues with what is missing. */
  async run(site: Site, runId: number): Promise<void> {
    const run = await this.db.selectFrom('sample_runs').selectAll().where('id', '=', runId).executeTakeFirst();
    if (!run) return;
    if (run.status === 'stopping') return this.finish(site, runId, 'user');
    await this.db.updateTable('sample_runs').set({ status: 'running' }).where('id', '=', runId).where('status', '=', 'queued').execute();
    const engine = await this.engine();
    const key = unseal(engine.keySealed, OWNER);
    if (!key) throw new Error(engine.keySealed ? 'No usable key: it was stored with another SECRET_KEY; enter it again' : 'No usable key: enter a Perplexity API key in Settings');
    const effort = run.effort as Effort;
    const plan = JSON.parse(run.plan) as number[];
    const prompts = plan.length ? await this.db.selectFrom('prompts').select(['id', 'text']).where('id', 'in', plan).execute() : [];
    const have = new Map((await this.db.selectFrom('samples').select(['prompt_id', sql<string>`COUNT(*)`.as('n')]).where('run_id', '=', runId).groupBy('prompt_id').execute()).map((r) => [r.prompt_id, Number(r.n)]));
    // Whole rounds, so a run cut short still covers every question about equally.
    const queue = Array.from({ length: run.repeats }, (_, round) => prompts.filter((p) => (have.get(p.id) ?? 0) <= round)).flat();
    let halt: 'budget' | 'user' | 'error' | null = null;
    let failures = 0;
    const fetcher = new Fetcher({ ...policy, timeoutMs: TIMEOUT_MS });
    const worker = async () => {
      for (let p = queue.shift(); p && !halt; p = queue.shift()) {
        const state = await this.db.selectFrom('sample_runs').select('status').where('id', '=', runId).executeTakeFirst();
        if (state?.status !== 'running') { halt ??= 'user'; return; }
        const m = month();
        const reserved = RESERVE_USD[effort];
        if (!(await this.reserve(m, reserved, (await this.engine()).monthlyBudget))) { halt ??= 'budget'; return; }
        let r = await fetcher.post(this.endpoint, perplexityBody(p.text, effort), { authorization: `Bearer ${key}`, accept: 'application/json' });
        for (let i = 0; r.status === 429 && i < RATE_LIMIT_WAITS && !halt; i++) {
          await sleep(Math.min(60, Math.max(1, Number(r.headers['retry-after']) || 2 ** i)) * 1000);
          r = await fetcher.post(this.endpoint, perplexityBody(p.text, effort), { authorization: `Bearer ${key}`, accept: 'application/json' });
        }
        if (r.status !== 200) {
          // Refused requests are not billed. After a timeout or a server error that is unknown, so the booking stays.
          if (r.status >= 400 && r.status < 500) await this.settle(m, reserved, 0);
          throw new Error(apiError(r));
        }
        let json: unknown = null;
        try { json = JSON.parse(r.text); } catch { /* reported as unreadable */ }
        const a = parsePerplexity(json);
        if (a.costUsd !== null) await this.settle(m, reserved, a.costUsd);
        await this.db.insertInto('samples').values({
          run_id: runId, site_id: site.id, prompt_id: p.id, ok: a.ok ? 1 : 0, answer: a.text, sources: JSON.stringify(a.sources), searched: a.searched ? 1 : 0,
          ...(a.ok ? judge(site, a.text, a.sources) : { mentioned: 0, cited: 0 }), model: a.model, effort: a.effort || effort, cost: a.costUsd === null ? null : usd(a.costUsd), error: a.error ?? null,
        }).execute();
        failures = a.ok ? 0 : failures + 1;
        if (failures >= GIVE_UP_AFTER) throw new Error(`Answers keep failing: ${a.error}`);
      }
    };
    try {
      const results = await Promise.allSettled(Array.from({ length: PARALLEL }, () => worker().catch((e) => { halt ??= 'error'; throw e; })));
      const failed = results.find((x) => x.status === 'rejected');
      if (failed) throw failed.reason;
    } finally {
      fetcher.close();
    }
    await this.finish(site, runId, halt as 'budget' | 'user' | null);
  }

  private async finish(site: Site, runId: number, stopped: 'budget' | 'user' | null): Promise<void> {
    const first = stopped === 'budget' && !(await this.db.selectFrom('sample_runs').select('id').where('site_id', '=', site.id).where('stopped', '=', 'budget').where('finished_at', '>=', new Date(`${month()}-01T00:00:00Z`)).executeTakeFirst());
    await this.db.updateTable('sample_runs').set({ status: 'done', stopped, error: null, finished_at: new Date() }).where('id', '=', runId).execute();
    if (!first) return;
    const { lang } = await this.settings.preferences();
    const { monthlyBudget } = await this.engine();
    await this.alerts.send(site, [lang === 'zh' ? `Perplexity 采样已停止：达到每月预算 $${monthlyBudget}` : `Perplexity sampling stopped: the monthly budget of $${monthlyBudget} is reached`], `/sites/${site.id}?tab=answers`,
      { zh: `${site.name} 的采样已停止`, en: `Sampling stopped for ${site.name}` });
  }
  async note(runId: number, message: string, final: boolean): Promise<void> {
    await this.db.updateTable('sample_runs').set({ error: message.slice(0, 2000), ...(final && { status: 'failed' as const, finished_at: new Date() }) }).where('id', '=', runId).execute();
  }

  async stop(siteId: number): Promise<void> {
    const run = await this.db.selectFrom('sample_runs').select('id').where('site_id', '=', siteId).where('status', 'in', ['queued', 'running']).executeTakeFirst();
    if (!run) return;
    await this.db.updateTable('sample_runs').set({ status: 'stopping' }).where('id', '=', run.id).execute();
    await this.db.updateTable('jobs').set({ run_at: new Date() }).where('run_id', '=', run.id).execute();
  }

  /** Stored answers are judged again, so old and new figures use the same names. */
  async rejudge(site: Site): Promise<void> {
    for (let last = 0; ;) {
      const rows = await this.db.selectFrom('samples').select(['id', 'answer', 'sources']).where('site_id', '=', site.id).where('ok', '=', 1).where('id', '>', last).orderBy('id').limit(200).execute();
      for (const r of rows) await this.db.updateTable('samples').set(judge(site, r.answer, JSON.parse(r.sources))).where('id', '=', r.id).execute();
      if (rows.length < 200) return;
      last = rows.at(-1)!.id;
    }
  }

  async read(site: Site, days: number) {
    const since = new Date(Date.now() - days * 86_400_000);
    const inWindow = () => this.db.selectFrom('samples').where('site_id', '=', site.id).where('created_at', '>=', since);
    const count = (c: string) => sql<string>`COALESCE(SUM(${sql.ref(c)}), 0)`;
    const engine = await this.engine();
    const [prompts, stats, byRun, runs, recent, versions, spent, perCall] = await Promise.all([
      this.db.selectFrom('prompts').selectAll().where('site_id', '=', site.id).orderBy('id').execute(),
      inWindow().select(['prompt_id', count('ok').as('n'), count('mentioned').as('mentioned'), count('cited').as('cited'), sql<string>`COUNT(*)`.as('all')]).groupBy('prompt_id').execute(),
      inWindow().select(['run_id', 'prompt_id', count('ok').as('n'), count('mentioned').as('mentioned'), count('cited').as('cited')]).groupBy(['run_id', 'prompt_id']).execute(),
      this.db.selectFrom('sample_runs').selectAll().where('site_id', '=', site.id).where('created_at', '>=', since).orderBy('id', 'desc').limit(400).execute(),
      inWindow().select(['sources', 'prompt_id', 'searched']).where('ok', '=', 1).orderBy('id', 'desc').limit(3000).execute(),
      inWindow().select(['model', 'effort', sql<string>`COUNT(*)`.as('n')]).where('ok', '=', 1).groupBy(['model', 'effort']).orderBy('n', 'desc').limit(10).execute(),
      this.spent(), this.perCall(engine.effort),
    ]);
    const names = terms(site);
    const own = bareHost(site.url);
    // A question that names the brand gets the brand back; counting it would flatter the result.
    const branded = new Set(prompts.filter((p) => p.grp === 'brand' || mentions(p.text, names)).map((p) => p.id));
    const total = (rows: { prompt_id: number; n: string; mentioned: string; cited: string }[]) => {
      const open = rows.filter((r) => !branded.has(r.prompt_id));
      const s = (k: 'n' | 'mentioned' | 'cited') => open.reduce((n, r) => n + Number(r[k]), 0);
      return { mentioned: rate(s('mentioned'), s('n')), cited: rate(s('cited'), s('n')) };
    };
    const domains = new Map<string, { cited: number; found: number }>();
    let foundOnly = 0;
    let unsearched = 0;
    let open = 0;
    for (const r of recent) {
      if (branded.has(r.prompt_id)) continue;
      open++;
      if (!r.searched) unsearched++;
      const seen = new Map<string, boolean>();
      for (const s of JSON.parse(r.sources) as Source[]) { const h = onDomain(s.url, own) ? own : bareHost(s.url); if (h) seen.set(h, seen.get(h) || s.cited); }
      if (seen.get(own) === false) foundOnly++;
      for (const [h, cited] of seen) { const d = domains.get(h) ?? { cited: 0, found: 0 }; d.found++; if (cited) d.cited++; domains.set(h, d); }
    }
    const rivals = (JSON.parse(site.competitors) as string[]).map(bareHost);
    const by = new Map(stats.map((s) => [s.prompt_id, s]));
    return {
      days, few: FEW, terms: names, brandTerms: site.brand_terms ? (JSON.parse(site.brand_terms) as string[]) : [site.name], schedule: site.sample_schedule, repeats: site.sample_repeats, nextAt: site.sample_next_at,
      engine: { name: 'Perplexity Agent API', ready: !!engine.keySealed, effort: engine.effort, monthlyBudget: engine.monthlyBudget, spent: spent.usd, perCall },
      summary: { ...total(stats), foundOnly, unsearched, open },
      prompts: prompts.map((p) => {
        const s = by.get(p.id);
        const n = Number(s?.n ?? 0);
        return { id: p.id, text: p.text, group: p.grp, enabled: !!p.enabled, branded: branded.has(p.id), failed: Number(s?.all ?? 0) - n, mentioned: rate(Number(s?.mentioned ?? 0), n), cited: rate(Number(s?.cited ?? 0), n) };
      }),
      runs: runs.map((r) => {
        const rows = byRun.filter((x) => x.run_id === r.id);
        return { id: r.id, status: r.status, origin: r.origin, effort: r.effort, stopped: r.stopped, error: r.error, created_at: r.created_at, finished_at: r.finished_at, planned: (JSON.parse(r.plan) as number[]).length * r.repeats, answers: rows.reduce((n, x) => n + Number(x.n), 0), ...total(rows) };
      }),
      domains: [...domains].map(([host, d]) => ({ host, ...d, own: host === own, rival: rivals.some((x) => onDomain(host, x)) })).filter((d) => d.cited || d.own || d.rival).sort((a, b) => b.cited - a.cited || b.found - a.found).slice(0, 30),
      versions: versions.map((v) => ({ model: v.model, effort: v.effort, n: Number(v.n) })),
    };
  }
}

const Group = z.enum(['brand', 'category', 'compare']);
const Config = z.object({
  brandTerms: z.array(z.string().trim().min(2).max(80)).max(20), schedule: z.enum(['off', 'daily', 'weekly']), repeats: z.number().int().min(1).max(10),
});

@Controller('api')
export class SamplingController {
  constructor(@Inject(DB) private readonly db: Db, @Inject(Sampling) private readonly sampling: Sampling) {}

  private async site(id: string): Promise<Site> {
    const s = await this.db.selectFrom('sites').selectAll().where('id', '=', toId(id)).executeTakeFirst();
    if (!s) throw new NotFoundException('Site not found');
    return s;
  }

  @Get('engine')
  async engine() {
    const { keySealed, ...rest } = await this.sampling.engine();
    return { ...rest, hasKey: !!keySealed, spent: await this.sampling.spent() };
  }
  @Put('engine') @HttpCode(204)
  async saveEngine(@Body() body: unknown) {
    // The key goes into an HTTP header, hence the strict character set.
    await this.sampling.saveEngine(parse(z.object({ key: z.union([z.literal(''), z.string().trim().min(8).max(300).regex(/^[\w.-]+$/)]).optional(), effort: z.enum(EFFORTS), monthlyBudget: z.number().min(0).max(10_000) }), body));
  }

  @Get('sites/:id/sampling')
  async read(@Param('id') id: string, @Query() query: unknown) {
    const { days } = parse(z.object({ days: z.coerce.number().int().min(1).max(730).default(90) }), query);
    return this.sampling.read(await this.site(id), days);
  }
  @Put('sites/:id/sampling') @HttpCode(204)
  async configure(@Param('id') id: string, @Body() body: unknown) {
    const old = await this.site(id);
    const b = parse(Config, body);
    const brand_terms = JSON.stringify(b.brandTerms);
    // Switching it on samples at the next scheduler tick.
    const next = b.schedule === 'off' ? null : b.schedule === old.sample_schedule ? old.sample_next_at : new Date();
    await this.db.updateTable('sites').set({ brand_terms, sample_schedule: b.schedule, sample_repeats: b.repeats, sample_next_at: next }).where('id', '=', old.id).execute();
    if (brand_terms !== old.brand_terms) await this.sampling.rejudge(await this.site(id));
  }

  @Post('sites/:id/prompts')
  async add(@Param('id') id: string, @Body() body: unknown) {
    const site = await this.site(id);
    const b = parse(z.object({ group: Group, texts: z.array(z.string().trim().min(3).max(500)).min(1).max(MAX_PROMPTS) }), body);
    const have = new Set((await this.db.selectFrom('prompts').select('text').where('site_id', '=', site.id).execute()).map((p) => p.text));
    const fresh = [...new Set(b.texts)].filter((x) => !have.has(x));
    if (have.size + fresh.length > MAX_PROMPTS) throw new BadRequestException(`A site can have ${MAX_PROMPTS} questions at most`);
    if (fresh.length) await this.db.insertInto('prompts').values(fresh.map((text) => ({ site_id: site.id, text, grp: b.group }))).execute();
    return { added: fresh.length };
  }
  @Put('prompts/:id') @HttpCode(204)
  async toggle(@Param('id') id: string, @Body() body: unknown) {
    const { enabled } = parse(z.object({ enabled: z.boolean() }), body);
    await this.db.updateTable('prompts').set({ enabled: enabled ? 1 : 0 }).where('id', '=', toId(id)).execute();
  }
  @Delete('prompts/:id') @HttpCode(204)
  async removePrompt(@Param('id') id: string) {
    await this.db.deleteFrom('prompts').where('id', '=', toId(id)).execute();
  }
  @Get('prompts/:id/samples')
  async samples(@Param('id') id: string) {
    const rows = await this.db.selectFrom('samples').selectAll().where('prompt_id', '=', toId(id)).orderBy('id', 'desc').limit(50).execute();
    return rows.map((r) => ({ id: r.id, ok: !!r.ok, answer: r.answer, sources: JSON.parse(r.sources) as Source[], searched: !!r.searched, mentioned: !!r.mentioned, cited: !!r.cited, model: r.model, effort: r.effort, cost: r.cost === null ? null : Number(r.cost), error: r.error, created_at: r.created_at }));
  }

  @Post('sites/:id/sampling/run')
  async start(@Param('id') id: string) {
    return { id: await this.sampling.enqueue(toId(id), 'manual') };
  }
  @Post('sites/:id/sampling/stop') @HttpCode(204)
  async stop(@Param('id') id: string) {
    await this.sampling.stop(toId(id));
  }
}
