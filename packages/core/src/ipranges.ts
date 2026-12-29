import ipaddr from 'ipaddr.js';
import type { Fetcher } from './fetcher.ts';

export type Verified = 'yes' | 'no' | 'unknown';

/** Vendor-published address lists (all returned the same JSON shape on 2026-12-29). Amazon and Meta publish none in JSON. */
export const IP_SOURCES: Record<string, { url: string; tokens: string[] }> = {
  'openai-search': { url: 'https://openai.com/searchbot.json', tokens: ['OAI-SearchBot'] },
  'openai-gptbot': { url: 'https://openai.com/gptbot.json', tokens: ['GPTBot'] },
  'openai-user': { url: 'https://openai.com/chatgpt-user.json', tokens: ['ChatGPT-User'] },
  'perplexity-bot': { url: 'https://www.perplexity.ai/perplexitybot.json', tokens: ['PerplexityBot'] },
  'perplexity-user': { url: 'https://www.perplexity.ai/perplexity-user.json', tokens: ['Perplexity-User'] },
  anthropic: { url: 'https://claude.com/crawling/bots.json', tokens: ['ClaudeBot', 'Claude-SearchBot', 'Claude-User'] },
  google: { url: 'https://developers.google.com/static/crawling/ipranges/common-crawlers.json', tokens: ['Googlebot'] },
  commoncrawl: { url: 'https://index.commoncrawl.org/ccbot.json', tokens: ['CCBot'] },
};

export interface IpRanges { fetchedAt: string; lists: Record<string, string[]> }

export function parsePrefixes(json: unknown): string[] {
  const prefixes = (json as { prefixes?: unknown })?.prefixes;
  if (!Array.isArray(prefixes)) throw new Error('no prefixes');
  const out = prefixes.flatMap((p: Record<string, unknown>) => [p?.ipv4Prefix, p?.ipv6Prefix])
    .filter((s): s is string => typeof s === 'string' && ipaddr.isValidCIDR(s));
  if (!out.length) throw new Error('empty list');
  return out;
}

/** Keeps the previous copy of any list that fails to download. */
export async function fetchIpRanges(fetcher: Fetcher, previous?: IpRanges): Promise<{ ranges: IpRanges; errors: string[] }> {
  const lists: Record<string, string[]> = {};
  const errors: string[] = [];
  await Promise.all(Object.entries(IP_SOURCES).map(async ([id, { url }]) => {
    const r = await fetcher.get(url);
    try {
      if (r.status !== 200) throw new Error(r.error ?? `HTTP ${r.status}`);
      lists[id] = parsePrefixes(JSON.parse(r.text));
    } catch (e) {
      errors.push(`${url}: ${(e as Error).message}`);
      if (previous?.lists[id]) lists[id] = previous.lists[id];
    }
  }));
  return { ranges: { fetchedAt: new Date().toISOString(), lists }, errors };
}

/** "no" means outside the ranges published today: spoofed, or an address the vendor has since dropped. */
export function ipVerifier(ranges?: IpRanges): (token: string, ip: string) => Verified {
  const byToken = new Map<string, [ipaddr.IPv4 | ipaddr.IPv6, number][]>();
  for (const [id, cidrs] of Object.entries(ranges?.lists ?? {})) {
    for (const t of IP_SOURCES[id]?.tokens ?? []) byToken.set(t.toLowerCase(), cidrs.map((c) => ipaddr.parseCIDR(c)));
  }
  const cache = new Map<string, Verified>();
  return (token, ip) => {
    const nets = byToken.get(token.toLowerCase());
    if (!nets) return 'unknown';
    const key = `${token} ${ip}`;
    let v = cache.get(key);
    if (!v) {
      try {
        const a = ipaddr.process(ip);
        v = nets.some(([net, bits]) => net.kind() === a.kind() && a.match(net as never, bits)) ? 'yes' : 'no';
      } catch {
        v = 'unknown';
      }
      if (cache.size > 20_000) cache.clear();
      cache.set(key, v);
    }
    return v;
  };
}
