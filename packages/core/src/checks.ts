import { factDensity, questionShare, selfContainedShare } from './content.ts';
import type { DeepResult } from './deep.ts';
import type { FetchResult } from './fetcher.ts';
import type { PageFacts } from './page.ts';
import { countUnits, sameSite } from './page.ts';
import type { SitemapResult } from './sitemap.ts';
import { l, type Check, type CrawlerAccess, type L, type Probe, type Status } from './types.ts';

/** Initial weights: A 50, B 40, C 10. Any change must be recorded in CHANGELOG.md. */
export const DEFAULT_WEIGHTS: Record<string, number> = {
  'robots-search': 12, 'live-access': 10, 'server-rendered': 14, sitemap: 5, indexable: 5, delivery: 4,
  'question-headings': 10, 'self-contained': 10, facts: 10, freshness: 4, 'seo-basics': 6,
  'structured-data': 4, 'social-cards': 3, 'html-basics': 3,
  'llms-txt': 0, 'robots-other': 0, 'content-signals': 0,
};

export interface Evidence {
  origin: string;
  home: PageFacts | null;
  /** Successfully read pages, home included. */
  pages: PageFacts[];
  /** Pages that answered with an error status. */
  failed: { url: string; status: number; error?: string }[];
  robots: { state: 'ok' | 'missing' | 'unavailable' | 'html'; status: number; contentSignals: Record<string, string>; ruleLines: number };
  crawlers: CrawlerAccess[];
  probes: Probe[];
  probesSkipped: boolean;
  sitemap: SitemapResult;
  llms: FetchResult;
  favicon: boolean;
  deep?: DeepResult;
}

const pct = (n: number) => `${Math.round(n * 100)}%`;
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const grade = (s: number): Status => (s >= 0.8 ? 'pass' : s >= 0.4 ? 'warn' : 'fail');
const urls = (pages: { url: string }[], n = 5): L[] => pages.slice(0, n).map((p) => l(p.url, p.url));

export function buildChecks(ev: Evidence, weights: Record<string, number> = {}): Check[] {
  const w = { ...DEFAULT_WEIGHTS, ...weights };
  const checks: Check[] = [];
  const add = (c: Omit<Check, 'weight' | 'details'> & { details?: L[] }) => checks.push({ details: [], ...c, weight: w[c.id] ?? 0 });
  const { pages, home } = ev;
  const unreadable = l('页面读不到，无法判定', 'Pages could not be read, so this cannot be judged');

  // --- A. Crawlability ---
  const search = ev.crawlers.filter((c) => c.core && c.purpose === 'search');
  const points = { allowed: 1, partial: 0.7, ambiguous: 0.5, blocked: 0, unknown: 0 };
  const names = (list: CrawlerAccess[]) => list.map((c) => c.token).join(', ');
  const not = search.filter((c) => c.access !== 'allowed');
  const robotsScore = ev.robots.state === 'unavailable' || !search.length ? null : mean(search.map((c) => points[c.access]));
  add({
    id: 'robots-search', group: 'A', evidence: 'strong', title: l('robots.txt 对 AI 搜索爬虫的放行', 'robots.txt access for AI search crawlers'),
    score: robotsScore,
    status: robotsScore === null ? 'unknown' : search.some((c) => c.access === 'blocked') ? 'fail' : robotsScore === 1 ? 'pass' : 'warn',
    summary: robotsScore === null
      ? l(`robots.txt 无法读取（HTTP ${ev.robots.status || '无响应'}）；按 RFC 9309，5xx 会被爬虫当作全站禁止`, `robots.txt is unavailable (HTTP ${ev.robots.status || 'no response'}); under RFC 9309 crawlers treat a 5xx as a full disallow`)
      : not.length
        ? l(`未完全放行：${names(not)}`, `Not fully allowed: ${names(not)}`)
        : l(`${search.length} 个计分的搜索类爬虫全部放行${ev.robots.state !== 'ok' ? '（没有有效的 robots.txt，默认放行）' : ''}`, `All ${search.length} scored search crawlers allowed${ev.robots.state !== 'ok' ? ' (no valid robots.txt, so allowed by default)' : ''}`),
    details: [
      ...not.map((c) => ({
        blocked: l(`${c.token}（${c.vendor}）：首页被禁止，等于退出该引擎的回答`, `${c.token} (${c.vendor}): home page disallowed, which opts out of that engine's answers`),
        partial: l(`${c.token}：部分抽样页被禁止`, `${c.token}: some sampled pages are disallowed`),
        ambiguous: l(`${c.token}：结论取决于解析器。它的 User-agent 组只有 Crawl-delay，按 RFC 9309 会与下一组合并而被禁止`, `${c.token}: depends on the parser. Its User-agent group holds only Crawl-delay, so under RFC 9309 it merges with the next group and is disallowed`),
        unknown: l(`${c.token}：未知`, `${c.token}: unknown`),
        allowed: l('', ''),
      })[c.access]),
      ...(ev.robots.state === 'html' ? [l('/robots.txt 返回的是 HTML 页面，不是 robots 文件', '/robots.txt returns an HTML page, not a robots file')] : []),
    ],
    fix: not.length ? l('用 `visiblehound fix robots <域名>` 生成放行片段；只有 Crawl-delay 的组，请把 `*` 组的路径规则复制进去（`Disallow: /` 除外；没有可复制的就写一行空的 `Disallow:`）。不要只补 `Allow: /`：具名组不继承 `*` 组，那样会放开 `*` 组禁止的路径', 'Generate an allow block with `visiblehound fix robots <domain>`; in any group that only has Crawl-delay, copy in the path rules of the `*` group (except `Disallow: /`; if there are none to copy, add an empty `Disallow:`). Do not just add `Allow: /`: a named group does not inherit from `*`, so that would open the paths `*` disallows') : undefined,
  });

  // Everything robots-search does not score. Search crawlers go first so that the cut-off below never hides them.
  const rest = ev.crawlers.filter((c) => !(c.core && c.purpose === 'search'));
  const minorSearch = rest.filter((c) => c.purpose === 'search' && c.access === 'blocked');
  const others = [...minorSearch, ...rest.filter((c) => c.purpose !== 'search' && c.access === 'blocked')];
  const unsure = rest.filter((c) => (c.core || c.purpose === 'search') && c.access === 'ambiguous');
  add({
    id: 'robots-other', group: 'A', evidence: 'strong', title: l('其他 AI 爬虫（不计分）', 'Other AI crawlers (not scored)'), score: null,
    status: ev.robots.state === 'unavailable' ? 'unknown' : minorSearch.length ? 'warn' : 'info',
    summary: ev.robots.state === 'unavailable' ? l('robots.txt 无法读取，无法判定', 'robots.txt is unavailable, so this cannot be judged') : others.length ? l(`已封锁 ${others.length} 个：${names(others.slice(0, 12))}${others.length > 12 ? '…' : ''}`, `${others.length} blocked: ${names(others.slice(0, 12))}${others.length > 12 ? '…' : ''}`) : l('均未封锁', 'None blocked'),
    details: [
      ...(minorSearch.length ? [l(`其中搜索类 ${minorSearch.length} 个：${names(minorSearch)}。封锁等于退出这些引擎的回答；如非有意，请删除或修改 robots.txt 中对应的规则`, `Search crawlers among them (${minorSearch.length}): ${names(minorSearch)}. Blocking opts out of those engines' answers; if that is not intended, remove or change the matching robots.txt rules`)] : []),
      ...(unsure.length ? [l(`结论取决于解析器：${names(unsure)}。它们的组只有 Crawl-delay，按 RFC 9309 会与下一组合并而被禁止`, `Parser-dependent: ${names(unsure)}. Their groups hold only Crawl-delay, so under RFC 9309 they merge with the next group and are disallowed`)] : []),
      l('封锁训练类爬虫不影响 AI 搜索可见度，是正当选择，不扣分', 'Blocking training crawlers does not affect AI search visibility; it is a legitimate choice and costs no points'),
      l('OpenAI、Perplexity、Meta、Amazon 声明用户触发的抓取可能不受 robots.txt 约束；Anthropic 声明遵守', 'OpenAI, Perplexity, Meta and Amazon say user-triggered fetches may not follow robots.txt; Anthropic says it does'),
    ],
  });

  const signals = Object.entries(ev.robots.contentSignals);
  if (signals.length) {
    const input = ev.robots.contentSignals['ai-input'] === 'no' || ev.robots.contentSignals['search'] === 'no';
    add({
      id: 'content-signals', group: 'A', evidence: 'hygiene', title: l('Content-Signal 声明', 'Content-Signal declarations'), score: null, status: input ? 'warn' : 'info',
      summary: l(signals.map(([k, v]) => `${k}=${v}`).join(', '), signals.map(([k, v]) => `${k}=${v}`).join(', ')),
      details: [input ? l('声明不允许用于搜索或 AI 回答，遵守该信号的引擎不会引用本站', 'Declares no use for search or AI answers; engines honouring it will not cite this site') : l('这是权利声明，不会阻止抓取', 'This is a rights declaration; it does not block crawling')],
    });
  }

  const botProbes = ev.probes.filter((p) => p.agent !== 'browser' && p.agent !== 'VisibleHound');
  const bad = botProbes.filter((p) => p.outcome !== 'ok');
  const denied = bad.filter((p) => p.outcome !== 'error');
  const liveScore = botProbes.length ? 1 - bad.length / botProbes.length : null;
  add({
    id: 'live-access', group: 'A', evidence: 'strong', title: l('以爬虫 UA 实抓', 'Live fetches with crawler user agents'), score: liveScore,
    status: liveScore === null ? 'unknown' : bad.length ? (liveScore < 0.5 ? 'fail' : 'warn') : 'pass',
    summary: liveScore === null
      ? ev.probesSkipped ? l('已跳过', 'Skipped') : l('robots.txt 未放行任何可实抓的搜索爬虫，未实抓', 'robots.txt allows none of the search crawlers we can imitate, so none were tried')
      : bad.length ? l(`${botProbes.length} 次实抓中 ${bad.length} 次未成功`, `${bad.length} of ${botProbes.length} fetches failed`) : l(`${botProbes.length} 次实抓全部成功`, `All ${botProbes.length} fetches succeeded`),
    details: [
      ...bad.slice(0, 12).map((p) => l(`${p.agent} → ${p.status || p.error}（${p.outcome}） ${p.url}`, `${p.agent} → ${p.status || p.error} (${p.outcome}) ${p.url}`)),
      ...(denied.length ? [l('口径：我们只能模仿 UA，不能模仿官方 IP。按 IP 验真的 WAF 可能放行真爬虫，请到 WAF 或访问日志中核实', 'Caveat: we can imitate the user agent but not the vendor IP. A WAF that verifies IPs may still let the real crawler in; confirm in your WAF or access logs')] : []),
    ],
    fix: denied.length ? l('在 WAF/CDN 的机器人规则中放行已验证的 AI 搜索爬虫（按各家公布的 IP 段，不要只按 UA）', 'Allow verified AI search crawlers in your WAF/CDN bot rules (by published IP ranges, not user agent alone)') : undefined,
  });

  const shells = pages.filter((p) => p.shell);
  const ssr = pages.length ? 1 - shells.length / pages.length : null;
  add({
    id: 'server-rendered', group: 'A', evidence: 'strong', title: l('服务端渲染：原始 HTML 含正文', 'Server-side rendering: content in raw HTML'), score: ssr,
    status: ssr === null ? 'unknown' : ssr === 1 ? 'pass' : ssr >= 0.8 ? 'warn' : 'fail',
    summary: ssr === null ? unreadable : shells.length ? l(`${pages.length} 页中 ${shells.length} 页的原始 HTML 几乎没有正文`, `${shells.length} of ${pages.length} pages have almost no text in raw HTML`) : l(`${pages.length} 页的正文都在原始 HTML 中（首页约 ${home?.units ?? 0} 词）`, `All ${pages.length} pages carry text in raw HTML (home page: about ${home?.units ?? 0} words)`),
    details: urls(shells),
    fix: shells.length ? l('改用 SSR、SSG 或预渲染：GPTBot、ClaudeBot、PerplexityBot 等不执行 JavaScript', 'Use SSR, SSG or prerendering: GPTBot, ClaudeBot, PerplexityBot and others do not run JavaScript') : undefined,
  });

  const attempted = pages.length + ev.failed.length;
  const reach = attempted ? pages.length / attempted : 0;
  const sm = ev.sitemap;
  const smBlocked = !sm.found.length && !home;
  const smUnread = !!sm.cutShort && !sm.urls.length;
  const smScore = smBlocked || smUnread ? null : !sm.found.length ? 0 : !sm.urls.length ? 0.4 : 0.6 + 0.4 * reach - (sm.errors.length ? 0.1 : 0);
  add({
    id: 'sitemap', group: 'A', evidence: 'strong', title: l('sitemap 可用', 'Usable sitemap'), score: smScore, status: smScore === null ? 'unknown' : sm.errors.length && smScore >= 0.8 ? 'warn' : grade(smScore),
    summary: smBlocked ? unreadable : smUnread ? l('时间不够，没有读完 sitemap，无法判断', 'Not enough time to read the sitemaps, so this was not judged') : !sm.found.length ? l('没有找到可解析的 sitemap', 'No parsable sitemap found') : l(`${sm.found.length} 个文件，${sm.urls.length} 个本站 URL，抽样 ${attempted} 页中 ${pages.length} 页可读`, `${sm.found.length} file(s), ${sm.urls.length} same-site URLs; ${pages.length} of ${attempted} sampled pages readable`),
    details: [...sm.errors.slice(0, 5).map((e) => l(e, e)), ...ev.failed.slice(0, 5).map((f) => l(`${f.url} → ${f.status || f.error}`, `${f.url} → ${f.status || f.error}`))],
    fix: smScore !== null && (smScore < 0.8 || sm.errors.length) ? l('提供 /sitemap.xml 并在 robots.txt 中用 Sitemap: 声明；移除失效的 URL 与 sitemap 声明', 'Serve /sitemap.xml, declare it with Sitemap: in robots.txt, and drop dead URLs and sitemap entries') : undefined,
  });

  const issues = pages.flatMap((p): L[] => {
    if (p.noindex) return [l(`noindex：${p.url}`, `noindex: ${p.url}`)];
    if (p.canonical && !sameSite(p.canonical, p.url)) return [l(`canonical 指向其他站点（${p.canonical}）：${p.url}`, `canonical points to another site (${p.canonical}): ${p.url}`)];
    if (p.redirects > 1) return [l(`${p.redirects} 次重定向：${p.url}`, `${p.redirects} redirects: ${p.url}`)];
    return [];
  });
  const idx = pages.length ? 1 - issues.length / pages.length : null;
  add({
    id: 'indexable', group: 'A', evidence: 'strong', title: l('页面可索引', 'Pages are indexable'), score: idx, status: idx === null ? 'unknown' : issues.length ? grade(Math.min(idx, 0.79)) : 'pass',
    summary: idx === null ? unreadable : issues.length ? l(`${pages.length} 页中 ${issues.length} 页有问题`, `${issues.length} of ${pages.length} pages have issues`) : l('没有 noindex、跨站 canonical 或过长的重定向链', 'No noindex, cross-site canonical or long redirect chains'),
    details: issues.slice(0, 8), fix: issues.length ? l('移除误设的 noindex，修正 canonical，把重定向压缩为一跳', 'Remove unintended noindex, correct canonicals, collapse redirects to one hop') : undefined,
  });

  const https = ev.origin.startsWith('https:');
  const ttfb = [...pages.map((p) => p.ttfbMs)].sort((a, b) => a - b)[Math.floor(pages.length / 2)] ?? 0;
  const heavy = pages.filter((p) => p.bytes > 1_000_000);
  const del = pages.length ? (https ? 0.5 : 0) + (ttfb < 1500 ? 0.25 : ttfb < 4000 ? 0.12 : 0) + 0.25 * (1 - heavy.length / pages.length) : null;
  add({
    id: 'delivery', group: 'A', evidence: 'hygiene', title: l('HTTPS、响应时间与体积', 'HTTPS, response time and size'), score: del, status: del === null ? 'unknown' : grade(del),
    summary: del === null ? unreadable : l(`${https ? 'HTTPS' : '未使用 HTTPS'}；首字节中位数 ${ttfb} ms（从本机测得）；${heavy.length} 页 HTML 超过 1 MB`, `${https ? 'HTTPS' : 'No HTTPS'}; median time to first byte ${ttfb} ms (measured from this machine); ${heavy.length} page(s) over 1 MB of HTML`),
    fix: del !== null && del < 0.8 ? l('启用 HTTPS、开启缓存、减小 HTML 体积', 'Enable HTTPS, add caching, shrink the HTML') : undefined,
  });

  // --- B. Citable content ---
  const readable = pages.filter((p) => !p.shell && countUnits(p.text) >= 50);
  const contentScore = (fn: (p: PageFacts) => number): number | null => (!pages.length ? null : readable.length ? mean(readable.map(fn)) : 0);
  const none = pages.length ? l('抽样页都没有足够正文', 'No sampled page has enough text') : unreadable;
  const js = ev.deep?.judgements ?? [];
  const content = (id: string, title: L, key: 'headings' | 'selfContained' | 'facts', rule: number | null, ruleSummary: () => L, fix: L) => {
    const score = js.length ? mean(js.map((j) => j[key].score)) : rule;
    add({
      id, group: 'B', evidence: 'medium', title, score, status: score === null ? 'unknown' : grade(score),
      summary: js.length ? l(`LLM 深度判定，${js.length} 页平均 ${pct(score!)}`, `LLM deep judgement, average ${pct(score!)} over ${js.length} pages`) : readable.length ? ruleSummary() : none,
      details: js.map((j) => l(`${j.url}：${j[key].zh}${j.truncated ? '（正文过长，仅评估前段）' : ''}`, `${j.url}: ${j[key].en}${j.truncated ? ' (long page, only the first part was judged)' : ''}`)),
      fix: score !== null && score < 0.8 ? fix : undefined,
    });
  };
  const q = mean(readable.map(questionShare));
  content('question-headings', l('标题贴近用户提问', 'Headings match user questions'), 'headings', contentScore((p) => Math.min(1, questionShare(p) / 0.3)),
    () => l(`平均 ${pct(q)} 的标题使用提问措辞（规则版代理指标，30% 即满分）`, `${pct(q)} of headings use question wording on average (rule-based proxy; 30% earns full marks)`),
    l('在说明性页面用读者真正会问的话写小标题；不必改成 FAQ 形式', 'On explanatory pages, phrase headings the way readers ask; an FAQ format is not required'));
  const s = mean(readable.map(selfContainedShare));
  content('self-contained', l('每节首段自包含', 'Self-contained opening paragraphs'), 'selfContained', contentScore(selfContainedShare),
    () => l(`平均 ${pct(s)} 的小节首段长度适中且不以指代词开头（规则版代理指标）`, `${pct(s)} of section openings have a quotable length and no dangling pronoun (rule-based proxy)`),
    l('每节第一段直接回答标题，脱离上下文也能读懂（约 20–160 词）', 'Open each section with a direct answer that stands alone (roughly 20–160 words)'));
  const d = mean(readable.map(factDensity));
  content('facts', l('具体、可核验的事实', 'Specific, verifiable facts'), 'facts', contentScore((p) => 0.7 * Math.min(1, factDensity(p) / 3) + (p.externalLinks ? 0.3 : 0)),
    () => l(`每百词约 ${d.toFixed(1)} 个数字、日期或作品名；${readable.filter((p) => p.externalLinks).length}/${readable.length} 页有站外出处链接（规则版代理指标）`, `About ${d.toFixed(1)} figures, dates or titles per 100 words; ${readable.filter((p) => p.externalLinks).length}/${readable.length} pages link to outside sources (rule-based proxy)`),
    l('补充真实的数字、日期、名称和出处。不要编造；提升幅度也没有可靠承诺', 'Add real figures, dates, names and sources. Never invent them, and expect no guaranteed uplift'));

  const dated = readable.filter((p) => p.date === 'visible');
  const fresh = contentScore((p) => (p.date === 'visible' ? 1 : p.date === 'metadata' ? 0.5 : 0));
  add({
    id: 'freshness', group: 'B', evidence: 'medium', title: l('可见的发布或更新日期', 'Visible publish or update dates'), score: fresh, status: fresh === null ? 'unknown' : grade(fresh),
    summary: readable.length ? l(`${readable.length} 页中 ${dated.length} 页正文可见日期`, `${dated.length} of ${readable.length} pages show a date`) : none,
    fix: fresh !== null && fresh < 0.8 ? l('在文章和产品页显示真实的更新日期', 'Show a real last-updated date on articles and product pages') : undefined,
  });

  const titles = new Map<string, number>();
  for (const p of readable) titles.set(p.title, (titles.get(p.title) ?? 0) + 1);
  const basics = (p: PageFacts) => [p.title.length > 0 && titles.get(p.title) === 1, p.description.length > 0, p.h1.length === 1, p.internalLinks.length >= 3];
  const seo = contentScore((p) => basics(p).filter(Boolean).length / 4);
  const lack = (i: number) => readable.filter((p) => !basics(p)[i]).length;
  add({
    id: 'seo-basics', group: 'B', evidence: 'medium', title: l('传统 SEO 地基', 'SEO foundations'), score: seo, status: seo === null ? 'unknown' : grade(seo),
    summary: readable.length ? l(`标题缺失或重复 ${lack(0)} 页；缺描述 ${lack(1)} 页；H1 不是恰好一个 ${lack(2)} 页；内链不足 ${lack(3)} 页`, `Missing or duplicate title: ${lack(0)}; no description: ${lack(1)}; not exactly one H1: ${lack(2)}; few internal links: ${lack(3)}`) : none,
    details: readable.filter((p) => basics(p).includes(false)).slice(0, 5).map((p) => l(p.url, p.url)),
    fix: seo !== null && seo < 0.8 ? l('先赢检索：为每页写唯一标题与描述，保留一个 H1，补足内链', 'Win retrieval first: unique title and description, one H1 and internal links on every page') : undefined,
  });

  // --- C. Hygiene ---
  const types = [...new Set(pages.flatMap((p) => p.jsonLd.types))];
  const broken = pages.filter((p) => p.jsonLd.errors);
  const hidden = pages.filter((p) => p.jsonLd.hiddenFacts.length);
  const schema = pages.length ? 1 - new Set([...broken, ...hidden]).size / pages.length : null;
  add({
    id: 'structured-data', group: 'C', evidence: 'hygiene', title: l('Schema.org 结构化数据', 'Schema.org structured data'), score: schema,
    status: schema === null ? 'unknown' : schema < 1 ? 'warn' : types.length ? 'pass' : 'info',
    summary: schema === null ? unreadable : broken.length || hidden.length ? l(`${broken.length} 页 JSON-LD 无法解析；${hidden.length} 页的关键事实只在 JSON-LD 中`, `${broken.length} page(s) with invalid JSON-LD; ${hidden.length} with key facts only in JSON-LD`) : types.length ? l(`类型：${types.slice(0, 10).join(', ')}`, `Types: ${types.slice(0, 10).join(', ')}`) : l('没有结构化数据（不扣分）', 'None present (no points deducted)'),
    details: [
      ...hidden.slice(0, 5).map((p) => l(`${p.url}：正文中找不到 ${p.jsonLd.hiddenFacts.slice(0, 3).join('；')}`, `${p.url}: not found in visible text: ${p.jsonLd.hiddenFacts.slice(0, 3).join('; ')}`)),
      l('Google 称生成式 AI 搜索不需要结构化数据，对照研究也未测出引用提升；价值在富结果与实体消歧', 'Google says generative AI search does not need structured data and controlled studies found no citation uplift; its value is rich results and entity disambiguation'),
    ],
    fix: schema !== null && schema < 1 ? l('修复 JSON-LD 语法，并把价格、电话等关键事实写进可见正文', 'Fix the JSON-LD syntax and put key facts such as price and phone in visible text') : undefined,
  });

  const og = pages.length ? mean(pages.map((p) => +p.openGraph)) : null;
  add({
    id: 'social-cards', group: 'C', evidence: 'hygiene', title: l('Open Graph 社交卡片', 'Open Graph cards'), score: og, status: og === null ? 'unknown' : grade(og),
    summary: og === null ? unreadable : l(`${pct(og)} 的页面具备`, `Present on ${pct(og)} of pages`),
    fix: og !== null && og < 0.8 ? l('补充 og:title 以及 og:image 或 og:description', 'Add og:title plus og:image or og:description') : undefined,
  });
  const lang = mean(pages.map((p) => +p.lang));
  const basic = pages.length ? (lang + +ev.favicon) / 2 : null;
  add({
    id: 'html-basics', group: 'C', evidence: 'hygiene', title: l('lang 属性与 favicon', 'lang attribute and favicon'), score: basic, status: basic === null ? 'unknown' : grade(basic),
    summary: basic === null ? unreadable : l(`${pct(lang)} 的页面声明了 lang；favicon ${ev.favicon ? '存在' : '缺失'}`, `lang declared on ${pct(lang)} of pages; favicon ${ev.favicon ? 'present' : 'missing'}`),
    fix: basic !== null && basic < 0.8 ? l('在 <html> 上声明 lang，并提供 favicon', 'Declare lang on <html> and provide a favicon') : undefined,
  });
  const hasLlms = ev.llms.status === 200 && !/^\s*</.test(ev.llms.text) && ev.llms.text.trim().length > 0;
  add({
    id: 'llms-txt', group: 'C', evidence: 'hygiene', title: l('llms.txt', 'llms.txt'), score: null, status: 'info',
    summary: hasLlms ? l('存在（不计分）', 'Present (not scored)') : l('没有（不计分，不建议为引用而做）', 'Absent (not scored; not worth adding for citations)'),
    details: [l('Google 明确忽略它，日志研究显示 97% 的 llms.txt 整月零请求。只有给编程 Agent 看的开发者文档站值得放一份', 'Google ignores it and log research found 97% of llms.txt files got no requests in a month. Only developer docs read by coding agents have a reason to ship one')],
  });
  return checks;
}
