import type { Crawler } from './crawlers.ts';

export interface LogEntry {
  ip: string;
  /** UTC. */
  time: Date;
  method: string;
  path: string;
  status: number;
  referer: string;
  userAgent: string;
  /** Present in vhost and JSON formats only. */
  host?: string;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// nginx / Apache "combined", optionally preceded by a virtual host. Quoted fields may contain \" escapes.
const COMBINED = /^(?:(\S+?)(?::\d+)? )?([\da-fA-F.:]+) \S+ .{0,200}?\[(\d{2})\/(\w{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})\] "([A-Z]+) (\S+)[^"]*" (\d{3}) \S+ "((?:[^"\\]|\\.)*)" "((?:[^"\\]|\\.)*)"/;

const MAX_LINE = 16_384;

export function parseLogLine(line: string): LogEntry | null {
  if (line.length > MAX_LINE) return null;
  return line.startsWith('{') ? parseJson(line) : parseCombined(line);
}

function parseCombined(line: string): LogEntry | null {
  const m = COMBINED.exec(line);
  if (!m) return null;
  const month = MONTHS.indexOf(m[4]!);
  if (month < 0) return null;
  const offset = (Number(m[10]) * 60 + Number(m[11])) * (m[9] === '-' ? -1 : 1);
  const time = new Date(Date.UTC(+m[5]!, month, +m[3]!, +m[6]!, +m[7]!, +m[8]!) - offset * 60_000);
  const dash = (s: string) => (s === '-' ? '' : s);
  return { ip: m[2]!, time, method: m[12]!, path: cleanPath(m[13]!), status: +m[14]!, referer: dash(m[15]!), userAgent: dash(m[16]!), ...(m[1] && { host: m[1].toLowerCase() }) };
}

/** JSON lines: Cloudflare Logpush field names, plus the usual nginx variable names. */
function parseJson(line: string): LogEntry | null {
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  const pick = (...keys: string[]): string => {
    for (const k of keys) if (typeof o[k] === 'string' || typeof o[k] === 'number') return String(o[k]);
    return '';
  };
  const stamp = pick('EdgeStartTimestamp', 'time_iso8601', 'timestamp', 'time', 'msec');
  // Logpush can emit unix seconds or nanoseconds; nginx msec is fractional seconds.
  const n = Number(stamp);
  const time = stamp && Number.isFinite(n) ? new Date(n > 1e17 ? n / 1e6 : n > 1e11 ? n : n * 1000) : new Date(stamp);
  const status = Number(pick('EdgeResponseStatus', 'status'));
  const path = pick('ClientRequestURI', 'ClientRequestPath', 'request_uri', 'uri');
  if (Number.isNaN(time.getTime()) || !Number.isInteger(status) || status < 100 || status > 599 || !path) return null;
  const host = pick('ClientRequestHost', 'host', 'http_host').toLowerCase().replace(/:\d+$/, '');
  return {
    ip: pick('ClientIP', 'remote_addr'), time, status, path: cleanPath(path),
    method: pick('ClientRequestMethod', 'request_method') || 'GET',
    referer: pick('ClientRequestReferer', 'http_referer'), userAgent: pick('ClientRequestUserAgent', 'http_user_agent'), ...(host && { host }),
  };
}

/** Query strings are dropped: they fragment the statistics and may hold personal data. */
export function cleanPath(uri: string): string {
  let path = uri;
  if (/^https?:\/\//i.test(path)) path = path.replace(/^https?:\/\/[^/]*/i, '') || '/';
  return path.replace(/[?#].*$/s, '').slice(0, 512) || '/';
}

export type CrawlerMatcher = (userAgent: string) => Crawler | null;

const PLAIN = /bot|spider|crawl|-user|agent|index|extern|search|fetch/i;

/** Robots.txt-only tokens never appear in a user agent; generic community tokens ("Code", "Dot") would misfire. */
export function crawlerMatcher(crawlers: Crawler[]): CrawlerMatcher {
  const usable = crawlers.filter((c) => !/-extended$/i.test(c.token) && (c.core || (c.token.length >= 5 && PLAIN.test(c.token))))
    .sort((a, b) => b.token.length - a.token.length);
  const byToken = new Map(usable.map((c) => [c.token.toLowerCase(), c]));
  if (!usable.length) return () => null;
  const escaped = usable.map((c) => c.token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  // Baidu's rendering fetcher calls itself Baiduspider-render but obeys the Baiduspider group.
  const re = new RegExp(`(?<![\\w-])(${escaped.join('|')})(?:-render)?(?![\\w-])`, 'i');
  const cache = new Map<string, Crawler | null>(); // user agents repeat heavily
  return (ua) => {
    const hit = cache.get(ua);
    if (hit !== undefined) return hit;
    const m = re.exec(ua);
    const found = m ? byToken.get(m[1]!.toLowerCase()) ?? null : null;
    if (cache.size > 5000) cache.clear();
    cache.set(ua, found);
    return found;
  };
}

/** AI products people click through from. Subdomains match as well. */
export const REFERRERS: Record<string, string[]> = {
  ChatGPT: ['chatgpt.com', 'chat.openai.com'],
  Perplexity: ['perplexity.ai'],
  Claude: ['claude.ai'],
  Gemini: ['gemini.google.com'],
  Copilot: ['copilot.microsoft.com', 'copilot.com'],
  Grok: ['grok.com'],
  'Meta AI': ['meta.ai'],
  Mistral: ['chat.mistral.ai'],
  豆包: ['doubao.com'],
  DeepSeek: ['chat.deepseek.com'],
  Kimi: ['kimi.com', 'kimi.ai', 'kimi.moonshot.cn'],
  元宝: ['yuanbao.tencent.com'],
  通义千问: ['tongyi.com', 'qianwen.com', 'chat.qwen.ai'],
  文心一言: ['yiyan.baidu.com'],
};
const REFERRER_HOSTS = Object.entries(REFERRERS).flatMap(([name, hosts]) => hosts.map((h) => [h, name] as const));

export function referrerPlatform(host: string): string | null {
  const h = host.toLowerCase().replace(/:\d+$/, '');
  return REFERRER_HOSTS.find(([d]) => h === d || h.endsWith(`.${d}`))?.[1] ?? null;
}

const ASSET = /\.(?:css|js|mjs|map|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|eot|mp4|webm|json|xml|txt)$/i;

/** A page view that arrived from an AI product, or null. */
export function aiReferral(e: LogEntry): string | null {
  if (e.method !== 'GET' || e.status >= 400 || !e.referer || ASSET.test(e.path)) return null;
  try {
    return referrerPlatform(new URL(e.referer).hostname);
  } catch {
    return null;
  }
}
