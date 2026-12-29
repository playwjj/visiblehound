import { Inject, Injectable } from '@nestjs/common';
import type { AuditReport, CrawlerPurpose, L } from '@visiblehound/core';
import { sql } from 'kysely';
import { DB, type Channel, type Db } from './db.ts';
import { Settings } from './settings.ts';

export interface TokenStats {
  token: string; vendor: string; purpose: CrawlerPurpose; core: boolean;
  /** Everything except requests from outside the published address ranges. */
  genuine: number; verified: number; spoofed: number;
  ok: number; denied: number; notFound: number; serverError: number;
}
export interface Finding { level: 'good' | 'info' | 'warn' | 'bad'; token?: string; message: L }

const l = (zh: string, en: string): L => ({ zh, en });
const MIN_DAYS = 7;
/** Only then can a refusal or a success be pinned on the real crawler. */
const allVerified = (s: TokenStats) => s.genuine > 0 && s.verified === s.genuine;

/** Joins what robots.txt and the audit say with what the logs show. Pure, so the rules are testable. */
export function diagnose(report: AuditReport | null, stats: TokenStats[], daysCovered: number, channel: Channel): Finding[] {
  const out: Finding[] = [];
  if (!daysCovered) return [{ level: 'info', message: l('这个口径还没有日志数据', 'No log data in this channel yet') }];
  const by = new Map(stats.map((s) => [s.token, s]));
  const suspected = new Set(report?.vetoes.some((v) => v.id === 'waf-block') ? report.probes.filter((p) => ['blocked', 'challenge'].includes(p.outcome)).map((p) => p.agent) : []);

  const absent: string[] = [];
  for (const c of report?.crawlers.filter((x) => x.core && x.purpose === 'search') ?? []) {
    const s = by.get(c.token);
    const seen = s?.genuine ?? 0;
    if (!seen && c.access === 'allowed') absent.push(c.token);
    if (seen && c.access === 'blocked') out.push({ level: 'info', token: c.token, message: l(`${c.token}：robots.txt 已封锁，仍有 ${seen} 次请求（可能只是读取 robots.txt，或规则刚生效）`, `${c.token}: blocked by robots.txt yet made ${seen} requests (possibly just reading robots.txt, or the rule is new)`) });
    if (s && allVerified(s) && s.ok > s.denied && suspected.has(c.token)) out.push({ level: 'good', token: c.token, message: l(`${c.token}：审计时伪装的 UA 被拦，但日志显示经过验证的真爬虫能正常抓取，可以忽略这条疑似红标`, `${c.token}: the audit's imitation was refused, but logs show the verified crawler getting through. The suspected red flag can be ignored`) });
  }

  if (absent.length && daysCovered >= MIN_DAYS) {
    const names = absent.join(', ');
    out.push({ level: 'warn', message: channel === 'cloudflare'
      ? l(`robots.txt 已放行，但 ${daysCovered} 天内没有采样到：${names}。Cloudflare 数据是采样的，零不等于没来过`, `Allowed by robots.txt but not sampled in ${daysCovered} days: ${names}. Cloudflare data is sampled, so zero does not prove absence`)
      : l(`robots.txt 已放行，但 ${daysCovered} 天内没有真实来访：${names}。可能是请求在 CDN 或 WAF 就被拦下（不会进源站日志），也可能是该引擎尚未发现本站`, `Allowed by robots.txt but no genuine visit in ${daysCovered} days: ${names}. Requests may be stopped at a CDN or WAF before reaching this log, or the engine has not discovered the site`) });
  }
  for (const s of stats) {
    if (s.genuine >= 5 && s.denied / s.genuine >= 0.5) {
      out.push({ level: s.purpose === 'search' ? 'bad' : 'info', token: s.token, message: l(`${s.token}：${s.genuine} 次请求中 ${s.denied} 次被拒绝（401/403/429/503）${allVerified(s) ? '，来源均已验真，确认是真爬虫被拦' : ''}`, `${s.token}: ${s.denied} of ${s.genuine} requests refused (401/403/429/503)${allVerified(s) ? '; all were verified, so the real crawler is being blocked' : ''}`) });
    }
    if (s.genuine >= 5 && s.serverError / s.genuine >= 0.2) out.push({ level: 'bad', token: s.token, message: l(`${s.token}：${s.serverError} 次请求遇到服务器错误`, `${s.token}: ${s.serverError} requests hit server errors`) });
    if (s.genuine >= 10 && s.notFound / s.genuine >= 0.3) out.push({ level: 'warn', token: s.token, message: l(`${s.token}：${s.notFound} 次请求是 404，检查失效链接和 sitemap`, `${s.token}: ${s.notFound} requests ended in 404; check dead links and the sitemap`) });
    if (s.spoofed) out.push({ level: 'info', token: s.token, message: l(`${s.token}：${s.spoofed} 次请求不在官方当前公布的 IP 段内，通常是冒充，已从统计中排除`, `${s.token}: ${s.spoofed} requests came from outside the currently published ranges, usually impostors; they are left out of the statistics`) });
  }
  const rank = { bad: 0, warn: 1, good: 2, info: 3 };
  out.sort((a, b) => rank[a.level] - rank[b.level]);
  if (!report) out.unshift({ level: 'info', message: l('先完成一次审计，才能对照 robots.txt', 'Run an audit first to compare with robots.txt') });
  if (!out.length) out.push({ level: 'good', message: l('没有发现异常', 'Nothing unusual found') });
  return out;
}

@Injectable()
export class Insights {
  constructor(@Inject(DB) private readonly db: Db, @Inject(Settings) private readonly settings: Settings) {}

  async read(siteId: number, days: number, wanted?: Channel) {
    const from = new Date(Date.now() - (days - 1) * 86_400_000).toISOString().slice(0, 10);
    const channels = (await this.db.selectFrom('log_days').select('channel').distinct().where('site_id', '=', siteId).execute()).map((r) => r.channel);
    // The two channels measure different things and overlap, so they are never added together.
    const channel: Channel = wanted ?? (channels.includes('log') || !channels.length ? 'log' : 'cloudflare');
    const hits = () => this.db.selectFrom('crawler_hits').where('site_id', '=', siteId).where('channel', '=', channel).where('day', '>=', from);
    const refs = () => this.db.selectFrom('referral_hits').where('site_id', '=', siteId).where('channel', '=', channel).where('day', '>=', from);
    const sum = sql<string>`SUM(hits)`.as('n');

    const [coverage, groups, daily, pages, referrals, landing, site, audit, list] = await Promise.all([
      this.db.selectFrom('log_days').select(['day', sql<string>`SUM(requests)`.as('requests'), sql<number>`MAX(truncated)`.as('truncated')]).where('site_id', '=', siteId).where('channel', '=', channel).where('day', '>=', from).groupBy('day').orderBy('day').execute(),
      hits().select(['token', 'verified', 'status', sum]).groupBy(['token', 'verified', 'status']).execute(),
      hits().select(['day', 'token', sum]).where('verified', '!=', 'no').groupBy(['day', 'token']).execute(),
      hits().select(['path', sum, sql<number>`COUNT(DISTINCT token)`.as('crawlers')]).where('verified', '!=', 'no').groupBy(['path_hash', 'path']).orderBy('n', 'desc').limit(50).execute(),
      refs().select(['day', 'platform', sum]).groupBy(['day', 'platform']).execute(),
      refs().select(['path', sum]).groupBy(['path_hash', 'path']).orderBy('n', 'desc').limit(50).execute(),
      this.db.selectFrom('sites').select('cf_no_referrals').where('id', '=', siteId).executeTakeFirst(),
      this.db.selectFrom('audits').select('report').where('site_id', '=', siteId).where('status', '=', 'done').orderBy('id', 'desc').limit(1).executeTakeFirst(),
      this.settings.crawlers(),
    ]);

    const info = new Map(list.crawlers.map((c) => [c.token, c]));
    const stats = new Map<string, TokenStats>();
    const statuses: Record<string, number> = {};
    for (const g of groups) {
      const c = info.get(g.token);
      let s = stats.get(g.token);
      if (!s) stats.set(g.token, (s = { token: g.token, vendor: c?.vendor ?? '', purpose: c?.purpose ?? 'other', core: c?.core ?? false, genuine: 0, verified: 0, spoofed: 0, ok: 0, denied: 0, notFound: 0, serverError: 0 }));
      const n = Number(g.n);
      if (g.verified === 'no') {
        s.spoofed += n;
        continue;
      }
      s.genuine += n;
      if (g.verified === 'yes') s.verified += n;
      if (g.status < 400) s.ok += n;
      else if ([401, 403, 429, 503].includes(g.status)) s.denied += n;
      else if (g.status === 404 || g.status === 410) s.notFound += n;
      else if (g.status >= 500) s.serverError += n;
      statuses[g.status] = (statuses[g.status] ?? 0) + n;
    }
    const crawlers = [...stats.values()].sort((a, b) => b.genuine - a.genuine);
    const report = audit?.report ? ((JSON.parse(audit.report) as AuditReport[])[0] ?? null) : null;
    return {
      channel, channels, from, days,
      coverage: coverage.map((c) => ({ day: c.day, requests: Number(c.requests), truncated: !!c.truncated })),
      crawlers, statuses,
      daily: daily.map((d) => ({ day: d.day, token: d.token, purpose: info.get(d.token)?.purpose ?? 'other', hits: Number(d.n) })),
      pages: pages.map((p) => ({ path: p.path, hits: Number(p.n), crawlers: Number(p.crawlers) })),
      referrals: referrals.map((r) => ({ day: r.day, platform: r.platform, hits: Number(r.n) })),
      landing: landing.map((p) => ({ path: p.path, hits: Number(p.n) })),
      referralsAvailable: channel === 'log' || !site?.cf_no_referrals,
      findings: diagnose(report, crawlers, coverage.length, channel),
    };
  }
}
