import { describe, expect, it } from 'vitest';
import { aiReferral, BUILTIN, cfWindows, cleanPath, CloudflareAnalytics, crawlerMatcher, Fetcher, ipVerifier, parseLogLine, parsePrefixes, referrerPlatform, type Crawler } from '../src/index.ts';

const UA = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.4; +https://openai.com/gptbot';
const line = (over: { pre?: string; req?: string; status?: number; ref?: string; ua?: string } = {}) =>
  `${over.pre ?? ''}1.2.3.4 - - [28/Dec/2026:23:30:00 -0200] "${over.req ?? 'GET /a?utm=1 HTTP/1.1'}" ${over.status ?? 200} 512 "${over.ref ?? '-'}" "${over.ua ?? UA}"`;

describe('log parsing', () => {
  it('reads combined lines in UTC and drops the query string', () => {
    expect(parseLogLine(line())).toEqual({ ip: '1.2.3.4', time: new Date('2026-12-29T01:30:00Z'), method: 'GET', path: '/a', status: 200, referer: '', userAgent: UA });
  });
  it('reads a leading virtual host, IPv6 and escaped quotes', () => {
    expect(parseLogLine(line({ pre: 'Shop.example:443 ' }))?.host).toBe('shop.example');
    expect(parseLogLine(line({ ua: 'a \\" b' }))?.userAgent).toBe('a \\" b');
    expect(parseLogLine(line().replace('1.2.3.4', '2001:db8::1'))?.ip).toBe('2001:db8::1');
  });
  it('reads Logpush JSON in seconds, nanoseconds and RFC 3339', () => {
    const base = { ClientIP: '1.1.1.1', ClientRequestHost: 'a.example', ClientRequestURI: '/x?y', EdgeResponseStatus: 403, ClientRequestUserAgent: UA, ClientRequestMethod: 'GET' };
    for (const t of [1798507800, 1798507800000000000, '2026-12-29T01:30:00Z']) {
      expect(parseLogLine(JSON.stringify({ ...base, EdgeStartTimestamp: t }))).toMatchObject({ path: '/x', status: 403, host: 'a.example', time: new Date('2026-12-29T01:30:00Z') });
    }
  });
  it('rejects junk quickly', () => {
    const start = Date.now();
    for (const s of ['', 'junk', '{bad', `${'a '.repeat(8000)}`, `1.2.3.4 - - [${'['.repeat(16000)}`, line({ req: '\\x16\\x03' })]) expect(parseLogLine(s)).toBeNull();
    expect(Date.now() - start).toBeLessThan(500);
  });
  it('normalises absolute request targets', () => {
    expect(cleanPath('http://evil.example/p?x')).toBe('/p');
    expect(cleanPath('?x')).toBe('/');
  });
});

describe('crawler matching', () => {
  const generic: Crawler[] = ['Code', 'Spider', 'Dot', 'ExampleBot'].map((token) => ({ token, vendor: '', purpose: 'other', robotsApplies: 'unknown', core: false }));
  const match = crawlerMatcher([...BUILTIN.crawlers, ...generic]);
  it('finds whole tokens only and prefers the longer one', () => {
    expect(match(UA)?.token).toBe('GPTBot');
    expect(match('Mozilla/5.0 (compatible; Claude-SearchBot/1.0)')?.token).toBe('Claude-SearchBot');
    expect(match('notGPTBotty/1.0')).toBeNull();
    expect(match('Mozilla/5.0 (compatible; Baiduspider-render/2.0; +http://www.baidu.com/search/spider.html)')?.token).toBe('Baiduspider');
    expect(match('Googlebot-Image/1.0')).toBeNull();
    expect(match('foo examplebot/2')?.token).toBe('ExampleBot');
  });
  it('ignores generic words and ordinary browsers', () => {
    expect(match('Visual Studio Code/1.9 Dot')).toBeNull();
    expect(match('Mozilla/5.0 (Macintosh) Chrome/140 Safari/537.36')).toBeNull();
  });
});

describe('referrals', () => {
  it('maps hosts and subdomains without matching look-alikes', () => {
    expect(referrerPlatform('www.perplexity.ai')).toBe('Perplexity');
    expect(referrerPlatform('notchatgpt.com')).toBeNull();
    expect(referrerPlatform('chatgpt.com.evil.example')).toBeNull();
  });
  it('counts successful page views only', () => {
    const at = (o: Parameters<typeof line>[0]) => aiReferral(parseLogLine(line({ ref: 'https://chatgpt.com/', ua: 'Mozilla/5.0', ...o }))!);
    expect(at({})).toBe('ChatGPT');
    expect(at({ req: 'GET /app.js HTTP/1.1' })).toBeNull();
    expect(at({ status: 404 })).toBeNull();
    expect(at({ ref: 'not a url' })).toBeNull();
  });
});

describe('address verification', () => {
  const verify = ipVerifier({ fetchedAt: '', lists: { 'openai-gptbot': ['132.196.86.0/24', '2001:db8::/32'] } });
  it('separates genuine, foreign and unverifiable', () => {
    expect(verify('GPTBot', '132.196.86.9')).toBe('yes');
    expect(verify('GPTBot', '::ffff:132.196.86.9')).toBe('yes');
    expect(verify('GPTBot', '2001:db8::5')).toBe('yes');
    expect(verify('GPTBot', '8.8.8.8')).toBe('no');
    expect(verify('Amazonbot', '8.8.8.8')).toBe('unknown');
    expect(verify('GPTBot', 'garbage')).toBe('unknown');
  });
  it('refuses empty or malformed lists', () => {
    expect(() => parsePrefixes({ prefixes: [{ ipv4Prefix: 'x' }] })).toThrow();
    expect(() => parsePrefixes('<html>')).toThrow();
  });
});

describe('Cloudflare', () => {
  const zone = 'a'.repeat(32);
  const fake = (body: unknown, status = 200) => ({ post: async () => ({ status, text: JSON.stringify(body) }) }) as unknown as Fetcher;
  it('never mistakes missing access for zero traffic', async () => {
    await expect(new CloudflareAnalytics(fake({ data: { viewer: { zones: [] } } }), 't', zone).capabilities()).rejects.toThrow(/not visible/);
    await expect(new CloudflareAnalytics(fake({ data: null, errors: [{ message: 'nope' }] }), 't', zone).capabilities()).rejects.toThrow('nope');
    expect(() => new CloudflareAnalytics(fake({}), 't', 'x"}')).toThrow();
  });
  it('splits time into UTC days inside the retention window', () => {
    const w = cfWindows(new Date('2026-12-29T10:20:00Z'), 5, { maxAgeMs: 2 * 86_400_000, maxDurationMs: 86_400_000 });
    expect(w.map((x) => [x.day, x.from.toISOString(), x.partial])).toEqual([
      ['2026-12-27', '2026-12-27T11:00:00.000Z', true], ['2026-12-28', '2026-12-28T00:00:00.000Z', false], ['2026-12-29', '2026-12-29T00:00:00.000Z', true],
    ]);
  });
});
