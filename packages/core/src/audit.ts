import { buildChecks, DEFAULT_WEIGHTS, type Evidence } from './checks.ts';
import { isStale, mergeCrawlers, type CrawlerList } from './crawlers.ts';
import type { DeepJudge } from './deep.ts';
import { assertUrlAllowed, Fetcher, type FetchPolicy, type FetchResult } from './fetcher.ts';
import { analyzePage, classify, countUnits, isHtml, sameSite, tooDeep, type PageFacts } from './page.ts';
import { crawlDelay, groupsFor, isAllowed, parseRobots, type Robots } from './robots.ts';
import { scoreChecks } from './score.ts';
import { loadSitemaps, sample } from './sitemap.ts';
import { l, type AuditReport, type CrawlerAccess, type L, type Probe, type Veto } from './types.ts';
import { BROWSER_UA, VERSION } from './version.ts';

export interface AuditOptions {
  maxPages?: number;
  crawlers?: CrawlerList;
  weights?: Record<string, number>;
  policy?: FetchPolicy;
  probe?: boolean;
  /** Read pages our own user agent is disallowed from. Only for sites the user owns. */
  ignoreRobots?: boolean;
  deep?: { judge: DeepJudge; pages?: number };
  onProgress?: (message: L) => void;
  /** Give up fetching after this long. The page sample shrinks to fit; an audit that cannot fit fails early. */
  maxDurationMs?: number;
}

/** The audit does not fit in `maxDurationMs`. There is no partial report: missing requests would read as findings. */
export class TimeLimitError extends Error {
  constructor(readonly text: L) { super(text.en); }
}

const MAX_CRAWL_MS = 5 * 60_000;
/** Google also ignores everything past 500 KiB. */
const MAX_ROBOTS_CHARS = 500 * 1024;

export function normalizeTarget(input: string): string {
  const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(input) ? input : `https://${input}`);
  assertUrlAllowed(url, { allowPrivate: true }); // scheme and credentials; addresses are checked at connect time
  url.hash = '';
  return url.href;
}

export function validateWeights(weights: Record<string, unknown>): Record<string, number> {
  for (const [id, value] of Object.entries(weights)) {
    if (!(id in DEFAULT_WEIGHTS)) throw new Error(`Unknown check in weights: ${id}`);
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error(`Weight for ${id} must be a number >= 0`);
  }
  return weights as Record<string, number>;
}

export async function audit(input: string, options: AuditOptions = {}): Promise<AuditReport> {
  const started = Date.now();
  const target = normalizeTarget(input);
  const fetcher = new Fetcher(options.policy);
  const say = (zh: string, en: string) => options.onProgress?.(l(zh, en));
  const timer = options.maxDurationMs === undefined ? undefined : setTimeout(() => fetcher.close(), options.maxDurationMs);
  try {
    return await run(target, started, fetcher, options, say);
  } finally {
    clearTimeout(timer);
    fetcher.close();
  }
}

async function run(target: string, started: number, fetcher: Fetcher, options: AuditOptions, say: (zh: string, en: string) => void): Promise<AuditReport> {
  const maxPages = Math.max(1, options.maxPages ?? 50);
  const list = options.crawlers ?? mergeCrawlers();
  const notes: L[] = [];
  const probes: Probe[] = [];
  const record = (agent: string, r: FetchResult) => {
    probes.push({ agent, url: r.url, status: r.status, outcome: classify(r), ...(r.error && { error: r.error }) });
    return r;
  };

  say('读取 robots.txt', 'Reading robots.txt');
  const robotsRes = await fetcher.get(new URL('/robots.txt', target).href);
  const limit = options.maxDurationMs ?? Infinity;
  const minutes = Math.round(limit / 6000) / 10;
  const inTime = () => { if (fetcher.closed) throw new TimeLimitError(l(`${minutes} 分钟内没有完成，已停止`, `Not finished within ${minutes} min, so it was stopped`)); };
  inTime();
  if (!robotsRes.status) throw new Error(robotsRes.error ?? 'No response');
  // A redirect such as example.com -> www.example.com moves the audit to the final host.
  const home0 = new URL(target);
  if (sameSite(robotsRes.finalUrl, target)) {
    const final = new URL(robotsRes.finalUrl);
    home0.protocol = final.protocol;
    home0.host = final.host;
  }
  const homeUrl = home0.href;
  const robotsHtml = robotsRes.status === 200 && /^\s*<(!doctype|html)/i.test(robotsRes.text);
  const state = robotsRes.status >= 500 || robotsRes.status === 429 ? 'unavailable' : robotsRes.status !== 200 ? 'missing' : robotsHtml ? 'html' : 'ok';
  const text = state === 'ok' ? robotsRes.text.slice(0, MAX_ROBOTS_CHARS) : '';
  const robots = parseRobots(text);
  const strict = parseRobots(text, true);
  const mayRead = (url: string) => options.ignoreRobots || isAllowed(robots, 'VisibleHound', url);

  const delay = crawlDelay(robots, 'VisibleHound');
  const host = new URL(homeUrl).host;
  if (delay) fetcher.setInterval(host, delay * 1000);
  const interval = Math.max((delay ?? 0) * 1000, fetcher.policy.minIntervalMs, 1);
  const agents = options.probe === false ? [] : list.crawlers.filter((c) => c.core && c.purpose === 'search' && c.userAgent);
  // Probes of the home page (and of one more page, if any are sampled) and one browser request.
  const probeCount = (extraPages: number) => (agents.length ? agents.length * (extraPages > 0 ? 2 : 1) + 1 : 0);
  /** Requests to this host that still fit; the first may have to wait for its turn. */
  const slots = () => Math.floor((limit - (Date.now() - started)) / interval);
  const mustFit = (requests: number) => {
    if (requests > slots()) throw new TimeLimitError(l(`对方要求每次请求间隔 ${interval / 1000} 秒，${minutes} 分钟内完不成，已跳过`, `It asks for ${interval / 1000} s between requests, which does not fit in ${minutes} min, so it was skipped`));
  };
  mustFit(3 + probeCount(0)); // home page, sitemap, llms.txt

  say('抓取首页', 'Fetching the home page');
  const pages: PageFacts[] = [];
  const failed: Evidence['failed'] = [];
  const accept = (r: FetchResult): PageFacts | null => {
    if (classify(r) === 'ok' && r.status === 200 && isHtml(r)) {
      const facts = analyzePage(r);
      pages.push(facts);
      return facts;
    }
    failed.push({ url: r.url, status: r.status, ...(r.error ? { error: r.error } : r.status === 200 && { error: !isHtml(r) ? 'not HTML' : tooDeep(r.text) ? 'nested too deeply to parse' : 'challenge page' }) });
    return null;
  };
  let home: PageFacts | null = null;
  if (mayRead(homeUrl)) home = accept(record('VisibleHound', await fetcher.get(homeUrl)));
  else notes.push(l('robots.txt 不允许本工具读取首页，已遵守。若这是你自己的站点，可加 --ignore-robots', 'robots.txt disallows this tool from the home page, so it was not read. If you own the site, use --ignore-robots'));

  say('读取 sitemap', 'Reading sitemaps');
  const [sitemap, llms, icon] = await Promise.all([
    loadSitemaps(fetcher, new URL(homeUrl).origin, robots.sitemaps, () => slots() > probeCount(1) + 4), // room for llms.txt, the icon, a page and a redirect
    fetcher.get(new URL('/llms.txt', homeUrl).href),
    home?.favicon ? null : fetcher.get(new URL('/favicon.ico', homeUrl).href),
  ]);

  const strip = (u: string) => u.replace(/\/$/, '');
  const pool = (sitemap.urls.length ? sitemap.urls : (home?.internalLinks ?? []))
    .filter((u) => strip(u) !== strip(homeUrl) && strip(u) !== strip(home?.url ?? '') && !/\.(pdf|jpe?g|png|gif|webp|svg|zip|mp4|xml|json|docx?|xlsx?)$/i.test(new URL(u).pathname));
  inTime();
  mustFit(probeCount(0));
  const pageCap = Math.max(1, Math.min(maxPages, Math.floor(MAX_CRAWL_MS / interval), slots() - probeCount(1))); // one request to spare
  if (pageCap < maxPages) {
    notes.push(delay ? l(`遵守 Crawl-delay: ${delay} 秒，抽样减为 ${pageCap} 页`, `Honouring Crawl-delay: ${delay} s, sample reduced to ${pageCap} page(s)`)
      : l(`为在时限内完成，抽样减为 ${pageCap} 页`, `Sample reduced to ${pageCap} page(s) to finish in time`));
  }
  const chosen = sample(pool.filter(mayRead), pageCap - 1);
  // A site that refuses its home page gets no page-by-page hammering.
  if (home) {
    say(`抽样 ${chosen.length} 个页面`, `Sampling ${chosen.length} pages`);
    let done = 0;
    await pooled(chosen, 3, async (url) => {
      accept(await fetcher.get(url));
      if (++done % 10 === 0) say(`已抓取 ${done}/${chosen.length} 页`, `Fetched ${done}/${chosen.length} pages`);
    });
    const order = new Map([homeUrl, ...chosen].map((u, i) => [strip(u), i]));
    pages.sort((a, b) => (order.get(strip(a.requested)) ?? 999) - (order.get(strip(b.requested)) ?? 999));
  }

  const sampled = [homeUrl, ...chosen];
  // Most crawlers share the * group, so evaluate each set of groups once.
  const memo = new Map<Robots, Map<string, boolean[]>>([[robots, new Map()], [strict, new Map()]]);
  const verdicts = (rules: Robots, token: string): boolean[] => {
    const key = groupsFor(rules, token).map((g) => rules.groups.indexOf(g)).join();
    const cache = memo.get(rules)!;
    let v = cache.get(key);
    if (!v) cache.set(key, (v = sampled.map((u) => isAllowed(rules, token, u))));
    return v;
  };
  const crawlers = list.crawlers.map((c): CrawlerAccess => {
    const lenient = verdicts(robots, c.token);
    const rfc = verdicts(strict, c.token);
    const access = state === 'unavailable' ? 'unknown'
      : lenient[0] !== rfc[0] ? 'ambiguous'
        : !lenient[0] ? 'blocked'
          : lenient.includes(false) ? 'partial' : 'allowed';
    return { token: c.token, vendor: c.vendor, purpose: c.purpose, core: c.core, robotsApplies: c.robotsApplies, access };
  });

  if (options.probe !== false) {
    say('以搜索爬虫 UA 实抓', 'Fetching with search crawler user agents');
    const probeUrls = [homeUrl, ...(home ? chosen.slice(0, 1) : [])];
    const jobs = agents
      .flatMap((c) => probeUrls.filter((u) => isAllowed(robots, c.token, u)).map((url) => ({ c, url })));
    await pooled(jobs, 3, async ({ c, url }) => {
      const r = record(c.token, await fetcher.get(url, c.userAgent));
      // Our own agent may be refused where search crawlers are welcome: use the page they were shown.
      if (!home && mayRead(homeUrl) && url === homeUrl && classify(r) === 'ok' && r.status === 200 && isHtml(r)) {
        home = accept(r);
        notes.push(l(`本工具的 UA 被拒，首页内容取自 ${c.token} UA 的响应；未抽样其他页面`, `This tool's user agent was refused; home page content comes from the ${c.token} response and no other pages were sampled`));
      }
    });
    if (jobs.length && mayRead(homeUrl)) record('browser', await fetcher.get(homeUrl, BROWSER_UA));
    const rank = new Map(list.crawlers.map((c, i) => [c.token, i]));
    probes.sort((a, b) => (rank.get(a.agent) ?? -1) - (rank.get(b.agent) ?? -1));
  }

  inTime();
  const ev: Evidence = {
    origin: home?.url ?? homeUrl, home, pages, failed, crawlers, probes, probesSkipped: options.probe === false, sitemap, llms,
    favicon: !!home?.favicon || (icon?.status === 200 && !isHtml(icon)),
    robots: { state, status: robotsRes.status, contentSignals: robots.contentSignals, ruleLines: robots.ruleLines },
  };

  if (options.deep) {
    const candidates = pages.filter((p) => !p.shell && countUnits(p.text) >= 50);
    const picked = sample(candidates, options.deep.pages ?? 5);
    if (picked.length) {
      say(`LLM 深度判定 ${picked.length} 页`, `Deep judgement of ${picked.length} page(s)`);
      const deep = await options.deep.judge(picked);
      for (const e of deep.errors) notes.push(l(`深度判定失败：${e}`, `Deep judgement failed: ${e}`));
      if (deep.judgements.length) ev.deep = deep;
      else notes.push(l('深度判定没有可用结果，B 组改用规则版', 'Deep judgement gave no usable result; group B uses the rule-based tier'));
    } else notes.push(l('没有正文足够的页面可供深度判定', 'No page had enough text for deep judgement'));
  }

  const checks = buildChecks(ev, options.weights);
  const { groups, total } = scoreChecks(checks);
  if (total === null) notes.push(l('页面正文没有读到，因此不给总分', 'Page content could not be read, so no total score is given'));
  const stale = isStale(list);
  if (stale) notes.push(l(`爬虫名单版本 ${list.version} 已超过 90 天，请运行 visiblehound crawlers update`, `Crawler list ${list.version} is over 90 days old; run visiblehound crawlers update`));

  return {
    schemaVersion: 1, tool: { name: 'visiblehound', version: VERSION }, target, finalUrl: home?.url ?? homeUrl,
    startedAt: new Date(started).toISOString(), durationMs: Date.now() - started,
    total, groups, customWeights: !!options.weights && Object.keys(options.weights).length > 0,
    contentTier: ev.deep ? 'deep' : 'rules',
    ...(ev.deep && { deep: { model: ev.deep.model, pages: ev.deep.judgements.length, inputTokens: ev.deep.inputTokens, outputTokens: ev.deep.outputTokens } }),
    vetoes: findVetoes(ev), checks, crawlers, crawlerList: { version: list.version, source: list.source, stale }, probes,
    pages: [
      ...pages.map((p) => ({ url: p.url, status: p.status, title: p.title, units: p.units, shell: !!p.shell, noindex: p.noindex })),
      ...failed.map((f) => ({ url: f.url, status: f.status, title: '', units: 0, shell: false, noindex: false, ...(f.error && { error: f.error }) })),
    ],
    notes,
  };
}

function findVetoes(ev: Evidence): Veto[] {
  const out: Veto[] = [];
  const blocked = ev.crawlers.filter((c) => c.core && c.purpose === 'search' && c.access === 'blocked').map((c) => c.token);
  if (blocked.length) out.push({ id: 'search-crawler-blocked', confidence: 'confirmed', message: l(`robots.txt 封锁了搜索类爬虫：${blocked.join(', ')}`, `robots.txt blocks search crawlers: ${blocked.join(', ')}`) });
  if (ev.robots.state === 'unavailable') out.push({ id: 'robots-unavailable', confidence: 'confirmed', message: l(`robots.txt 返回 ${ev.robots.status}，爬虫可能视为全站禁止`, `robots.txt returns ${ev.robots.status}; crawlers may treat the whole site as disallowed`) });

  const denied = [...new Set(ev.probes.filter((p) => p.agent !== 'browser' && p.agent !== 'VisibleHound' && ['blocked', 'challenge'].includes(p.outcome)).map((p) => p.agent))];
  if (denied.length) {
    const browser = ev.probes.find((p) => p.agent === 'browser');
    const own = ev.probes.find((p) => p.agent === 'VisibleHound');
    const everyone = browser && browser.outcome !== 'ok' && own?.outcome !== 'ok';
    out.push({
      id: 'waf-block', confidence: 'suspected',
      message: everyone
        ? l(`WAF 对本机的所有请求（含浏览器 UA）都拦截或挑战，涉及 ${denied.join(', ')}。真爬虫是否放行，需查 WAF 日志`, `The WAF blocks or challenges every request from this machine, browser user agent included (${denied.join(', ')}). Check WAF logs to see whether real crawlers get through`)
        : browser && browser.outcome !== 'ok'
          ? l(`WAF 对这些 UA 返回拦截或挑战：${denied.join(', ')}；普通浏览器 UA 也被挑战，但另一些 UA 能通过，说明它在按请求特征判断。真爬虫是否放行，需查 WAF 日志`, `The WAF refuses these user agents: ${denied.join(', ')}. It also challenges a plain browser user agent while letting others through, so it is judging request traits. Check WAF logs to see whether real crawlers get through`)
          : l(`浏览器 UA 正常，但这些爬虫 UA 被拦：${denied.join(', ')}。可能是封锁爬虫，也可能只是识破了伪装`, `Browser user agents work but these crawler user agents are refused: ${denied.join(', ')}. Either crawlers are blocked or the WAF spotted the imitation`),
    });
  }
  if (ev.home?.shell === 'suspected') out.push({ id: 'client-rendered', confidence: 'suspected', message: l('首页原始 HTML 的正文很少，可能依赖脚本渲染。请查看网页源代码，确认主要内容是否在其中', 'The home page has very little text in raw HTML and may rely on scripts to render. View the page source to check that the main content is there') });
  else if (ev.home?.shell) out.push({ id: 'client-rendered', confidence: 'confirmed', message: l('首页是纯客户端渲染，原始 HTML 没有正文，多数 AI 爬虫看到的是空白页', 'The home page is client-rendered with no text in raw HTML, so most AI crawlers see a blank page') });
  if (ev.home?.noindex && ev.pages.every((p) => p.noindex)) out.push({ id: 'site-noindex', confidence: 'confirmed', message: l(`读取的 ${ev.pages.length} 页全部设置了 noindex`, `All ${ev.pages.length} pages read are set to noindex`) });
  return out;
}

async function pooled<T>(items: T[], size: number, fn: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  await Promise.all(Array.from({ length: size }, async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await fn(item);
  }));
}
