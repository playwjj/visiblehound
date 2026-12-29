import { gunzipSync } from 'node:zlib';
import type { Fetcher } from './fetcher.ts';
import { sameSite } from './page.ts';

export interface SitemapResult {
  found: string[]; urls: string[]; errors: string[];
  /** Files were left unread for lack of time, so missing URLs prove nothing. */
  cutShort?: boolean;
}

const MAX_FILES = 8;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** <loc> only ever holds a URL, so a linear scan beats handing untrusted XML to a tree parser. */
export function parseSitemap(xml: string): { kind: 'index' | 'urlset'; urls: string[] } | null {
  const root = /<(?:\w+:)?(sitemapindex|urlset)[\s>]/i.exec(xml);
  if (!root) return null;
  const urls: string[] = [];
  for (const m of xml.matchAll(/<loc>(?:\s*<!\[CDATA\[)?([^<]+)/gi)) {
    const url = m[1]!.replace(']]>', '').replace(/&(amp|lt|gt|quot|apos);/g, (_, e: string) => ENTITIES[e]!).trim();
    if (url) urls.push(url);
  }
  return { kind: root[1]!.toLowerCase() === 'urlset' ? 'urlset' : 'index', urls };
}

export async function loadSitemaps(fetcher: Fetcher, origin: string, declared: string[], mayContinue = () => true): Promise<SitemapResult> {
  const out: SitemapResult = { found: [], urls: [], errors: [] };
  const queue = declared.length ? [...declared] : [`${origin}/sitemap.xml`];
  const seen = new Set<string>();
  while (queue.length && seen.size < MAX_FILES && (!seen.size || mayContinue())) {
    const url = queue.shift()!;
    if (seen.has(url)) continue;
    seen.add(url);
    const r = await fetcher.get(url);
    let text = r.text;
    if (r.body[0] === 0x1f && r.body[1] === 0x8b) {
      try {
        text = gunzipSync(r.body, { maxOutputLength: fetcher.policy.maxBytes }).toString('utf8');
      } catch {
        text = '';
      }
    }
    const parsed = r.status === 200 ? parseSitemap(text) : null;
    if (!parsed) {
      out.errors.push(`${url}: ${r.error ?? (r.status === 200 ? 'not a sitemap' : `HTTP ${r.status}`)}`);
      continue;
    }
    out.found.push(url);
    if (parsed.kind === 'index') queue.push(...parsed.urls);
    else for (const u of parsed.urls) {
      try {
        if (sameSite(u, origin)) out.urls.push(new URL(u).href);
      } catch { /* invalid loc */ }
    }
  }
  if (queue.length && seen.size < MAX_FILES) out.cutShort = true;
  out.urls = [...new Set(out.urls)];
  return out;
}

/** Evenly spaced and deterministic, so repeated audits compare the same pages. */
export function sample<T>(items: T[], n: number): T[] {
  if (items.length <= n) return items;
  return Array.from({ length: n }, (_, i) => items[Math.floor((i * items.length) / n)]!);
}
