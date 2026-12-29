import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, readdir, realpath, stat } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';
import { Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';
import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import {
  aiReferral, BUILTIN, cfWindows, cleanPath, CloudflareAnalytics, crawlerMatcher, Fetcher, ipVerifier, parseLogLine, referrerPlatform, REFERRERS, sameSite,
  type CrawlerMatcher, type Verified,
} from '@visiblehound/core';
import { sql, type Transaction } from 'kysely';
import type { Site } from './alerts.ts';
import { DB, type Channel, type Database, type Db } from './db.ts';
import { env, policy } from './env.ts';
import { sha256, unseal } from './secrets.ts';
import { Settings } from './settings.ts';

const NEWLINE = 10;
const MAX_LINE = 65_536;
const MAX_UNPACKED = 20 * 1024 ** 3;
const FLUSH_KEYS = 5000;
const md5 = (s: string) => createHash('md5').update(s).digest('hex');
const dayOf = (d: Date) => d.toISOString().slice(0, 10);

/** Complete lines with their size in bytes. The unfinished tail is only yielded when `tail` is set. */
export async function* splitLines(stream: AsyncIterable<Buffer>, tail: boolean): AsyncGenerator<[line: string, bytes: number]> {
  let parts: Buffer[] = [];
  let size = 0; // bytes of the current line, kept or not
  for await (const chunk of stream) {
    let start = 0;
    for (let i = chunk.indexOf(NEWLINE); i >= 0; i = chunk.indexOf(NEWLINE, start)) {
      const piece = chunk.subarray(start, i);
      size += piece.length;
      if (size <= MAX_LINE) parts.push(piece);
      yield [size <= MAX_LINE ? Buffer.concat(parts).toString('utf8') : '', size + 1];
      parts = [];
      size = 0;
      start = i + 1;
    }
    const rest = chunk.subarray(start);
    size += rest.length;
    if (size <= MAX_LINE) parts.push(rest);
    else parts = [];
  }
  if (tail && size) yield [size <= MAX_LINE ? Buffer.concat(parts).toString('utf8') : '', size];
}

interface Tools { match: CrawlerMatcher; verify: (token: string, ip: string) => Verified }

/** Turns log lines into daily counters. Addresses are used for verification and then dropped. */
class Aggregator {
  lines = 0;
  skipped = 0;
  first: Date | null = null;
  last: Date | null = null;
  private crawlers = new Map<string, Database['crawler_hits']>();
  private referrals = new Map<string, Database['referral_hits']>();
  private days = new Map<string, number>();

  constructor(private readonly sourceId: number, private readonly site: Site, private readonly tools: Tools) {}

  add(line: string): void {
    if (!line.trim()) return;
    this.lines++;
    const e = parseLogLine(line);
    if (!e || (e.host && !sameSite(`http://${safeHost(e.host)}`, this.site.url))) return void this.skipped++;
    if (!this.first || e.time < this.first) this.first = e.time;
    if (!this.last || e.time > this.last) this.last = e.time;
    const day = dayOf(e.time);
    this.days.set(day, (this.days.get(day) ?? 0) + 1);
    const crawler = this.tools.match(e.userAgent);
    if (crawler) this.crawler(day, crawler.token, this.tools.verify(crawler.token, e.ip), e.status, e.path, 1);
    else {
      const platform = aiReferral(e);
      if (platform) this.referral(day, platform, e.path, 1);
    }
  }

  crawler(day: string, token: string, verified: Verified, status: number, path: string, hits: number): void {
    bump(this.crawlers, `${day}|${token}|${verified}|${status}|${path}`, hits, () => ({ ...this.base(day), token, verified, status, path_hash: md5(path), path, hits: 0 }));
  }
  referral(day: string, platform: string, path: string, hits: number): void {
    bump(this.referrals, `${day}|${platform}|${path}`, hits, () => ({ ...this.base(day), platform, path_hash: md5(path), path, hits: 0 }));
  }
  private channel: Channel = 'log';
  cloudflare(): this {
    this.channel = 'cloudflare';
    return this;
  }
  private base(day: string) {
    return { source_id: this.sourceId, site_id: this.site.id, channel: this.channel, day };
  }

  full(): boolean {
    return this.crawlers.size + this.referrals.size >= FLUSH_KEYS;
  }

  async flush(trx: Transaction<Database>): Promise<void> {
    const add = { hits: sql<number>`hits + VALUES(hits)` };
    for (const rows of batches([...this.crawlers.values()])) await trx.insertInto('crawler_hits').values(rows).onDuplicateKeyUpdate(add).execute();
    for (const rows of batches([...this.referrals.values()])) await trx.insertInto('referral_hits').values(rows).onDuplicateKeyUpdate(add).execute();
    const days = [...this.days].map(([day, requests]) => ({ ...this.base(day), requests }));
    for (const rows of batches(days)) await trx.insertInto('log_days').values(rows).onDuplicateKeyUpdate({ requests: sql<number>`requests + VALUES(requests)` }).execute();
    this.crawlers.clear();
    this.referrals.clear();
    this.days.clear();
  }
}

function bump<T extends { hits: number }>(map: Map<string, T>, key: string, hits: number, make: () => T): void {
  let row = map.get(key);
  if (!row) map.set(key, (row = make()));
  row.hits += hits;
}
const safeHost = (h: string) => (/^[\w.-]+$/.test(h) ? h : 'invalid');
function* batches<T>(rows: T[], size = 500): Generator<T[]> {
  for (let i = 0; i < rows.length; i += size) yield rows.slice(i, i + size);
}

@Injectable()
export class Ingest {
  constructor(@Inject(DB) private readonly db: Db, @Inject(Settings) private readonly settings: Settings) {}

  private async tools(): Promise<Tools> {
    return { match: crawlerMatcher((await this.settings.crawlers()).crawlers), verify: ipVerifier(await this.settings.ipRanges()) };
  }

  /** Streams an uploaded log straight into counters; the file itself is never stored. */
  async upload(site: Site, name: string, body: Readable): Promise<{ lines: number; skipped: number }> {
    const tools = await this.tools();
    const hash = createHash('sha256');
    let received = 0;
    const input = (async function* () {
      for await (const chunk of body as AsyncIterable<Buffer>) {
        received += chunk.length;
        if (received > env.uploadLimit) throw new BadRequestException(`File is larger than ${env.uploadLimit / 1024 / 1024} MB`);
        hash.update(chunk);
        yield chunk;
      }
    })();
    return this.db.transaction().execute(async (trx) => {
      const { insertId } = await trx.insertInto('log_sources').values({ site_id: site.id, kind: 'upload', name: name.slice(0, 255), fingerprint: sha256(`pending ${Date.now()} ${Math.random()}`) }).executeTakeFirstOrThrow();
      const id = Number(insertId);
      const agg = new Aggregator(id, site, tools);
      for await (const [line] of splitLines(gunzipIfNeeded(input), true)) {
        agg.add(line);
        if (agg.full()) await agg.flush(trx);
      }
      if (!agg.lines) throw new BadRequestException('The file is empty');
      if (agg.skipped === agg.lines) throw new BadRequestException('No line could be read for this site. Supported: nginx/Apache combined, vhost_combined, JSON lines, Cloudflare Logpush');
      const fingerprint = hash.digest('hex');
      const twin = await trx.selectFrom('log_sources').select('id').where('site_id', '=', site.id).where('kind', '=', 'upload').where('fingerprint', '=', fingerprint).executeTakeFirst();
      if (twin) throw new ConflictException('This file was already imported');
      await agg.flush(trx);
      await trx.updateTable('log_sources').set({ fingerprint, line_count: agg.lines, skipped: agg.skipped, first_at: agg.first, last_at: agg.last }).where('id', '=', id).execute();
      return { lines: agg.lines, skipped: agg.skipped };
    });
  }

  /** Reads what was appended to the matching files in LOG_DIR since last time. */
  async watch(site: Site): Promise<void> {
    if (!site.log_pattern) return;
    const files = await matchFiles(site.log_pattern);
    if (!files.length) throw new Error(`No file in LOG_DIR matches ${site.log_pattern}`);
    const tools = await this.tools();
    for (const file of files) await this.tail(site, file, tools);
  }

  /**
   * A file is recognised by its first line, not its name, so rotation (rename or copytruncate)
   * neither repeats nor loses lines as long as the rotated file still matches the pattern.
   */
  private async tail(site: Site, file: string, tools: Tools): Promise<void> {
    const first = await firstLine(file);
    if (!first) return;
    const fingerprint = sha256(first);
    const name = relative(env.logDir, file).slice(0, 255);
    await this.db.transaction().execute(async (trx) => {
      const known = await trx.selectFrom('log_sources').selectAll().where('site_id', '=', site.id).where('kind', '=', 'watch').where('fingerprint', '=', fingerprint).forUpdate().executeTakeFirst();
      const id = known?.id ?? Number((await trx.insertInto('log_sources').values({ site_id: site.id, kind: 'watch', name, fingerprint }).executeTakeFirstOrThrow()).insertId);
      let offset = Number(known?.read_offset ?? 0);
      if ((await stat(file)).size <= offset) return;
      const agg = new Aggregator(id, site, tools);
      for await (const [line, bytes] of splitLines(createReadStream(file, { start: offset }), false)) {
        offset += bytes;
        agg.add(line);
        if (agg.full()) await agg.flush(trx);
      }
      await agg.flush(trx);
      const earliest = [known?.first_at, agg.first].filter((d): d is Date => !!d).sort((a, b) => +a - +b)[0] ?? null;
      const latest = [known?.last_at, agg.last].filter((d): d is Date => !!d).sort((a, b) => +b - +a)[0] ?? null;
      await trx.updateTable('log_sources').set({
        name, read_offset: offset, line_count: Number(known?.line_count ?? 0) + agg.lines, skipped: Number(known?.skipped ?? 0) + agg.skipped, first_at: earliest, last_at: latest,
      }).where('id', '=', id).execute();
    });
  }

  /** Replaces whole days, so repeating a sync cannot double-count. */
  async cloudflare(site: Site, now = new Date(), fetcher = new Fetcher(policy)): Promise<void> {
    if (!site.cf_zone_id) return;
    const token = unseal(site.cf_token_sealed, `cloudflare:${site.id}`);
    if (!token) throw new Error('The Cloudflare token was stored with another SECRET_KEY; enter it again');
    try {
      const api = new CloudflareAnalytics(fetcher, token, site.cf_zone_id);
      const caps = await api.capabilities();
      const match = crawlerMatcher(BUILTIN.crawlers);
      // Only curated tokens: the community list is too long for one query filter.
      const tokens = BUILTIN.crawlers.map((c) => c.token).filter((t) => !/-extended$/i.test(t));
      const hosts = Object.values(REFERRERS).flat();
      const source = await this.cloudflareSource(site);
      const have = new Set((await this.db.selectFrom('log_days').select('day').where('source_id', '=', source).execute()).map((r) => r.day));
      const days = have.size ? Math.min(30, Math.ceil((now.getTime() - Date.parse([...have].sort().at(-1)!)) / 86_400_000) + 1) : 30;
      let noReferrals = false;
      for (const w of cfWindows(now, days, caps)) {
        const cutStart = w.from.getTime() > Date.parse(`${w.day}T00:00:00Z`);
        if (cutStart && have.has(w.day)) continue; // a shortened window must not replace a complete day
        const agg = new Aggregator(source, site, { match, verify: () => 'unknown' }).cloudflare();
        let truncated = false;
        let total = 0;
        for (let from = w.from.getTime(); from < w.to.getTime(); from += caps.maxDurationMs) {
          const [a, b] = [new Date(from), new Date(Math.min(from + caps.maxDurationMs, w.to.getTime()))];
          const hits = await api.crawlers(a, b, tokens, caps);
          for (const r of hits.rows) {
            const c = match(r.userAgent);
            if (c) agg.crawler(w.day, c.token, r.verified ? 'yes' : 'unknown', r.status, cleanPath(r.path), r.count);
            total += r.count;
          }
          const refs = await api.referrals(a, b, hosts, caps);
          if (!refs) noReferrals = true;
          for (const r of refs?.rows ?? []) {
            const platform = referrerPlatform(r.refererHost);
            if (platform) agg.referral(w.day, platform, cleanPath(r.path), r.count);
          }
          truncated ||= hits.truncated || !!refs?.truncated;
        }
        await this.db.transaction().execute(async (trx) => {
          for (const t of ['crawler_hits', 'referral_hits', 'log_days'] as const) await trx.deleteFrom(t).where('source_id', '=', source).where('day', '=', w.day).execute();
          await agg.flush(trx);
          await trx.insertInto('log_days').values({ source_id: source, site_id: site.id, channel: 'cloudflare', day: w.day, requests: total, truncated: truncated || cutStart ? 1 : 0 }).execute();
        });
      }
      await this.db.updateTable('sites').set({ cf_no_referrals: noReferrals ? 1 : 0 }).where('id', '=', site.id).execute();
      await this.db.updateTable('log_sources').set({ last_at: now }).where('id', '=', source).execute();
    } finally {
      fetcher.close();
    }
  }

  private async cloudflareSource(site: Site): Promise<number> {
    const fingerprint = sha256(site.cf_zone_id!);
    const row = await this.db.selectFrom('log_sources').select('id').where('site_id', '=', site.id).where('kind', '=', 'cloudflare').where('fingerprint', '=', fingerprint).executeTakeFirst();
    return row?.id ?? Number((await this.db.insertInto('log_sources').values({ site_id: site.id, kind: 'cloudflare', name: 'Cloudflare', fingerprint }).executeTakeFirstOrThrow()).insertId);
  }

  /** Counters older than the retention period; sources that hold nothing any more keep their row to block re-imports. */
  async prune(): Promise<void> {
    const { retentionDays } = await this.settings.preferences();
    const before = dayOf(new Date(Date.now() - retentionDays * 86_400_000));
    for (const t of ['crawler_hits', 'referral_hits', 'log_days'] as const) await this.db.deleteFrom(t).where('day', '<', before).execute();
  }
}

/** gzip is recognised by its magic bytes, whatever the file is called. */
async function* gunzipIfNeeded(input: AsyncGenerator<Buffer>): AsyncGenerator<Buffer> {
  const first = await input.next();
  if (first.done) return;
  async function* all() { yield first.value as Buffer; yield* input; }
  const head = first.value;
  if (head[0] !== 0x1f || head[1] !== 0x8b) return yield* all();
  const source = Readable.from(all());
  const gunzip = createGunzip();
  source.on('error', (e) => gunzip.destroy(e));
  source.pipe(gunzip);
  let size = 0;
  try {
    for await (const chunk of gunzip as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > MAX_UNPACKED) throw new BadRequestException('The unpacked log is too large');
      yield chunk;
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code?.startsWith('Z_')) throw new BadRequestException('The gzip file is damaged');
    throw e;
  } finally {
    source.destroy();
  }
}

export const PATTERN = /^(?!.*\.\.)[\w.@*-]+(?:\/[\w.@*-]+)*$/;

/** `dir/name*.log` inside LOG_DIR. Wildcards work in the file name only; rotated .gz copies are skipped. */
async function matchFiles(pattern: string): Promise<string[]> {
  if (!env.logDir) throw new Error('LOG_DIR is not set');
  if (!PATTERN.test(pattern) || dirname(pattern).includes('*')) throw new Error('Invalid file pattern');
  const root = await realpath(env.logDir);
  const dir = await realpath(join(root, dirname(pattern)));
  if (dir !== root && !dir.startsWith(root + sep)) throw new Error('Pattern leaves LOG_DIR');
  const re = new RegExp(`^${basename(pattern).split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
  const out: string[] = [];
  for (const name of (await readdir(dir)).sort()) {
    if (!re.test(name) || /\.(gz|zst|bz2|xz)$/.test(name)) continue;
    const file = await realpath(join(dir, name)).catch(() => null);
    if (file?.startsWith(root + sep) && (await stat(file)).isFile()) out.push(file);
  }
  return [...new Set(out)];
}

async function firstLine(file: string): Promise<string | null> {
  const f = await open(file);
  try {
    const { buffer, bytesRead } = await f.read(Buffer.alloc(8192), 0, 8192, 0);
    const end = buffer.subarray(0, bytesRead).indexOf(NEWLINE);
    return end > 0 ? buffer.toString('utf8', 0, end) : null;
  } finally {
    await f.close();
  }
}
