import type { AuditReport, GroupId, L, Lang } from '../types.ts';
import { ACCESS, actions, EVIDENCE, GROUP, groupText, host, pointsOf, PURPOSE, STATUS, T, tierText } from './common.ts';

/** Page-controlled text must not break tables or inject markup. */
const esc = (s: string) => s.replace(/[\r\n]+/g, ' ').replace(/([\\`*_[\]<>|])/g, '\\$1');

export function renderMarkdown(reports: AuditReport[], lang: Lang): string {
  const t = (x: L) => x[lang];
  const e = (x: L) => esc(x[lang]);
  const out: string[] = [];
  if (reports.length > 1) {
    out.push(`# ${t(T.compare)}`, '', `> ${t(T.caveat)}`, '');
    if (new Set(reports.map((r) => r.contentTier)).size > 1) out.push(`> ${t(T.mixedTier)}`, '');
    out.push(`| ${t(T.check)} | ${reports.map((r) => esc(host(r))).join(' | ')} |`, `|---|${reports.map(() => '---|').join('')}`);
    out.push(`| **${t(T.total)}** | ${reports.map((r) => `**${r.total ?? t(T.noScore)}**`).join(' | ')} |`);
    for (const g of ['A', 'B', 'C'] as GroupId[]) out.push(`| **${t(GROUP[g])}** | ${reports.map((r) => groupText(r, g)).join(' | ')} |`);
    for (const c of reports[0]!.checks.filter((x) => x.weight)) {
      out.push(`| ${e(c.title)} | ${reports.map((r) => { const o = r.checks.find((x) => x.id === c.id); return o ? `${t(STATUS[o.status])} ${pointsOf(o)}` : '–'; }).join(' | ')} |`);
    }
    out.push('');
  }
  for (const r of reports) {
    out.push(`# ${t(T.title)}: ${esc(host(r))}`, '', `**${r.total ?? t(T.noScore)}${r.total === null ? '' : ' / 100'}** · ${(['A', 'B', 'C'] as GroupId[]).map((g) => `${t(GROUP[g])} ${groupText(r, g)}`).join(' · ')}`, '', `> ${t(T.caveat)}`, '');
    if (r.customWeights) out.push(`> ${t(T.weights)}`, '');
    if (r.vetoes.length) out.push(`## ${t(T.vetoes)}`, '', ...r.vetoes.map((v) => `- **[${t(T[v.confidence])}]** ${e(v.message)}`), '');
    const todo = actions(r);
    out.push(`## ${t(T.fixes)}`, '', ...(todo.length ? todo.map((c, i) => `${i + 1}. **${e(c.title)}** [${t(EVIDENCE[c.evidence])}] ${c.fix![lang]}`) : [t(T.noFixes)]), '');
    out.push(`## ${t(T.checks)}`, '');
    for (const c of r.checks) {
      out.push(`### ${c.group} · ${e(c.title)}`, '', `${t(STATUS[c.status])} · ${pointsOf(c)} · ${t(T.evidence)}: ${t(EVIDENCE[c.evidence])}`, '', e(c.summary), '');
      if (c.details.length) out.push(...c.details.map((d) => `- ${e(d)}`), '');
    }
    out.push(`## ${t(T.crawlers)}`, '', `| ${t(T.crawler)} | ${t(T.vendor)} | ${t(T.purpose)} | ${t(T.access)} |`, '|---|---|---|---|');
    out.push(...r.crawlers.filter((c) => c.core).map((c) => `| ${c.token} | ${esc(c.vendor)} | ${t(PURPOSE[c.purpose])} | ${t(ACCESS[c.access])} |`), '');
    const extra = r.crawlers.filter((c) => !c.core && c.access === 'blocked').map((c) => esc(c.token));
    if (extra.length) out.push(`${t(T.community)}: ${extra.join(', ')}`, '');
    out.push(`## ${t(T.notes)}`, '', `- ${t(T.list)}: ${r.crawlerList.source}`, `- ${t(T.tier)}: ${t(tierText(r))}. ${t(T.tierNote)}`, ...r.notes.map((n) => `- ${e(n)}`), `- VisibleHound ${r.tool.version} · ${r.startedAt} · ${r.pages.length} ${t(T.pages)}`, '');
  }
  return out.join('\n');
}
