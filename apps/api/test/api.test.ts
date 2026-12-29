import { appendFile, copyFile, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { AuditReport, Fetcher } from '@visiblehound/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Needs MariaDB. Default: docker run -d -p 127.0.0.1:13308:3306 -e MARIADB_ROOT_PASSWORD=test -e MARIADB_DATABASE=visiblehound mariadb:11.4
const ADMIN_URL = process.env.TEST_DATABASE_URL ?? 'mysql://root:test@127.0.0.1:13308/visiblehound';
const NAME = `vh_test_${process.pid}`;
const logs = await mkdtemp(join(tmpdir(), 'vh-api-'));
Object.assign(process.env, { DATABASE_URL: ADMIN_URL.replace(/\/[^/]*$/, `/${NAME}`), LOG_DIR: logs, DATA_DIR: logs, WORKERS: '0', ALLOW_PRIVATE_TARGETS: '1', APP_URL: 'http://localhost' });

const { createApp } = await import('../src/app.ts');
const { createDb, migrate, DB } = await import('../src/db.ts');
const { Auth } = await import('../src/auth.ts');
const { Ingest, splitLines } = await import('../src/ingest.ts');
const { Settings } = await import('../src/settings.ts');
const { Worker } = await import('../src/worker.ts');
const { compareReports } = await import('../src/alerts.ts');
const { diagnose } = await import('../src/insights.ts');
const { seal, unseal } = await import('../src/secrets.ts');

let app: NestExpressApplication;
let base = '';
let cookie = '';
let target: Server;
let targetUrl = '';
let html = '';
const hooks: { text: string }[] = [];
const root = createDb(ADMIN_URL);
const db = () => app.get(DB) as ReturnType<typeof createDb>;

const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const raw = body instanceof Uint8Array;
  const r = await fetch(`${base}${path}`, { method, headers: { cookie, ...(body !== undefined && { 'content-type': raw ? 'application/octet-stream' : 'application/json' }), ...headers }, ...(body !== undefined && { body: raw ? (body as BodyInit) : JSON.stringify(body) }) });
  const text = await r.text();
  let json: any = text;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, body: json, headers: r.headers };
};
const drain = async () => {
  const w = app.get(Worker);
  for (let job = await w.claim(); job; job = await w.claim()) await w.execute(job);
};

beforeAll(async () => {
  for (let i = 0; ; i++) {
    try { await sql.raw(`CREATE DATABASE ${NAME}`).execute(root); break; } catch (e) { if (i > 30) throw e; await new Promise((r) => setTimeout(r, 1000)); }
  }
  const d = createDb(process.env.DATABASE_URL!);
  await migrate(d);
  app = await createApp(d);
  await app.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  html = `<html lang="en"><title>T</title><body><h1>T</h1><p>${'plain words here '.repeat(40)}</p></body></html>`;
  target = createServer((req, res) => {
    if (req.url === '/hook') {
      let s = '';
      req.on('data', (c) => { s += c; });
      return void req.on('end', () => { hooks.push(JSON.parse(s)); res.end('ok'); });
    }
    if (req.url === '/robots.txt') return void res.end('User-agent: *\nAllow: /');
    if (req.url !== '/') { res.statusCode = 404; return void res.end(); }
    res.setHeader('content-type', 'text/html');
    res.end(html);
  });
  await new Promise<void>((r) => target.listen(0, '127.0.0.1', r));
  targetUrl = `http://127.0.0.1:${(target.address() as AddressInfo).port}/`;
}, 60_000);

afterAll(async () => {
  await app?.close();
  target?.close();
  await sql.raw(`DROP DATABASE IF EXISTS ${NAME}`).execute(root);
  await root.destroy();
  await rm(logs, { recursive: true, force: true });
});

const DAY = new Date(Date.now() - 86_400_000);
const stamp = (d: Date) => `${String(d.getUTCDate()).padStart(2, '0')}/${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]}/${d.getUTCFullYear()}:10:00:00 +0000`;
let serial = 0;
const row = (ip: string, ua: string, path = '/p', status = 200, ref = '-') => `${ip} - - [${stamp(DAY)}] "GET ${path}?n=${++serial} HTTP/1.1" ${status} 1 "${ref}" "${ua}"\n`;
const GPT = 'Mozilla/5.0 (compatible; GPTBot/1.4)';

describe('sign-in', () => {
  it('keeps everything private and guards first-run setup with the logged code', async () => {
    expect((await call('GET', '/api/sites')).status).toBe(401);
    expect((await call('GET', '/api/settings')).status).toBe(401);
    expect((await call('GET', '/healthz')).body).toEqual({ ok: true });
    expect((await call('GET', '/api/session')).body).toEqual({ setup: true, signedIn: false });
    expect((await call('POST', '/api/setup', { code: 'WRONG', password: 'long-enough-1' })).status).toBe(403);
    const code = (app.get(Auth) as unknown as { setupCode: string }).setupCode;
    const ok = await call('POST', '/api/setup', { code, password: 'long-enough-1' });
    expect(ok.status).toBe(204);
    expect(ok.headers.get('set-cookie')).toMatch(/HttpOnly; SameSite=Strict/);
    cookie = ok.headers.get('set-cookie')!.split(';')[0]!;
    expect((await call('POST', '/api/setup', { code, password: 'another-long-1' })).status).toBe(409);
    expect((await call('GET', '/api/sites')).body).toEqual([]);
  });
  it('refuses cross-site writes', async () => {
    expect((await call('POST', '/api/logout', {}, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
  });
  it('limits password guessing', async () => {
    const codes = [];
    for (let i = 0; i < 12; i++) codes.push((await call('POST', '/api/login', { password: 'nope' })).status);
    expect(codes[0]).toBe(401);
    expect(codes.at(-1)).toBe(429);
  });
  it('binds sealed secrets to their row', () => {
    const s = seal('token', 'cloudflare:1');
    expect(s).not.toContain('token');
    expect(unseal(s, 'cloudflare:1')).toBe('token');
    expect(unseal(s, 'cloudflare:2')).toBeNull();
  });
});

describe('sites and audits', () => {
  let id = 0;
  it('validates input and never returns secrets', async () => {
    expect((await call('POST', '/api/sites', { name: 'x', url: 'file:///etc/passwd' })).status).toBe(400);
    expect((await call('POST', '/api/sites', { name: 'x', url: targetUrl, logPattern: '../../etc/*' })).status).toBe(400);
    const made = await call('POST', '/api/sites', { name: 'Test', url: targetUrl, schedule: 'daily', webhook: `${targetUrl}hook` });
    id = made.body.id;
    const site = (await call('GET', `/api/sites/${id}`)).body;
    expect(site).toMatchObject({ hasWebhook: true, schedule: 'daily' });
    expect(JSON.stringify(site)).not.toContain('/hook');
  });
  it('runs the scheduled audit through the queue, once', async () => {
    // Creating a site audits it right away, whatever the schedule.
    expect((await call('POST', `/api/sites/${id}/audits`)).status).toBe(409);
    await drain();
    await db().updateTable('sites').set({ next_audit_at: new Date(Date.now() - 1000) }).where('id', '=', id).execute();
    const w = app.get(Worker);
    await w.schedule();
    await w.schedule();
    await drain();
    const list = (await call('GET', `/api/sites/${id}/audits`)).body;
    expect(list).toHaveLength(2);
    expect(list[1].origin).toBe('manual');
    expect(list[0]).toMatchObject({ status: 'done', origin: 'schedule', flags: [] });
    expect(list[0].total).toBeGreaterThan(30);
    expect(hooks).toEqual([]);
  });
  it('alerts when a new red flag appears', async () => {
    html = '<html><body><div id="app"></div><script src="/x.js"></script></body></html>';
    await call('POST', `/api/sites/${id}/audits`);
    await drain();
    expect(hooks).toHaveLength(1);
    expect(hooks[0]!.text).toContain('New red flag');
    expect(hooks[0]!.text).toContain('Score fell from');
  });
  it('shares a report only while enabled', async () => {
    const audit = (await call('GET', `/api/sites/${id}/audits`)).body[0].id;
    const { token } = (await call('POST', `/api/audits/${audit}/share`, { enabled: true })).body;
    const saved = cookie;
    cookie = '';
    const shared = await call('GET', `/share/${token}`);
    expect(shared.status).toBe(200);
    expect(shared.headers.get('x-robots-tag')).toContain('noindex');
    expect((await call('GET', `/api/audits/${audit}/report.json`)).status).toBe(401);
    cookie = saved;
    await call('POST', `/api/audits/${audit}/share`, { enabled: false });
    expect((await call('GET', `/share/${token}`)).status).toBe(404);
    expect((await call('GET', `/api/audits/${audit}/report.md`)).body).toContain('AI-readability audit');
    expect((await call('GET', `/api/audits/${audit}/report.html`)).body).toContain('<html lang="en">');
    expect((await call('GET', `/api/audits/${audit}/report.pdf`)).status).toBe(400);
  });
  it('retries a failing audit and then reports the reason', async () => {
    const dead = (await call('POST', '/api/sites', { name: 'Dead', url: 'http://127.0.0.1:1', schedule: 'off' })).body.id;
    for (let i = 0; i < 3; i++) {
      await drain();
      await db().updateTable('jobs').set({ run_at: new Date(Date.now() - 1000) }).execute();
    }
    const [a] = (await call('GET', `/api/sites/${dead}/audits`)).body;
    expect(a).toMatchObject({ status: 'failed' });
    expect(a.error).toContain('ECONNREFUSED');
    expect(await db().selectFrom('jobs').selectAll().execute()).toEqual([]);
  });
  it('gives up at once on an address that is not allowed', async () => {
    const bad = (await call('POST', '/api/sites', { name: 'Scheme', url: 'http://169.254.169.254/', schedule: 'off' })).body.id;
    const { policy } = await import('../src/env.ts');
    policy.allowPrivate = false;
    await drain();
    policy.allowPrivate = true;
    expect((await call('GET', `/api/sites/${bad}/audits`)).body[0]).toMatchObject({ status: 'failed', error: 'Address not allowed: 169.254.169.254' });
  });
  it('does not hand a leased job to a second worker, but recovers it after a crash', async () => {
    await call('POST', `/api/sites/${id}/audits`);
    const w = app.get(Worker);
    const first = await w.claim();
    expect(first).not.toBeNull();
    expect(await w.claim()).toBeNull();
    const again = await w.claim(new Date(Date.now() + 3 * 60_000));
    expect(again?.id).toBe(first!.id);
    await w.execute(again!);
  });
});

describe('logs', () => {
  let id = 0;
  const insights = async (q = '') => (await call('GET', `/api/sites/${id}/insights?days=30${q}`)).body;
  beforeAll(async () => {
    id = (await call('POST', '/api/sites', { name: 'Logs', url: 'https://logs.example', schedule: 'off', logPattern: 'site.log*' })).body.id;
    await app.get(Settings).set('ip_ranges', { fetchedAt: '', lists: { 'openai-gptbot': ['132.196.86.0/24'] } });
  });

  it('imports an upload once, verifies addresses and stores none of them', async () => {
    const file = row('132.196.86.1', GPT) + row('9.9.9.9', GPT) + row('5.5.5.5', 'Mozilla/5.0', '/p', 200, 'https://chatgpt.com/') + row('5.5.5.5', 'Mozilla/5.0') + 'garbage\n';
    const first = await call('POST', `/api/sites/${id}/log-sources?name=a.log.gz`, gzipSync(file));
    expect(first.body).toEqual({ lines: 5, skipped: 1 });
    expect((await call('POST', `/api/sites/${id}/log-sources?name=b.log.gz`, gzipSync(file))).status).toBe(409);
    expect((await call('POST', `/api/sites/${id}/log-sources?name=c`, Buffer.from('nonsense\n'))).status).toBe(400);
    const r = await insights();
    expect(r.crawlers).toMatchObject([{ token: 'GPTBot', genuine: 1, verified: 1, spoofed: 1 }]);
    expect(r.referrals).toMatchObject([{ platform: 'ChatGPT', hits: 1 }]);
    expect(r.coverage).toMatchObject([{ requests: 4 }]);
    const dump = JSON.stringify([await db().selectFrom('crawler_hits').selectAll().execute(), await db().selectFrom('referral_hits').selectAll().execute(), await db().selectFrom('log_sources').selectAll().execute()]);
    expect(dump).not.toMatch(/132\.196|9\.9\.9\.9|5\.5\.5\.5/);
  });
  it('removes everything counted from a deleted source', async () => {
    const [s] = (await call('GET', `/api/sites/${id}/log-sources`)).body;
    await call('DELETE', `/api/sites/${id}/log-sources/${s.id}`);
    expect((await insights()).crawlers).toEqual([]);
  });
  it('follows a file through appends, partial lines and both kinds of rotation', async () => {
    const ingest = app.get(Ingest);
    const file = join(logs, 'site.log');
    const sync = async () => {
      await ingest.watch(await db().selectFrom('sites').selectAll().where('id', '=', id).executeTakeFirstOrThrow());
      return (await insights()).crawlers[0]?.genuine ?? 0;
    };
    const hit = () => row('132.196.86.1', GPT);
    await writeFile(file, hit() + hit());
    expect(await sync()).toBe(2);
    expect(await sync()).toBe(2);
    const partial = hit();
    await appendFile(file, partial.slice(0, 40));
    expect(await sync()).toBe(2);
    await appendFile(file, partial.slice(40));
    expect(await sync()).toBe(3);
    await copyFile(file, `${file}.1`); // copytruncate
    await truncate(file, 0);
    await appendFile(file, hit());
    expect(await sync()).toBe(4);
    await copyFile(`${file}.1`, `${file}.2`); // same content under a rotated name
    await writeFile(`${file}.1`, hit());
    expect(await sync()).toBe(5);
  });
  it('replaces Cloudflare days instead of adding, and keeps the channels apart', async () => {
    await call('PUT', `/api/sites/${id}`, { name: 'Logs', url: 'https://logs.example', schedule: 'off', logPattern: 'site.log*', cfZoneId: 'a'.repeat(32), cfToken: 'secret-token' });
    const day = DAY.toISOString().slice(0, 10);
    const fake = { close() {}, async post(_u: string, b: { query: string }, h: Record<string, string>) {
      expect(h.authorization).toBe('Bearer secret-token');
      const zone = b.query.includes('settings{') ? { settings: { httpRequestsAdaptiveGroups: { enabled: true, availableFields: ['userAgent', 'verifiedBotCategory'], notOlderThan: 259_200, maxDuration: 86_400 } } }
        : { httpRequestsAdaptiveGroups: b.query.includes(`geq:"${day}T00`) ? [{ count: 40, dimensions: { userAgent: GPT, clientRequestPath: '/cf', edgeResponseStatus: 200, verifiedBotCategory: 'AI Crawler' } }] : [] };
      return { status: 200, text: JSON.stringify({ data: { viewer: { zones: [zone] } } }) };
    } } as unknown as Fetcher;
    const site = await db().selectFrom('sites').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
    await app.get(Ingest).cloudflare(site, new Date(), fake);
    await app.get(Ingest).cloudflare(site, new Date(), fake);
    const cf = await insights('&channel=cloudflare');
    expect(cf.crawlers).toMatchObject([{ token: 'GPTBot', genuine: 40, verified: 40 }]);
    expect(cf.referralsAvailable).toBe(false);
    const log = await insights();
    expect(log.channel).toBe('log');
    expect(log.channels.sort()).toEqual(['cloudflare', 'log']);
    expect(log.crawlers[0].genuine).toBe(5);
  });
  it('counts bytes exactly when splitting', async () => {
    const data = Buffer.from('é1\n\nlong');
    const out: [string, number][] = [];
    for await (const x of splitLines((async function* () { for (const b of data) yield Buffer.from([b]); })(), true)) out.push(x);
    expect(out).toEqual([['é1', 4], ['', 1], ['long', 4]]);
  });
  it('separates scanners that borrow a crawler name, and warns about exposed files', async () => {
    const site = (await call('POST', '/api/sites', { name: 'Scan', url: targetUrl, schedule: 'off' })).body.id;
    const ua = 'Mozilla/5.0 (compatible; Bytespider)'; // publishes no ranges, so it stays unverified
    const body = ['/.env.local', '/.git/HEAD', '/app/.env'].map((p) => row('203.0.113.9', ua, p, 404)).join('') + row('203.0.113.9', ua, '/.aws/credentials', 200)
      + row('203.0.113.9', ua, '/blog/.environment', 200) + row('203.0.113.9', ua, '/p', 200);
    expect((await call('POST', `/api/sites/${site}/log-sources?name=scan.log`, Buffer.from(body))).status).toBe(201);
    const d = (await call('GET', `/api/sites/${site}/insights?days=30`)).body;
    expect(d.crawlers).toMatchObject([{ token: 'Bytespider', genuine: 2, ok: 2, notFound: 0 }]);
    expect(d.pages.map((p: { path: string }) => p.path).sort()).toEqual(['/blog/.environment', '/p']);
    expect(d.daily.reduce((n: number, x: { hits: number }) => n + x.hits, 0)).toBe(2);
    const text = d.findings.map((f: { level: string; message: { en: string } }) => `${f.level} ${f.message.en}`).join('\n');
    expect(text).toMatch(/warn Sensitive paths.*: \/\.aws\/credentials\. /);
    expect(text).toContain('Suspected scanning: 4 unverified requests under the name of Bytespider');
  });
});

describe('judgements', () => {
  const report = (over: Partial<AuditReport> = {}) => ({ target: 't', total: 80, contentTier: 'rules', tool: { name: 'visiblehound', version: '1' }, vetoes: [], checks: [], probes: [], crawlers: [{ token: 'PerplexityBot', core: true, purpose: 'search', access: 'allowed' }], ...over }) as unknown as AuditReport;
  const stats = (over: object) => ({ token: 'PerplexityBot', vendor: '', purpose: 'search' as const, core: true, genuine: 0, verified: 0, spoofed: 0, ok: 0, denied: 0, notFound: 0, serverError: 0, ...over });
  it('alerts on real drops only', () => {
    expect(compareReports(report(), report({ total: 77 }), 5, 'en')).toEqual([]);
    expect(compareReports(report(), report({ total: 75 }), 5, 'en')).toHaveLength(1);
    expect(compareReports(report(), report({ total: 40, contentTier: 'deep' }), 5, 'en')).toEqual([]);
    expect(compareReports(report(), report({ total: 40, target: 'other' }), 5, 'en')).toEqual([]);
  });
  it('tells blocked, absent and cleared crawlers apart', () => {
    expect(diagnose(report(), [], 0, 'log')[0]!.message.en).toContain('No log data');
    expect(diagnose(report(), [], 3, 'log')[0]!.level).toBe('good');
    expect(diagnose(report(), [], 10, 'log')[0]).toMatchObject({ level: 'warn', message: { en: expect.stringContaining('PerplexityBot') } });
    expect(diagnose(report(), [stats({ genuine: 10, verified: 10, denied: 9, ok: 1 })], 10, 'log')[0]).toMatchObject({ level: 'bad' });
    expect(diagnose(report(), [stats({ genuine: 10, verified: 1, denied: 9, ok: 1 })], 10, 'log')[0]!.message.en).not.toContain('real crawler');
    const waf = report({ vetoes: [{ id: 'waf-block' }] as never, probes: [{ agent: 'PerplexityBot', outcome: 'blocked' }] as never });
    expect(diagnose(waf, [stats({ genuine: 10, verified: 10, ok: 10 })], 10, 'log')[0]).toMatchObject({ level: 'good' });
  });
});
