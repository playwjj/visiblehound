import { spawn } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Runs the built bundle: `pnpm build` first.
const CLI = join(import.meta.dirname, '../dist/cli.js');
let server: Server;
let url: string;
let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'vh-test-'));
  server = createServer((req, res) => {
    if (req.url === '/robots.txt') return res.end('User-agent: *\nDisallow: /admin/\nUser-agent: PerplexityBot\nDisallow: /');
    if (req.url !== '/') { res.statusCode = 404; return res.end(); }
    res.setHeader('content-type', 'text/html');
    res.end(`<html lang="en"><title>T</title><body><h1>T</h1><p>${'plain words here '.repeat(40)}</p></body></html>`);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { server.close(); await rm(dir, { recursive: true, force: true }); });

const cli = (...args: string[]) => new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
  const p = spawn(process.execPath, [CLI, ...args], { cwd: dir, env: { ...process.env, XDG_CONFIG_HOME: dir, HOME: dir, ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', ANTHROPIC_BASE_URL: 'http://127.0.0.1:9', LANG: 'en_US.UTF-8', LC_ALL: '' } });
  let out = '';
  let err = '';
  p.stdout.on('data', (d) => { out += d; });
  p.stderr.on('data', (d) => { err += d; });
  p.on('close', (code) => resolve({ code, out, err }));
});

describe.concurrent('cli', () => {
  it('prints clean JSON on stdout', async () => {
    const r = await cli('audit', url, '--allow-private', '--json');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toMatchObject({ schemaVersion: 1, contentTier: 'rules' });
  }, 30_000);
  it('gates on score and confirmed flags with exit 1', async () => {
    const [low, high, flag] = await Promise.all([
      cli('audit', url, '--allow-private', '--no-probe', '--min-score', '1'),
      cli('audit', url, '--allow-private', '--no-probe', '--min-score', '99'),
      cli('audit', url, '--allow-private', '--no-probe', '--fail-on-flag'),
    ]);
    expect([low.code, high.code, flag.code]).toEqual([0, 1, 1]);
  }, 30_000);
  it('exits 2 on bad input and refuses private targets by default', async () => {
    const [blocked, format, usage] = await Promise.all([cli('audit', url), cli('audit', url, '--format', 'doc'), cli('audit', url, '--min-score', 'x')]);
    expect([blocked.code, format.code, usage.code]).toEqual([2, 2, 2]);
    expect(blocked.err).toContain('not allowed');
  }, 30_000);
  it('exits 2 when --deep cannot run instead of silently using rules', async () => {
    const r = await cli('audit', url, '--allow-private', '--no-probe', '--deep');
    expect(r.code).toBe(2);
    expect(r.err).toContain('rule-based');
  }, 30_000);
  it('writes comparison reports', async () => {
    const r = await cli('audit', url, '--allow-private', '--no-probe', '--compare', `${url}/`, '--format', 'html,md,json', '--out', join(dir, 'r/x'));
    expect(r.code).toBe(0);
    expect((await readdir(join(dir, 'r'))).sort()).toEqual(['x.html', 'x.json', 'x.md']);
  }, 30_000);
  it('generates robots rules and the CI template', async () => {
    const [robots, ci] = await Promise.all([cli('fix', 'robots', url, '--allow-private', '--training', 'block'), cli('ci-template')]);
    expect(robots.out).toMatch(/User-agent: GPTBot[\s\S]*Disallow: \/\n/);
    expect(robots.out).toContain('Disallow: /admin/');
    expect(robots.out).toContain('already has rules for PerplexityBot');
    expect(ci.out).toContain('--min-score');
  }, 30_000);
});
