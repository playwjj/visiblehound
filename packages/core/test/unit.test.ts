import { readFile } from 'node:fs/promises';
import { VERSION } from '../src/version.ts';
import { describe, expect, it } from 'vitest';
import { BUILTIN, isAddressAllowed, mergeCrawlers, normalizeTarget, parseCommunityList, robotsSnippet, validateWeights } from '../src/index.ts';
import { DEFAULT_WEIGHTS } from '../src/checks.ts';
import { isSelfContained } from '../src/content.ts';
import type { FetchResult } from '../src/fetcher.ts';
import { analyzePage, classify, countUnits } from '../src/page.ts';
import { crawlDelay, isAllowed, parseRobots, pathMatches } from '../src/robots.ts';
import { parseSitemap, sample } from '../src/sitemap.ts';

const at = (path: string) => `https://example.com${path}`;
const response = (text: string, over: Partial<FetchResult> = {}): FetchResult => ({
  url: at('/'), finalUrl: at('/'), status: 200, headers: { 'content-type': 'text/html' }, body: Buffer.from(text), text, redirects: [], ttfbMs: 1, truncated: false, ...over,
});

describe('robots.txt', () => {
  it('uses a crawler\'s own group instead of *', () => {
    const r = parseRobots('User-agent: *\nDisallow: /admin\n\nUser-agent: GPTBot\nDisallow: /private');
    expect(isAllowed(r, 'gptbot', at('/admin'))).toBe(true);
    expect(isAllowed(r, 'GPTBot', at('/private/x'))).toBe(false);
    expect(isAllowed(r, 'ClaudeBot', at('/admin'))).toBe(false);
  });
  it('prefers the longest match and Allow on ties', () => {
    const r = parseRobots('User-agent: *\nDisallow: /a\nAllow: /a/b\nDisallow: /c\nAllow: /c');
    expect(isAllowed(r, 'x', at('/a/z'))).toBe(false);
    expect(isAllowed(r, 'x', at('/a/b/c'))).toBe(true);
    expect(isAllowed(r, 'x', at('/c'))).toBe(true);
  });
  it('merges repeated groups and ignores an empty Disallow', () => {
    const r = parseRobots('User-agent: *\nDisallow: /x\nUser-Agent: *\nDisallow:');
    expect(isAllowed(r, 'x', at('/x'))).toBe(false);
    expect(isAllowed(r, 'x', at('/y'))).toBe(true);
  });
  it('separates parser-dependent results for groups holding only Crawl-delay', () => {
    const text = 'User-agent: ClaudeBot\nCrawl-delay: 10\n\nUser-agent: BadBot\nDisallow: /';
    expect(isAllowed(parseRobots(text), 'ClaudeBot', at('/'))).toBe(true);
    expect(isAllowed(parseRobots(text, true), 'ClaudeBot', at('/'))).toBe(false);
    expect(crawlDelay(parseRobots(text), 'ClaudeBot')).toBe(10);
  });
  it('matches wildcards and end anchors', () => {
    expect(pathMatches('/*.pdf$', '/a/b.pdf')).toBe(true);
    expect(pathMatches('/*.pdf$', '/a/b.pdf?x')).toBe(false);
    expect(pathMatches('/app/*/sso', '/app/1/sso/x')).toBe(true);
    expect(pathMatches('/a$', '/ab')).toBe(false);
    expect(pathMatches('/ab*b$', '/ab')).toBe(false);
  });
  it('stays fast on hostile patterns', () => {
    const start = Date.now();
    pathMatches(`/${'*a'.repeat(5000)}$`, `/${'a'.repeat(4999)}b`);
    expect(Date.now() - start).toBeLessThan(500);
  });
  it('reads Content-Signal', () => {
    expect(parseRobots('User-agent: *\nContent-Signal: search=yes, ai-train=no').contentSignals).toEqual({ search: 'yes', 'ai-train': 'no' });
  });
});

describe('address policy', () => {
  it.each(['127.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '198.18.0.1', '224.0.0.1', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '64:ff9b::7f00:1', '2002:7f00:1::', 'nonsense'])('refuses %s', (ip) => {
    expect(isAddressAllowed(ip)).toBe(false);
  });
  it('accepts public addresses', () => {
    expect(isAddressAllowed('1.1.1.1')).toBe(true);
    expect(isAddressAllowed('2606:4700:4700::1111')).toBe(true);
  });
  it('allowFakeIp opens only 198.18.0.0/15', () => {
    expect(isAddressAllowed('198.18.2.201', { allowFakeIp: true })).toBe(true);
    expect(isAddressAllowed('192.168.1.1', { allowFakeIp: true })).toBe(false);
  });
  it('refuses other schemes and credentials', () => {
    expect(() => normalizeTarget('file:///etc/passwd')).toThrow();
    expect(() => normalizeTarget('https://a:b@example.com')).toThrow();
    expect(normalizeTarget('example.com')).toBe('https://example.com/');
  });
});

describe('page analysis', () => {
  it('counts Latin words and CJK characters', () => {
    expect(countUnits('hello big world')).toBe(3);
    expect(countUnits('你好世界')).toBe(2);
  });
  it('detects client-rendered shells but not short static pages', () => {
    expect(analyzePage(response('<html><body><div id="root"></div><script src="/a.js"></script></body></html>')).shell).toBe('confirmed');
    expect(analyzePage(response('<html><body><p>Under construction</p></body></html>')).shell).toBeNull();
  });
  it('does not take a short page with a script for a shell', () => {
    const shell = (body: string) => analyzePage(response(`<html><body>${body}<script src="/s.js"></script></body></html>`)).shell;
    const nav = '<ul><li>Home</li><li>About us</li><li>Pricing</li><li>Contact</li><li>Sign in</li></ul>';
    const sentence = '<p>This domain is for use in documentation examples without needing permission.</p>';
    expect(shell(sentence)).toBeNull();
    expect(shell('<p>我们是一家位于新加坡的数字营销公司，欢迎来信联系。</p>')).toBeNull();
    expect(shell(nav)).toBe('suspected');
    expect(shell(`${sentence}<div id="main-view"></div>`)).toBe('suspected');
    expect(shell(`${sentence}<div id="root"></div>`)).toBe('confirmed');
    expect(shell('<p>You need to enable JavaScript to run this app.</p>')).toBe('confirmed');
    expect(shell('Loading…')).toBe('confirmed');
  });
  it('does not count script data as visible text', () => {
    const p = analyzePage(response(`<body><div id="__next"></div><script>window.x="${'word '.repeat(500)}"</script><script src="a.js"></script></body>`));
    expect(p.units).toBe(0);
    expect(p.shell).toBe('confirmed');
  });
  it('flags facts that exist only in JSON-LD', () => {
    const page = (text: string) => analyzePage(response(`<body><p>${text}</p><script type="application/ld+json">{"@type":"Offer","price":"49.00"}</script></body>`));
    expect(page('Contact us for a quote').jsonLd.hiddenFacts).toEqual(['price: 49.00']);
    expect(page('Only $49 today').jsonLd.hiddenFacts).toEqual([]);
  });
  it('reads noindex from the header', () => {
    expect(analyzePage(response('<p>x</p>', { headers: { 'x-robots-tag': 'noindex' } })).noindex).toBe(true);
  });
  it('pairs headings with their first paragraph', () => {
    expect(analyzePage(response('<main><h1>T</h1><h2>A</h2><p>one</p><p>two</p><h2>B</h2></main>')).sections).toEqual([{ heading: 'A', firstParagraph: 'one' }, { heading: 'B', firstParagraph: '' }]);
  });
  it('survives hostile markup in linear time', () => {
    const start = Date.now();
    for (const html of ['<div>'.repeat(2_900), '<h2>a</h2><div>b</div>'.repeat(20_000), '<p>hello world</p>'.repeat(50_000)]) analyzePage(response(html));
    expect(Date.now() - start).toBeLessThan(8000);
  }, 20_000);
  it('refuses extreme nesting before parsing', () => {
    const start = Date.now();
    expect(classify(response('<div>'.repeat(1_000_000)))).toBe('error');
    expect(classify(response('<div><p>x</p></div>'.repeat(20_000)))).toBe('ok');
    expect(Date.now() - start).toBeLessThan(2000);
  });
  it('separates adjacent blocks and drops navigation from main text', () => {
    const p = analyzePage(response(`<body><header>Top</header><nav>Menu</nav><div>One</div><div>Two</div><footer>End</footer></body>`));
    expect(p.bodyText).toBe('Top Menu One Two End');
    expect(p.text).toBe('One Two');
  });
  it('classifies challenges and refusals', () => {
    expect(classify(response('', { status: 403, headers: { 'cf-mitigated': 'challenge' } }))).toBe('challenge');
    expect(classify(response('<title>Just a moment...</title>'))).toBe('challenge');
    expect(classify(response('no', { status: 403 }))).toBe('blocked');
    expect(classify(response('', { status: 429 }))).toBe('rate_limited');
  });
  it('judges self-containment by length and dangling openings', () => {
    const body = 'gives shop owners a way to check which crawlers can read their pages before they spend money on anything else at all';
    expect(isSelfContained(`VisibleHound ${body}`)).toBe(true);
    expect(isSelfContained(`This ${body}`)).toBe(false);
    expect(isSelfContained('Too short')).toBe(false);
  });
});

describe('lists, weights and generators', () => {
  it('default weights sum to A50 / B40 / C10', () => {
    expect(Object.values(DEFAULT_WEIGHTS).reduce((a, b) => a + b)).toBe(100);
  });
  it('rejects unknown or negative weights', () => {
    expect(() => validateWeights({ nope: 1 })).toThrow();
    expect(() => validateWeights({ facts: -1 })).toThrow();
  });
  it('community data cannot change curated crawlers; a local override can', () => {
    const json: Record<string, object> = { GPTBot: { function: 'AI Search Crawlers' }, 'Evil\nUser-agent': { function: 'x' } };
    for (let i = 0; i < 12; i++) json[`Bot${i}`] = { function: 'AI Assistants', respect: 'Yes' };
    const community = parseCommunityList(json, '2027-01-02');
    expect(community.crawlers.some((c) => c.token.includes('\n'))).toBe(false);
    const list = mergeCrawlers(community, { crawlers: [{ token: 'Bot1', purpose: 'search', core: true }], remove: ['CCBot'] });
    expect(list.version).toBe('2027-01-02');
    expect(list.crawlers.find((c) => c.token === 'GPTBot')?.purpose).toBe('training');
    expect(list.crawlers.find((c) => c.token === 'Bot1')).toMatchObject({ purpose: 'search', core: true });
    expect(list.crawlers.some((c) => c.token === 'CCBot')).toBe(false);
  });
  it('builtin list carries the informational crawlers site owners name in robots.txt', () => {
    const byToken = new Map(BUILTIN.crawlers.map((c) => [c.token, c]));
    for (const token of ['ExaSearchBot', 'LinkupBot', 'Applebot', 'Baiduspider', 'AhrefsBot']) {
      expect(byToken.get(token), token).toMatchObject({ core: false });
    }
    // AhrefsBot is an SEO index crawler, not an AI answer engine: reported, but never as a search opt-out.
    expect(byToken.get('AhrefsBot')).toMatchObject({ vendor: 'Ahrefs', purpose: 'other', robotsApplies: 'yes' });
    // User-triggered fetchers stay out of the informational search list.
    expect(byToken.has('ExaUser')).toBe(false);
  });
  it('generated robots rules keep existing * restrictions and do what they say', () => {
    const existing = 'User-agent: *\nAllow: /\nDisallow: /admin/';
    const merged = parseRobots(`${existing}\n\n${robotsSnippet({ search: 'allow', training: 'block', user: 'allow' }, 'en', existing)}`);
    expect(isAllowed(merged, 'OAI-SearchBot', at('/'))).toBe(true);
    expect(isAllowed(merged, 'OAI-SearchBot', at('/admin/x'))).toBe(false);
    expect(isAllowed(merged, 'GPTBot', at('/'))).toBe(false);
  });
  it('parses sitemaps and samples deterministically', () => {
    expect(parseSitemap('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc> https://a/x </loc></url></urlset>')).toEqual({ kind: 'urlset', urls: ['https://a/x'] });
    expect(parseSitemap('<html></html>')).toBeNull();
    expect(parseSitemap('<sitemapindex><sitemap><loc><![CDATA[https://a/?x=1&y=2]]></loc></sitemap><sitemap><loc>https://a/?x=1&amp;y=2</loc></sitemap></sitemapindex>')).toEqual({ kind: 'index', urls: ['https://a/?x=1&y=2', 'https://a/?x=1&y=2'] });
    expect(sample([1, 2, 3, 4, 5, 6], 3)).toEqual([1, 3, 5]);
  });
});

describe('release', () => {
  it('uses one version number everywhere', async () => {
    const root = new URL('../../../', import.meta.url);
    const read = (path: string) => readFile(new URL(path, root), 'utf8');
    for (const dir of ['', 'apps/api/', 'apps/web/', 'packages/core/', 'packages/cli/']) expect(JSON.parse(await read(`${dir}package.json`)).version, dir || 'root').toBe(VERSION);
    for (const file of ['README.md', 'README.zh-CN.md', 'packages/cli/templates/github-action.yml']) expect(await read(file), file).toContain(`/releases/download/v${VERSION}/visiblehound-${VERSION}.tgz audit `);
    expect(await read('CHANGELOG.md')).toContain(`\n## ${VERSION} (`);
  });
});
