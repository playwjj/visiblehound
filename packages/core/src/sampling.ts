import type { FetchResult } from './fetcher.ts';

/**
 * Citation sampling through official APIs. Checked against docs.perplexity.ai on 2026-12-29.
 * An API answer is not what a visitor sees in the vendor's own app.
 */
export const PERPLEXITY_URL = 'https://api.perplexity.ai/v1/agent';
export const EFFORTS = ['fast', 'low'] as const;
export type Effort = (typeof EFFORTS)[number];
/** Set aside before each call and settled afterwards. Deliberately above what a call normally costs. */
export const RESERVE_USD: Record<Effort, number> = { fast: 0.01, low: 0.03 };
/** The API allows 128,000 by default, which would leave the cost of one answer practically open. */
const MAX_OUTPUT_TOKENS = 8000;

export interface Source { url: string; title: string; /** Referenced in the answer, not just found by the search. */ cited: boolean }
export interface Answer { ok: boolean; text: string; sources: Source[]; searched: boolean; model: string; effort: string; costUsd: number | null; error?: string }

/** The question goes in alone: extra instructions would change what is being measured. */
export const perplexityBody = (question: string, effort: Effort) => ({ effort, input: question, max_output_tokens: MAX_OUTPUT_TOKENS, store: false });

const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const webUrl = (v: unknown) => (/^https?:\/\//i.test(str(v)) ? str(v).slice(0, 2000) : '');

/** Reads a completed HTTP 200 response. Citations are inline markers, [1] or [web:1], that point at search result ids. */
export function parsePerplexity(json: unknown): Answer {
  const r = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>;
  const output = list(r.output);
  const parts = output.filter((o) => o.type === 'message').flatMap((o) => list(o.content)).filter((c) => c.type === 'output_text');
  const text = parts.map((c) => str(c.text)).join('\n').trim();
  const marks = new Set([...text.matchAll(/\[(?:web:)?(\d{1,4})\]/g)].map((m) => m[1]!));
  const annotated = new Set(parts.flatMap((c) => list(c.annotations)).map((a) => webUrl(a.url)).filter(Boolean));
  const found = new Map<string, Source>();
  const add = (url: string, title: string, cited: boolean) => {
    if (!url) return;
    const old = found.get(url);
    if (old) old.cited ||= cited;
    else found.set(url, { url, title: title.slice(0, 300), cited });
  };
  const searches = output.filter((o) => o.type === 'search_results');
  for (const s of searches) for (const x of list(s.results)) add(webUrl(x.url), str(x.title), marks.has(String(x.id)) || annotated.has(webUrl(x.url)));
  for (const s of output.filter((o) => o.type === 'fetch_url_results')) for (const x of list(s.contents)) add(webUrl(x.url), str(x.title), annotated.has(webUrl(x.url)));
  for (const url of annotated) add(url, '', true);
  const cost = ((r.usage as Record<string, unknown> | undefined)?.cost as Record<string, unknown> | undefined)?.total_cost;
  const ok = r.status === 'completed' && !!text;
  return {
    ok, text, sources: [...found.values()], searched: searches.length > 0, model: str(r.model).slice(0, 80), effort: str(r.effort).slice(0, 40),
    costUsd: typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : null,
    ...(!ok && { error: (str((r.error as Record<string, unknown> | null)?.message) || `Answer ${str(r.status) || 'unreadable'}`).slice(0, 500) }),
  };
}

export function apiError(r: FetchResult): string {
  let message = '';
  try { message = str((JSON.parse(r.text) as { error?: { message?: unknown } }).error?.message); } catch { /* not JSON */ }
  return `Perplexity API: ${r.error ?? `HTTP ${r.status}`}${message ? ` ${message.slice(0, 300)}` : ''}`;
}

export const bareHost = (url: string): string => {
  try { return new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; }
};
export const onDomain = (url: string, domain: string): boolean => {
  const h = bareHost(url);
  return !!domain && (h === domain || h.endsWith(`.${domain}`));
};

const LATIN = 'A-Za-z0-9\\u00C0-\\u024F';
/** Whole words for Latin terms ("Ace" is not in "place"); Chinese has no word breaks, so those match anywhere. */
export function mentions(text: string, terms: string[]): boolean {
  return terms.some((term) => {
    const t = term.trim();
    if (!t) return false;
    const edge = new RegExp(`[${LATIN}]`);
    const body = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    return new RegExp(`${edge.test(t[0]!) ? `(?<![${LATIN}])` : ''}${body}${edge.test(t.at(-1)!) ? `(?![${LATIN}])` : ''}`, 'i').test(text);
  });
}

export interface Rate { hits: number; n: number; low: number; high: number }
/** 95% Wilson interval. It covers sampling noise for these questions only, not how well they were chosen. */
export function rate(hits: number, n: number): Rate {
  if (!n) return { hits, n, low: 0, high: 1 };
  const z = 1.96;
  const p = hits / n;
  const d = 1 + (z * z) / n;
  const mid = (p + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return { hits, n, low: Math.max(0, mid - half), high: Math.min(1, mid + half) };
}
