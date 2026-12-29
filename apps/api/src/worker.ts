import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { type Selectable } from 'kysely';
import { Audits, PERIOD } from './audits.ts';
import { DB, type Db, type JobsTable } from './db.ts';
import { env } from './env.ts';
import { Ingest } from './ingest.ts';
import { Sampling } from './sampling.ts';
import { Settings } from './settings.ts';

const LEASE_MS = 2 * 60_000;
const MAX_ATTEMPTS = 3;
/** Refused by the address policy or by the API itself: trying again cannot help. */
const PERMANENT = /^Address not allowed|resolves to a non-public address|^Protocol not allowed|^Perplexity API: HTTP 4(?!29)|^No usable key|^Answers keep failing/;
const EVERY = { logs: 15 * 60_000, cloudflare: 6 * 3_600_000 };
type Job = Selectable<JobsTable>;

/**
 * Database queue. A running job holds a short lease that it keeps renewing, so work interrupted
 * by a crash is picked up again within two minutes.
 */
@Injectable()
export class Worker implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger('Worker');
  private readonly timers: NodeJS.Timeout[] = [];
  private readonly busy = new Set<Promise<void>>();
  private sampling = false;
  private stopping = false;

  constructor(@Inject(DB) private readonly db: Db, @Inject(Audits) private readonly audits: Audits, @Inject(Ingest) private readonly ingest: Ingest, @Inject(Settings) private readonly settings: Settings, @Inject(Sampling) private readonly samples: Sampling) {}

  onApplicationBootstrap(): void {
    if (!env.workers) return;
    this.every(3000, () => this.pump());
    this.every(20_000, () => this.schedule());
    this.every(3_600_000, async () => { await this.settings.refreshListsIfDue(); await this.ingest.prune(); });
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopping = true;
    this.timers.forEach(clearInterval);
    // Unfinished work keeps its lease and is retried after the restart.
    await Promise.race([Promise.all(this.busy), new Promise((r) => setTimeout(r, 5000).unref())]);
  }

  private every(ms: number, fn: () => Promise<void>): void {
    let running = false;
    const tick = async () => {
      if (running || this.stopping) return;
      running = true;
      try {
        await fn();
      } catch (e) {
        this.log.error((e as Error).message);
      } finally {
        running = false;
      }
    };
    this.timers.push(setInterval(() => void tick(), ms));
    void tick();
  }

  /** Turns due dates into jobs and moves them forward. */
  async schedule(now = new Date()): Promise<void> {
    for (const s of await this.db.selectFrom('sites').select(['id', 'schedule', 'next_audit_at']).where('next_audit_at', '<=', now).execute()) {
      if (s.schedule === 'off') continue;
      await this.audits.enqueue(s.id, 'schedule');
      // From now, not from the missed date: a long outage must not cause a burst of audits.
      await this.db.updateTable('sites').set({ next_audit_at: new Date(now.getTime() + PERIOD[s.schedule]) }).where('id', '=', s.id).execute();
    }
    for (const s of await this.db.selectFrom('sites').select(['id', 'sample_schedule']).where('sample_next_at', '<=', now).execute()) {
      if (s.sample_schedule === 'off') continue;
      await this.samples.enqueue(s.id, 'schedule');
      await this.db.updateTable('sites').set({ sample_next_at: new Date(now.getTime() + PERIOD[s.sample_schedule]) }).where('id', '=', s.id).execute();
    }
    for (const [kind, column] of [['logs', 'logs_next_at'], ['cloudflare', 'cf_next_at']] as const) {
      for (const s of await this.db.selectFrom('sites').select('id').where(column, '<=', now).execute()) {
        const queued = await this.db.selectFrom('jobs').select('id').where('site_id', '=', s.id).where('kind', '=', kind).executeTakeFirst();
        if (!queued) await this.db.insertInto('jobs').values({ kind, site_id: s.id, run_at: now }).execute();
        await this.db.updateTable('sites').set({ [column]: new Date(now.getTime() + EVERY[kind]) }).where('id', '=', s.id).execute();
      }
    }
  }

  private async pump(): Promise<void> {
    while (this.busy.size < env.workers && !this.stopping) {
      // Sampling can take long; one run at a time leaves room for audits.
      const job = await this.claim(new Date(), !this.sampling);
      if (!job) return;
      if (job.kind === 'sample') this.sampling = true;
      const task: Promise<void> = this.execute(job).catch((e: Error) => this.log.error(e.message)).finally(() => { this.busy.delete(task); if (job.kind === 'sample') this.sampling = false; });
      this.busy.add(task);
    }
  }

  async claim(now = new Date(), sampling = true): Promise<Job | null> {
    return this.db.transaction().execute(async (trx) => {
      const job = await trx.selectFrom('jobs').selectAll().where('run_at', '<=', now).where((eb) => eb.or([eb('locked_until', 'is', null), eb('locked_until', '<', now)]))
        .$if(!sampling, (q) => q.where('kind', '!=', 'sample'))
        .orderBy('run_at').orderBy('id').limit(1).forUpdate().skipLocked().executeTakeFirst();
      if (!job) return null;
      await trx.updateTable('jobs').set({ locked_until: new Date(now.getTime() + LEASE_MS), attempts: job.attempts + 1 }).where('id', '=', job.id).execute();
      return { ...job, attempts: job.attempts + 1 };
    });
  }

  async execute(job: Job): Promise<void> {
    const lease = setInterval(() => void this.db.updateTable('jobs').set({ locked_until: new Date(Date.now() + LEASE_MS) }).where('id', '=', job.id).execute().catch(() => undefined), 30_000);
    try {
      const site = await this.db.selectFrom('sites').selectAll().where('id', '=', job.site_id).executeTakeFirst();
      if (!site) return;
      let error: Error | null = null;
      try {
        // A job that keeps taking the process down must not be retried forever.
        if (job.attempts > MAX_ATTEMPTS) throw new Error('Interrupted repeatedly');
        if (job.kind === 'audit') await this.audits.run(site, job.audit_id!);
        else if (job.kind === 'logs') await this.ingest.watch(site);
        else if (job.kind === 'cloudflare') await this.ingest.cloudflare(site);
        else await this.samples.run(site, job.run_id!);
      } catch (e) {
        error = e as Error;
        this.log.warn(`${job.kind} for ${site.name} failed (attempt ${job.attempts}): ${error.message}`);
      }
      const column = job.kind === 'logs' ? 'log_error' : job.kind === 'cloudflare' ? 'cf_error' : null;
      if (column) await this.db.updateTable('sites').set({ [column]: error?.message.slice(0, 1000) ?? null }).where('id', '=', site.id).execute();
      if (error && job.attempts < MAX_ATTEMPTS && !PERMANENT.test(error.message)) {
        await this.db.updateTable('jobs').set({ locked_until: null, run_at: new Date(Date.now() + job.attempts * 60_000) }).where('id', '=', job.id).execute();
        if (job.run_id) await this.samples.note(job.run_id, error.message, false);
        if (job.audit_id) await this.db.updateTable('audits').set({ status: 'queued', error: error.message.slice(0, 2000) }).where('id', '=', job.audit_id).execute();
        return;
      }
      if (error && job.run_id) await this.samples.note(job.run_id, error.message, true);
      if (error && job.audit_id) await this.audits.fail(job.audit_id, error.message);
      await this.db.deleteFrom('jobs').where('id', '=', job.id).execute();
    } finally {
      clearInterval(lease);
    }
  }
}
