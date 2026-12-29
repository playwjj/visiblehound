import type { CrawlerPurpose } from './types.ts';

export interface Crawler {
  token: string;
  vendor: string;
  purpose: CrawlerPurpose;
  /** Whether the vendor says robots.txt is honoured. */
  robotsApplies: 'yes' | 'no' | 'unknown';
  /** Request user-agent; absent for robots.txt-only control tokens such as Google-Extended. */
  userAgent?: string;
  /** Core crawlers count towards the score; everything else is informational. */
  core: boolean;
}

export interface CrawlerList { version: string; source: string; crawlers: Crawler[] }

export const COMMUNITY_URL = 'https://raw.githubusercontent.com/ai-robots-txt/ai.robots.txt/main/robots.json';
export const STALE_DAYS = 90;

const KIT = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko)';
const amazon = (bot: string) => `${KIT.slice(0, -1)}; compatible; ${bot}/0.1) Chrome/140.0.0.0 Safari/537.36`;
const core = (token: string, vendor: string, purpose: CrawlerPurpose, robotsApplies: Crawler['robotsApplies'], userAgent?: string): Crawler =>
  ({ token, vendor, purpose, robotsApplies, core: true, ...(userAgent && { userAgent }) });

const extra = (token: string, vendor: string, purpose: CrawlerPurpose, robotsApplies: Crawler['robotsApplies'] = 'unknown'): Crawler =>
  ({ token, vendor, purpose, robotsApplies, core: false });

/**
 * User agents checked on 2026-12-29 against the OpenAI, Perplexity, Meta and Amazon crawler pages.
 * The Anthropic and Google strings were NOT re-checked against vendor pages that day.
 */
export const BUILTIN: CrawlerList = {
  version: '2026-12-29',
  source: 'builtin',
  crawlers: [
    core('OAI-SearchBot', 'OpenAI', 'search', 'yes', `${KIT}; compatible; OAI-SearchBot/1.4; +https://openai.com/searchbot`),
    core('Claude-SearchBot', 'Anthropic', 'search', 'yes', 'Mozilla/5.0 (compatible; Claude-SearchBot/1.0; +Claude-SearchBot@anthropic.com)'),
    core('PerplexityBot', 'Perplexity', 'search', 'yes', 'Mozilla/5.0 (compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)'),
    core('Googlebot', 'Google', 'search', 'yes', 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'),
    core('meta-webindexer', 'Meta', 'search', 'yes', 'meta-webindexer/1.1'),
    core('Amzn-SearchBot', 'Amazon', 'search', 'yes', amazon('Amzn-SearchBot')),
    core('GPTBot', 'OpenAI', 'training', 'yes'),
    core('ClaudeBot', 'Anthropic', 'training', 'yes'),
    core('Google-Extended', 'Google', 'training', 'yes'),
    core('Applebot-Extended', 'Apple', 'training', 'yes'),
    core('CCBot', 'Common Crawl', 'training', 'yes'),
    core('meta-externalagent', 'Meta', 'training', 'yes'),
    core('Amazonbot', 'Amazon', 'training', 'yes'),
    core('ChatGPT-User', 'OpenAI', 'user', 'no'),
    core('Claude-User', 'Anthropic', 'user', 'yes'),
    core('Perplexity-User', 'Perplexity', 'user', 'no'),
    core('meta-externalfetcher', 'Meta', 'user', 'no'),
    core('Amzn-User', 'Amazon', 'user', 'no'),
    // Informational only. Chinese engines and others site owners meet in logs or name in robots.txt.
    // From ai.robots.txt, 2026-12-29, except Baiduspider, which that list leaves out.
    extra('ExaSearchBot', 'Exa', 'search'),
    extra('LinkupBot', 'Linkup', 'search'),
    extra('Applebot', 'Apple', 'search', 'yes'),
    extra('Baiduspider', 'Baidu', 'search'),
    // SEO index crawler (also feeds the Yep search engine); not an AI answer engine, so 'other', never scored.
    // Token and robots.txt obedience per ahrefs.com/robot, checked 2026-12-29.
    extra('AhrefsBot', 'Ahrefs', 'other', 'yes'),
    extra('Kimi-SearchBot', 'Moonshot AI', 'search', 'yes'),
    extra('KimiBot', 'Moonshot AI', 'training', 'yes'),
    extra('Kimi-User', 'Moonshot AI', 'user'),
    extra('Bytespider', 'ByteDance', 'training', 'no'),
    extra('DoubaoBot', 'ByteDance', 'other'),
    extra('DeepSeekBot', 'DeepSeek', 'training', 'no'),
    extra('QwenBot', 'Alibaba', 'training'),
    extra('TongyiBot', 'Alibaba', 'user'),
    extra('ERNIEBot', 'Baidu', 'training'),
    extra('YiyanBot', 'Baidu', 'user'),
    extra('ChatGLM-Spider', 'Zhipu AI', 'training'),
    extra('PetalBot', 'Huawei', 'search', 'yes'),
    extra('MistralAI-Index', 'Mistral AI', 'search', 'yes'),
    extra('MistralAI-User', 'Mistral AI', 'user'),
    extra('DuckAssistBot', 'DuckDuckGo', 'user', 'yes'),
  ],
};

const TOKEN = /^[\w][\w .\-/]{0,63}$/;

function communityPurpose(fn: string): CrawlerPurpose {
  if (/assistant|user-initiated|user prompt/i.test(fn)) return 'user';
  if (/search/i.test(fn)) return 'search';
  if (/scrap|train|LLM/i.test(fn)) return 'training';
  return 'other';
}

/** Converts ai.robots.txt's robots.json. Community entries are never core, so a remote edit cannot move scores. */
export function parseCommunityList(json: unknown, fetchedOn: string): CrawlerList {
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('Unexpected crawler list format');
  const crawlers: Crawler[] = [];
  for (const [token, info] of Object.entries(json as Record<string, Record<string, unknown>>)) {
    if (token.startsWith('__') || !TOKEN.test(token) || !info || typeof info !== 'object') continue;
    const respect = String(info.respect ?? '');
    crawlers.push({
      token,
      vendor: String(info.operator ?? '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/^Unclear.*$/i, '').slice(0, 60),
      purpose: communityPurpose(String(info.function ?? '')),
      robotsApplies: /^\[?yes/i.test(respect) ? 'yes' : /^\[?no\b(?!t)/i.test(respect) ? 'no' : 'unknown',
      core: false,
    });
  }
  if (crawlers.length < 10) throw new Error('Crawler list looks truncated');
  return { version: fetchedOn, source: 'ai.robots.txt', crawlers };
}

const PURPOSES = ['search', 'training', 'user', 'other'];

/** Local override file: {"crawlers": [{"token": "...", "purpose": "search", ...}], "remove": ["..."]}. */
export interface CrawlerOverride { crawlers?: Partial<Crawler>[]; remove?: string[] }

export function mergeCrawlers(community?: CrawlerList, override?: CrawlerOverride): CrawlerList {
  const map = new Map<string, Crawler>();
  for (const c of community?.crawlers ?? []) map.set(c.token.toLowerCase(), c);
  for (const c of BUILTIN.crawlers) map.set(c.token.toLowerCase(), c); // curated entries win
  for (const c of override?.crawlers ?? []) {
    if (!c.token || !TOKEN.test(c.token)) throw new Error(`Invalid crawler token in override: ${String(c.token)}`);
    if (c.purpose && !PURPOSES.includes(c.purpose)) throw new Error(`Invalid purpose for ${c.token}: ${c.purpose}`);
    const key = c.token.toLowerCase();
    const base = map.get(key) ?? { token: c.token, vendor: '', purpose: 'other', robotsApplies: 'unknown', core: false };
    map.set(key, { ...base, ...c, token: c.token });
  }
  for (const t of override?.remove ?? []) map.delete(t.toLowerCase());
  const parts = [`builtin ${BUILTIN.version}`];
  if (community) parts.push(`${community.source} ${community.version}`);
  if (override) parts.push('local override');
  return { version: community && community.version > BUILTIN.version ? community.version : BUILTIN.version, source: parts.join(' + '), crawlers: [...map.values()] };
}

export function isStale(list: CrawlerList, now = new Date()): boolean {
  return now.getTime() - Date.parse(list.version) > STALE_DAYS * 86_400_000;
}
