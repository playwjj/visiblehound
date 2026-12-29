import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { audit, createDeepJudge, Fetcher, llmsDraft, renderHtml, renderMarkdown, type AuditOptions } from '../src/index.ts';

const servers: Server[] = [];
afterEach(() => { for (const s of servers.splice(0)) { s.closeAllConnections(); s.close(); } });

type Handler = (req: IncomingMessage, res: ServerResponse) => void;
async function serve(handler: Handler): Promise<string> {
  const s = createServer(handler);
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}
const policy = { allowPrivate: true, minIntervalMs: 1, timeoutMs: 3000 };
const run = (url: string, o: AuditOptions = {}) => audit(url, { policy, ...o });

const words = 'Acme shipped 1,200 units in March 2026 to customers across Singapore and Malaysia, and each order left the warehouse within two days of payment being confirmed by the bank. ';
const page = (title: string, extra = '') => `<!doctype html><html lang="en"><head><title>${title}</title><meta name="description" content="d"><meta property="og:title" content="t"><meta property="og:description" content="d"><link rel="icon" href="/f.ico">${extra}</head>
<body><nav><a href="/">h</a><a href="/a">a</a><a href="/b">b</a></nav><main><h1>${title}</h1><time>2026-12-01</time><h2>How fast is delivery?</h2><p>${words}</p><h2>What does it cost?</h2><p>${words}</p><a href="https://other.example/">source</a></main></body></html>`;

function site(over: Record<string, string | Handler> = {}): Handler {
  return (req, res) => {
    const base = `http://${req.headers.host}`;
    const routes: Record<string, string | Handler> = {
      '/robots.txt': `User-agent: *\nAllow: /\nSitemap: ${base}/sitemap.xml`,
      '/sitemap.xml': `<urlset><url><loc>${base}/</loc></url><url><loc>${base}/a</loc></url><url><loc>${base}/b</loc></url></urlset>`,
      '/': page('Home'), '/a': page('A'), '/b': page('B'), ...over,
    };
    const hit = routes[req.url!];
    if (typeof hit === 'function') return hit(req, res);
    if (hit === undefined) { res.statusCode = 404; return res.end('nope'); }
    res.setHeader('content-type', req.url!.endsWith('.txt') ? 'text/plain' : req.url!.endsWith('.xml') ? 'application/xml' : 'text/html; charset=utf-8');
    res.end(hit);
  };
}
const check = (r: Awaited<ReturnType<typeof run>>, id: string) => r.checks.find((c) => c.id === id)!;

describe('fetcher safety', () => {
  it('refuses loopback by literal address and by name', async () => {
    const url = await serve((_, res) => res.end('secret'));
    const f = new Fetcher();
    for (const u of [url, url.replace('127.0.0.1', 'localhost'), url.replace('127.0.0.1', '2130706433')]) {
      const r = await f.get(u);
      expect(r.status).toBe(0);
      expect(r.error).toMatch(/not allowed|non-public/);
    }
    f.close();
  });
  it('re-checks every redirect hop', async () => {
    const url = await serve((_, res) => { res.writeHead(302, { location: 'file:///etc/passwd' }); res.end(); });
    const f = new Fetcher(policy);
    expect((await f.get(url)).error).toMatch(/Protocol/);
    f.close();
  });
  it('limits redirects, decompressed size and time', async () => {
    const url = await serve((req, res) => {
      if (req.url === '/loop') { res.writeHead(302, { location: '/loop' }); return res.end(); }
      if (req.url === '/bomb') { res.setHeader('content-encoding', 'gzip'); return res.end(gzipSync(Buffer.alloc(20_000_000))); }
      res.write('x'); // never ends
    });
    const f = new Fetcher({ ...policy, timeoutMs: 400, maxBytes: 1000 });
    expect((await f.get(`${url}/loop`)).error).toMatch(/redirects/);
    const bomb = await f.get(`${url}/bomb`);
    expect(bomb.truncated).toBe(true);
    expect(bomb.body.length).toBe(1000);
    expect((await f.get(`${url}/slow`)).error).toMatch(/Timed out/);
    f.close();
  });
  it('retries a dropped connection once', async () => {
    let hits = 0;
    const url = await serve((req, res) => { if (++hits === 1 || req.url === '/dead') return req.socket.destroy(); res.end('ok'); });
    const f = new Fetcher(policy);
    expect((await f.get(url)).text).toBe('ok');
    expect((await f.get(`${url}/dead`)).status).toBe(0);
    expect(hits).toBe(4);
    f.close();
  });
  it('decodes legacy Chinese charsets', async () => {
    const url = await serve((_, res) => { res.setHeader('content-type', 'text/html; charset=gbk'); res.end(Buffer.from([0xc4, 0xe3, 0xba, 0xc3])); });
    const f = new Fetcher(policy);
    expect((await f.get(url)).text).toBe('你好');
    f.close();
  });
});

describe('audit', () => {
  it('scores a healthy site highly with no red flags', async () => {
    const r = await run(await serve(site()));
    expect(r.vetoes).toEqual([]);
    expect(r.pages).toHaveLength(3);
    expect(r.total).toBeGreaterThan(90);
    expect(r.probes.filter((p) => p.outcome === 'ok')).toHaveLength(14);
  });
  it('red-flags a blocked search crawler, but not a blocked training crawler', async () => {
    const training = await run(await serve(site({ '/robots.txt': 'User-agent: GPTBot\nDisallow: /' })));
    expect(training.vetoes).toEqual([]);
    const search = await run(await serve(site({ '/robots.txt': 'User-agent: OAI-SearchBot\nDisallow: /' })));
    expect(search.vetoes.map((v) => [v.id, v.confidence])).toEqual([['search-crawler-blocked', 'confirmed']]);
    expect(search.probes.some((p) => p.agent === 'OAI-SearchBot')).toBe(false);
  });
  it('reports a blocked search crawler outside the core list without scoring it', async () => {
    const open = await run(await serve(site()));
    expect(check(open, 'robots-other')).toMatchObject({ status: 'info', summary: { en: 'None blocked' } });
    const r = await run(await serve(site({ '/robots.txt': 'User-agent: ExaSearchBot\nDisallow: /\n\nUser-agent: GPTBot\nDisallow: /' })));
    const other = check(r, 'robots-other');
    expect(other.status).toBe('warn');
    expect(other.summary.en).toBe('2 blocked: ExaSearchBot, GPTBot');
    expect(other.details[0]!.en).toContain('(1): ExaSearchBot.');
    expect(check(r, 'robots-search').status).toBe('pass');
    expect(r.vetoes).toEqual([]);
  });
  it('reports a blocked AhrefsBot as informational, without a search warning', async () => {
    const r = await run(await serve(site({ '/robots.txt': 'User-agent: AhrefsBot\nDisallow: /' })));
    const other = check(r, 'robots-other');
    expect(other.summary.en).toBe('1 blocked: AhrefsBot');
    expect(other.status).toBe('info');
    expect(check(r, 'robots-search').status).toBe('pass');
    expect(r.vetoes).toEqual([]);
  });
  it('does not claim that nothing is blocked when robots.txt is unavailable', async () => {
    const r = await run(await serve(site({ '/robots.txt': (_, res) => { res.statusCode = 503; res.end(); } })));
    expect(check(r, 'robots-other')).toMatchObject({ status: 'unknown' });
  });
  it('fits the sample into a time limit, or fails early instead of reporting half an audit', async () => {
    const urls = Array.from({ length: 40 }, (_, i) => `/p${i}`);
    let hits = 0;
    const slow = (delay: number) => site({
      '/robots.txt': (_, res) => { hits++; res.end(`User-agent: *\nCrawl-delay: ${delay}`); },
      '/sitemap.xml': (req, res) => res.end(`<urlset>${urls.map((u) => `<url><loc>http://${req.headers.host}${u}</loc></url>`).join('')}</urlset>`),
      ...Object.fromEntries(urls.map((u) => [u, page(u)])),
    });
    const maxDurationMs = 4000;
    const r = await run(await serve(slow(0.1)), { maxDurationMs });
    expect(r.durationMs).toBeLessThan(maxDurationMs);
    expect(r.pages.length).toBeGreaterThan(5);
    expect(r.pages.length).toBeLessThan(41);
    expect(r.probes.every((p) => p.outcome === 'ok')).toBe(true);
    expect(r.notes.some((n) => n.en.includes(`sample reduced to ${r.pages.length} page`))).toBe(true);

    hits = 0;
    const t = Date.now();
    await expect(run(await serve(slow(2)), { maxDurationMs })).rejects.toThrow('asks for 2 s between requests');
    expect(Date.now() - t).toBeLessThan(1000);
    expect(hits).toBe(1);

    // Reading a long sitemap index must not use up the time the crawler probes need.
    const index = await serve(site({
      '/robots.txt': 'User-agent: *\nCrawl-delay: 0.25',
      '/sitemap.xml': (req, res) => res.end(`<sitemapindex>${urls.map((u) => `<sitemap><loc>http://${req.headers.host}/s${u}</loc></sitemap>`).join('')}</sitemapindex>`),
      ...Object.fromEntries(urls.map((u) => [`/s${u}`, ((req, res) => res.end(`<urlset><url><loc>http://${req.headers.host}/a</loc></url></urlset>`)) as Handler])),
    }));
    const full = await run(index, { maxDurationMs });
    expect(full.durationMs).toBeLessThan(maxDurationMs);
    expect(full.probes.length).toBeGreaterThan(3);
    expect(full.probes.every((p) => p.outcome === 'ok')).toBe(true);
    expect(check(full, 'sitemap')).toMatchObject({ score: null, status: 'unknown' }); // unread is not a finding

    // A server that hangs is stopped at the limit, and nothing is sent afterwards.
    let late = 0;
    const hang = await serve(site({ '/a': () => { late++; }, '/b': () => { late++; } }));
    const t2 = Date.now();
    await expect(run(hang, { maxDurationMs: 700 })).rejects.toThrow('Not finished within');
    expect(Date.now() - t2).toBeLessThan(1500);
    const sent = late;
    await new Promise((x) => setTimeout(x, 200));
    expect(late).toBe(sent);
  });
  it('gives a Crawl-delay fix that keeps the * restrictions', async () => {
    const r = await run(await serve(site({ '/robots.txt': 'User-agent: *\nDisallow: /admin/\n\nUser-agent: Claude-SearchBot\nCrawl-delay: 10\n\nUser-agent: BadBot\nDisallow: /' })));
    expect(check(r, 'robots-search').status).toBe('warn');
    expect(check(r, 'robots-search').fix!.en).toContain('copy in the path rules of the `*` group');
    expect(check(r, 'robots-search').fix!.en).toContain('Do not just add `Allow: /`');
    expect(check(r, 'robots-search').fix!.zh).toContain('不要只补 `Allow: /`');
  });
  it('reports a WAF that refuses crawler user agents as suspected', async () => {
    const waf: Handler = (req, res) => { if (/PerplexityBot/.test(req.headers['user-agent']!)) { res.statusCode = 403; return res.end('no'); } site()(req, res); };
    const r = await run(await serve(waf));
    expect(r.vetoes).toMatchObject([{ id: 'waf-block', confidence: 'suspected' }]);
    expect(r.vetoes[0]!.message.en).toContain('PerplexityBot');
    expect(r.total).not.toBeNull();
  });
  it('gives no total when nothing could be read', async () => {
    const url = await serve((req, res) => { if (req.url === '/robots.txt') return res.end('User-agent: *\nAllow: /'); res.statusCode = 403; res.setHeader('cf-mitigated', 'challenge'); res.end(); });
    const r = await run(url);
    expect(r.total).toBeNull();
    expect(r.groups.B.score).toBeNull();
    expect(r.vetoes[0]!.message.en).toContain('every request');
  });
  it('flags client rendering and scores its content as absent', async () => {
    const shell = '<html><body><div id="app"></div><script src="/x.js"></script></body></html>';
    const r = await run(await serve(site({ '/': shell, '/a': shell, '/b': shell })));
    expect(r.vetoes.map((v) => v.id)).toEqual(['client-rendered']);
    expect(check(r, 'server-rendered').score).toBe(0);
    expect(r.groups.B.score).toBe(0);
  });
  it('only suspects client rendering when a short page is unclear', async () => {
    const nav = '<html><body><ul><li>Home</li><li>About us</li><li>Pricing</li><li>Contact</li><li>Sign in</li></ul><script src="/x.js"></script></body></html>';
    const r = await run(await serve(site({ '/': nav })));
    expect(r.vetoes).toMatchObject([{ id: 'client-rendered', confidence: 'suspected' }]);
    const short = '<html><body><p>This domain is for use in documentation examples without needing permission.</p><script src="/x.js"></script></body></html>';
    expect((await run(await serve(site({ '/': short })))).vetoes).toEqual([]);
  });
  it('flags a fully noindexed site', async () => {
    const n = '<meta name="robots" content="noindex">';
    const r = await run(await serve(site({ '/': page('H', n), '/a': page('A', n), '/b': page('B', n) })));
    expect(r.vetoes.map((v) => v.id)).toEqual(['site-noindex']);
  });
  it('obeys robots.txt for itself unless told the site is owned', async () => {
    const url = await serve(site({ '/robots.txt': 'User-agent: VisibleHound\nDisallow: /' }));
    const polite = await run(url);
    expect(polite.pages).toEqual([]);
    expect(polite.total).toBeNull();
    expect((await run(url, { ignoreRobots: true })).total).not.toBeNull();
  });
  it('treats a robots.txt server error as unknown, with a red flag', async () => {
    const r = await run(await serve(site({ '/robots.txt': (_, res) => { res.statusCode = 503; res.end(); } })));
    expect(check(r, 'robots-search').status).toBe('unknown');
    expect(r.vetoes.map((v) => v.id)).toContain('robots-unavailable');
  });
  it('applies custom weights', async () => {
    const r = await run(await serve(site()), { weights: { facts: 0, 'llms-txt': 5 } });
    expect(r.customWeights).toBe(true);
    expect(r.groups.B.max).toBe(30);
  });
  it('escapes page-controlled text in reports', async () => {
    const evil = '&lt;img src=x onerror=alert(1)&gt;';
    const r = await run(await serve(site({ '/': page(evil).replace('</head>', '<script type="application/ld+json">{"@type":"<img src=x>|"}</script></head>') })));
    const html = renderHtml([r, r], 'zh');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<script');
    expect(renderMarkdown([r, r], 'en')).toContain('\\<img src=x\\>\\|');
  });
  it('drafts llms.txt from real pages', async () => {
    const url = await serve(site());
    expect(await llmsDraft(url, 'en', policy)).toContain(`- [A](${url}/a): d`);
  });
});

describe('deep judge', () => {
  const rating = (score: number) => ({ score, reason_zh: '理由', reason_en: 'reason' });
  const client = (reply: object) => ({ beta: { messages: { parse: async () => ({ usage: { input_tokens: 10, output_tokens: 5 }, ...reply }) } } }) as never;

  it('replaces the three semantic checks and labels the tier', async () => {
    const judge = createDeepJudge({ client: client({ stop_reason: 'end_turn', parsed_output: { headings: rating(4), self_contained: rating(2), facts: rating(99) } }) });
    const r = await run(await serve(site()), { deep: { judge, pages: 2 } });
    expect(r.contentTier).toBe('deep');
    expect(r.deep).toMatchObject({ pages: 2, inputTokens: 20 });
    expect(check(r, 'self-contained').score).toBe(0.5);
    expect(check(r, 'facts').score).toBe(1);
  });
  it('falls back to rules, and says so, when the model refuses', async () => {
    const r = await run(await serve(site()), { deep: { judge: createDeepJudge({ client: client({ stop_reason: 'refusal', parsed_output: null }) }) } });
    expect(r.contentTier).toBe('rules');
    expect(r.notes.some((n) => n.en.includes('rule-based'))).toBe(true);
  });
});
