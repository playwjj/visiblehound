import * as cheerio from 'cheerio';
import type { FetchResult } from './fetcher.ts';
import type { ProbeOutcome } from './types.ts';

export interface Section { heading: string; firstParagraph: string }

export interface PageFacts {
  /** URL that was asked for; `url` is where redirects ended. */
  requested: string;
  url: string;
  status: number;
  redirects: number;
  ttfbMs: number;
  bytes: number;
  title: string;
  description: string;
  h1: string[];
  headings: string[];
  sections: Section[];
  /** Main content without navigation, header, footer. */
  text: string;
  /** All visible text. */
  bodyText: string;
  /** Approximate word count: Latin words + CJK characters / 2. */
  units: number;
  /** Raw HTML with almost no content that scripts are expected to fill in; null when the page has content. */
  shell: 'confirmed' | 'suspected' | null;
  noindex: boolean;
  canonical?: string;
  internalLinks: string[];
  externalLinks: number;
  jsonLd: { types: string[]; errors: number; hiddenFacts: string[] };
  openGraph: boolean;
  favicon: boolean;
  lang: boolean;
  date: 'visible' | 'metadata' | 'none';
}

const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g;
export function countUnits(text: string): number {
  const cjk = text.match(CJK)?.length ?? 0;
  const words = text.replace(CJK, ' ').match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu)?.length ?? 0;
  return Math.round(words + cjk / 2);
}

export const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();

export function isHtml(r: FetchResult): boolean {
  const type = String(r.headers['content-type'] ?? '');
  return type ? /html/i.test(type) : /^\s*(<!doctype html|<html)/i.test(r.text);
}

const CHALLENGE = /<title>\s*(just a moment|attention required|access denied|verify you are human|security check)|_cf_chl_|cf-challenge|captcha-delivery\.com|acw_sc__v2|px-captcha/i;

const CONTAINER = /<(\/?)(?:div|span|section|article|main|b|i|em|strong|font|u|a|ul|ol|table|blockquote|svg|g)\b/gi;

/** The HTML parser itself goes quadratic on extreme nesting, so such pages are refused before parsing. */
export function tooDeep(html: string): boolean {
  let depth = 0;
  for (const m of html.matchAll(CONTAINER)) {
    depth = m[1] ? Math.max(0, depth - 1) : depth + 1;
    if (depth > 3000) return true;
  }
  return false;
}

export function classify(r: FetchResult): ProbeOutcome {
  if (!r.status || tooDeep(r.text)) return 'error';
  if (r.headers['cf-mitigated'] === 'challenge') return 'challenge';
  // Challenge markup also ships inside ordinary large pages, so on a 200 it only counts for tiny ones.
  if ((r.status >= 400 || r.body.length < 20_000) && CHALLENGE.test(r.text)) return 'challenge';
  if (r.status === 429) return 'rate_limited';
  if (r.status === 401 || r.status === 403 || r.status === 406 || r.status === 451) return 'blocked';
  return r.status >= 400 ? 'error' : 'ok';
}

export function sameSite(a: string, b: string): boolean {
  const h = (u: string) => new URL(u).host.replace(/^www\./, '');
  return h(a) === h(b);
}

const DATE = /\b(19|20)\d{2}[-/.年]\s?\d{1,2}[-/.月]\s?\d{1,2}|\b\d{1,2}\s(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s(?:19|20)\d{2}\b|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s\d{1,2},?\s(?:19|20)\d{2}\b/;

/** The slice of cheerio's DOM we rely on. */
interface Node { type: string; name?: string; data?: string; attribs?: Record<string, string>; children?: Node[] }

/** Browsers cap nesting at 512 as well; deeper content is ignored. */
const MAX_DEPTH = 512;
const BLOCKS = new Set('p div li td th h1 h2 h3 h4 h5 h6 br section article main header footer nav aside a dt dd option tr ul ol table figcaption blockquote pre'.split(' '));
const INVISIBLE = new Set(['script', 'style', 'noscript', 'template', 'svg', 'iframe']);
const LEAF_BREAKERS = new Set(['p', 'div', 'li', 'h1', 'h2', 'h3', 'h4']);

/**
 * One iterative pre/post-order pass. cheerio's own selectors and .text() recurse and go quadratic
 * on hostile markup (domutils advisories, no fixed release as of 2026-12-29), so it only parses.
 */
function walk(root: Node, enter: (n: Node) => boolean, leave?: (n: Node) => void): void {
  const stack: { node: Node; next: number }[] = [];
  const open = (node: Node) => { if (enter(node)) stack.push({ node, next: 0 }); else leave?.(node); };
  open(root);
  while (stack.length) {
    const top = stack[stack.length - 1]!;
    const child = stack.length < MAX_DEPTH ? top.node.children?.[top.next++] : undefined;
    if (child) open(child);
    else { stack.pop(); leave?.(top.node); }
  }
}

function textOf(root: Node, skip: (n: Node) => boolean = () => false): string {
  const parts: string[] = [];
  walk(root, (n) => {
    if (n.type === 'text') parts.push(n.data ?? '');
    return n === root || !(INVISIBLE.has(n.name ?? '') || skip(n));
  }, (n) => { if (BLOCKS.has(n.name ?? '')) parts.push(' '); }); // keeps adjacent blocks from gluing together
  return squash(parts.join(''));
}

const rawText = (n: Node): string => (n.children ?? []).map((c) => c.data ?? '').join('');

function readJsonLd(scripts: Node[], visible: string): PageFacts['jsonLd'] & { dated: boolean } {
  const out = { types: [] as string[], errors: 0, hiddenFacts: [] as string[], dated: false };
  const compact = visible.replace(/[\s,()+-]/g, '');
  const visit = (node: unknown, depth: number): void => {
    if (depth > 12 || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach((n) => visit(n, depth + 1));
    for (const [key, value] of Object.entries(node)) {
      if (key === '@type') out.types.push(...[value].flat().filter((v): v is string => typeof v === 'string'));
      if (key === 'datePublished' || key === 'dateModified') out.dated = true;
      if (['price', 'lowPrice', 'telephone'].includes(key) && (typeof value === 'string' || typeof value === 'number')) {
        const raw = String(value).replace(/[\s,()+-]/g, '');
        const bare = key === 'telephone' ? raw.slice(-7) : raw.replace(/\.0+$/, '');
        if (bare && bare !== '0' && !compact.includes(bare)) out.hiddenFacts.push(`${key}: ${String(value).slice(0, 40)}`);
      }
      visit(value, depth + 1);
    }
  };
  for (const el of scripts) {
    try {
      visit(JSON.parse(rawText(el)), 0);
    } catch {
      out.errors++;
    }
  }
  out.types = [...new Set(out.types)];
  out.hiddenFacts = [...new Set(out.hiddenFacts)];
  return out;
}

export function analyzePage(r: FetchResult): PageFacts {
  const root = cheerio.load(r.text).root()[0] as unknown as Node;
  const tags = new Map<string, Node[]>();
  walk(root, (n) => {
    if (n.name) {
      const list = tags.get(n.name);
      if (list) list.push(n);
      else tags.set(n.name, [n]);
    }
    return n.name !== 'svg';
  });
  const all = (name: string): Node[] => tags.get(name) ?? [];
  const attr = (n: Node | undefined, name: string): string | undefined => n?.attribs?.[name];
  const resolve = (href: string | undefined): URL | null => {
    try {
      return href ? new URL(href, r.finalUrl) : null;
    } catch {
      return null;
    }
  };
  const metas = (key: 'name' | 'property', ...values: string[]): string[] =>
    all('meta').filter((m) => values.includes((attr(m, key) ?? '').toLowerCase())).map((m) => attr(m, 'content') ?? '');
  const rel = (value: string): Node | undefined => all('link').find((n) => (attr(n, 'rel') ?? '').toLowerCase().split(/\s+/).includes(value));

  const body = all('body')[0] ?? root;
  const bodyText = textOf(body);
  const units = countUnits(bodyText);
  const type = (n: Node) => (attr(n, 'type') ?? '').toLowerCase();
  const ld = readJsonLd(all('script').filter((n) => type(n) === 'application/ld+json'), bodyText);

  const scripts = all('script').filter((n) => attr(n, 'src') !== undefined || type(n) === 'module').length;
  const noscript = all('noscript').map((n) => textOf(n)).join(' ');
  const asksForJs = /enable javascript|requires javascript|启用\s*javascript|javascript\s*to run/i.test(`${noscript} ${bodyText}`);
  const roots = new Set(['root', 'app', '__next', '__nuxt', '___gatsby']);
  const emptyRoot = [...all('div').filter((n) => roots.has(attr(n, 'id') ?? '')).slice(0, 5), ...all('app-root').slice(0, 1)]
    .some((n) => countUnits(textOf(n)) < 20);
  const findShell = (): PageFacts['shell'] => {
    if (!scripts || units >= 100) return null;
    if (emptyRoot || asksForJs || units < 5) return 'confirmed';
    if (units >= 30) return null;
    // A short page with a real sentence is just short, unless an empty mount point suggests more is to come.
    let sentence = false;
    walk(body, (n) => {
      if (n.type === 'text' && countUnits(n.data ?? '') >= 8) sentence = true;
      return !INVISIBLE.has(n.name ?? '');
    });
    const emptyMount = (body.children ?? []).some((n) => n.name === 'div' && !!attr(n, 'id') && !textOf(n));
    return sentence && !emptyMount ? null : 'suspected';
  };

  const internalLinks = new Set<string>();
  for (const a of all('a')) {
    const u = resolve(attr(a, 'href'));
    if (!u || !/^https?:$/.test(u.protocol) || !sameSite(u.href, r.finalUrl)) continue;
    u.hash = '';
    internalLinks.add(u.href);
  }

  const chrome = (n: Node) => n.name === 'nav' || n.name === 'footer' || n.name === 'aside';
  let main = all('main')[0] ?? all('article')[0] ?? all('div').find((n) => attr(n, 'role') === 'main') ?? body;
  let skip = chrome;
  let text = textOf(main, skip);
  if (main !== body && countUnits(text) < 50) main = body;
  if (main === body) {
    skip = (n) => chrome(n) || (n.name === 'header' && !!body.children?.includes(n));
    text = textOf(main, skip);
  }

  // Post-order over the main content: which elements contain nested blocks?
  const nested = new Set<Node>();
  const open: Node[] = [];
  const outline: Node[] = [];
  let externalLinks = 0;
  let hasTime = false;
  walk(main, (n) => {
    if (n !== main && (INVISIBLE.has(n.name ?? '') || skip(n))) return false;
    if (LEAF_BREAKERS.has(n.name ?? '')) {
      if (open.length) nested.add(open[open.length - 1]!);
      open.push(n);
      if (n !== main) outline.push(n);
    }
    if (n.name === 'time') hasTime = true;
    if (n.name === 'a') {
      const u = resolve(attr(n, 'href'));
      if (u && /^https?:$/.test(u.protocol) && !sameSite(u.href, r.finalUrl)) externalLinks++;
    }
    return true;
  }, (n) => { if (open[open.length - 1] === n) open.pop(); });

  const headings: string[] = [];
  const sections: Section[] = [];
  let pending: string | undefined;
  for (const n of outline) {
    const heading = /^h[1-4]$/.test(n.name!);
    if (!heading && (pending === undefined || nested.has(n))) continue;
    const value = textOf(n);
    if (!value) continue;
    if (heading) {
      headings.push(value);
      if (pending !== undefined) sections.push({ heading: pending, firstParagraph: '' });
      pending = n.name === 'h1' ? undefined : value;
    } else {
      sections.push({ heading: pending!, firstParagraph: value });
      pending = undefined;
    }
  }
  if (pending !== undefined) sections.push({ heading: pending, firstParagraph: '' });

  const robotsMeta = metas('name', 'robots', 'googlebot').join(',');
  const metaDate = ld.dated || metas('property', 'article:published_time', 'article:modified_time').length > 0;
  return {
    requested: r.url, url: r.finalUrl, status: r.status, redirects: r.redirects.length, ttfbMs: r.ttfbMs, bytes: r.body.length,
    title: squash(all('title')[0] ? rawText(all('title')[0]!) : ''),
    description: squash(metas('name', 'description')[0] ?? ''),
    h1: all('h1').map((n) => textOf(n)).filter(Boolean),
    headings, sections, text, bodyText, units,
    shell: findShell(),
    noindex: /\b(noindex|none)\b/i.test(`${robotsMeta},${String(r.headers['x-robots-tag'] ?? '')}`),
    canonical: resolve(attr(rel('canonical'), 'href'))?.href,
    internalLinks: [...internalLinks], externalLinks,
    jsonLd: { types: ld.types, errors: ld.errors, hiddenFacts: ld.hiddenFacts },
    openGraph: metas('property', 'og:title').length > 0 && metas('property', 'og:image', 'og:description').length > 0,
    favicon: !!rel('icon'),
    lang: !!attr(all('html')[0], 'lang'),
    date: hasTime || DATE.test(text) ? 'visible' : metaDate ? 'metadata' : 'none',
  };
}
