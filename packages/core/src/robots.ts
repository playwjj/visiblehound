/** robots.txt per RFC 9309: case-insensitive product tokens, merged groups, longest match, Allow wins ties. */

interface Rule { allow: boolean; path: string }
interface Group { agents: string[]; rules: Rule[]; crawlDelay?: number }

export interface Robots { groups: Group[]; sitemaps: string[]; contentSignals: Record<string, string>; ruleLines: number }

/**
 * `strict` follows RFC 9309 / Google: only Allow and Disallow end a run of User-agent lines, so
 * "User-agent: A, Crawl-delay: 10, User-agent: B, Disallow: /" blocks A as well. Many other
 * parsers let Crawl-delay end the run. We evaluate both and report disagreement.
 */
export function parseRobots(text: string, strict = false): Robots {
  const out: Robots = { groups: [], sitemaps: [], contentSignals: {}, ruleLines: 0 };
  let current: Group | undefined;
  let open = false;
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    const m = /^([\w-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (key === 'user-agent') {
      out.ruleLines++;
      if (!open || !current) out.groups.push((current = { agents: [], rules: [] }));
      open = true;
      current.agents.push(value.split('/')[0]!.trim().toLowerCase());
    } else if (key === 'allow' || key === 'disallow') {
      out.ruleLines++;
      open = false;
      if (current && value) current.rules.push({ allow: key === 'allow', path: value });
    } else if (key === 'crawl-delay') {
      if (current && Number.isFinite(Number(value)) && value) current.crawlDelay = Number(value);
      if (!strict) open = false;
    } else if (key === 'sitemap') {
      if (value) out.sitemaps.push(value);
    } else if (key === 'content-signal' && (!current || current.agents.includes('*'))) {
      for (const part of value.split(',')) {
        const [k, v] = part.split('=').map((s) => s.trim().toLowerCase());
        if (k && v) out.contentSignals[k] = v;
      }
    }
  }
  return out;
}

export function groupsFor(robots: Robots, token: string): Group[] {
  const t = token.toLowerCase();
  const own = robots.groups.filter((g) => g.agents.includes(t));
  return own.length ? own : robots.groups.filter((g) => g.agents.includes('*'));
}

/** Linear-time wildcard match; a backtracking regex would let a hostile robots.txt hang the audit. */
export function pathMatches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith('$');
  const parts = (anchored ? pattern.slice(0, -1) : pattern).split('*');
  if (!path.startsWith(parts[0]!)) return false;
  let pos = parts[0]!.length;
  if (parts.length === 1) return !anchored || pos === path.length;
  for (const part of parts.slice(1, -1)) {
    const i = path.indexOf(part, pos);
    if (i < 0) return false;
    pos = i + part.length;
  }
  const last = parts.at(-1)!;
  if (anchored) return path.length - last.length >= pos && path.endsWith(last);
  return path.indexOf(last, pos) >= 0;
}

export function isAllowed(robots: Robots, token: string, url: string): boolean {
  const u = new URL(url);
  const path = u.pathname + u.search;
  let best: Rule | undefined;
  for (const rule of groupsFor(robots, token).flatMap((g) => g.rules)) {
    if (!pathMatches(rule.path, path)) continue;
    if (!best || rule.path.length > best.path.length || (rule.path.length === best.path.length && rule.allow)) best = rule;
  }
  return best?.allow ?? true;
}

export function crawlDelay(robots: Robots, token: string): number | undefined {
  return groupsFor(robots, token).map((g) => g.crawlDelay).find((d) => d !== undefined);
}
