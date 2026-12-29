import type { AuditReport, GroupId, L, Lang } from '../types.ts';
import { ACCESS, actions, EVIDENCE, GROUP, groupText, host, pointsOf, PURPOSE, STATUS, T, tierText } from './common.ts';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const CSS = `
:root{--ink:#17211d;--dim:#5d6b65;--line:#dde3df;--bg:#fff;--soft:#f4f6f4;--pass:#1c7a4b;--warn:#946200;--fail:#b3261e;--info:#48617a}
@media screen and (prefers-color-scheme:dark){:root{--ink:#e6ebe8;--dim:#9aa8a1;--line:#33403a;--bg:#121816;--soft:#1b2320;--pass:#62c793;--warn:#e0ac47;--fail:#f28b82;--info:#93b4d3}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.6 system-ui,-apple-system,"PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif}
main{max-width:960px;margin:auto;padding:40px 24px}h1{font-size:28px;line-height:1.25;margin:0;overflow-wrap:anywhere}h2{font-size:19px;margin:36px 0 12px}p{margin:6px 0}
.dim{color:var(--dim)}.logo{display:block;max-height:48px;max-width:220px;margin-bottom:12px}.head{display:flex;gap:32px;justify-content:space-between;align-items:flex-end;flex-wrap:wrap}.score{font-size:56px;line-height:1;font-weight:650;font-variant-numeric:tabular-nums}.score small{font-size:18px;color:var(--dim);font-weight:400}.score.none{font-size:28px}
.groups{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;margin:24px 0 8px}.groups b{display:block;font-size:20px;font-variant-numeric:tabular-nums}.bar{height:6px;background:var(--line);margin-top:6px}.bar i{display:block;height:100%;background:var(--pass)}
.flags{border:2px solid var(--fail);padding:12px 20px;margin-top:24px}.flags h2{margin:0;color:var(--fail)}ul,ol{padding-left:22px;margin:8px 0}li{margin:6px 0;overflow-wrap:anywhere}
.scroll{overflow-x:auto}table{width:100%;border-collapse:collapse;font-size:14px}th,td{text-align:left;vertical-align:top;padding:9px 12px 9px 0;border-bottom:1px solid var(--line)}th{color:var(--dim);font-weight:500}td.n{white-space:nowrap;font-variant-numeric:tabular-nums}
td.u{overflow-wrap:anywhere}.pass,.allowed{color:var(--pass)}.warn,.partial,.ambiguous{color:var(--warn)}.fail,.blocked{color:var(--fail)}.info,.unknown{color:var(--info)}.s,td:last-child:not(.u),th:last-child{white-space:nowrap}.s{font-weight:600}
td ul{font-size:13px;color:var(--dim);padding-left:16px}code{font-family:ui-monospace,Menlo,monospace;font-size:.92em;background:var(--soft);padding:1px 4px}
section+section{margin-top:64px;border-top:3px solid var(--ink);padding-top:32px}
@media(max-width:600px){.groups{grid-template-columns:1fr}main{padding:24px 16px}}
@media print{main{max-width:none;padding:0}body{font-size:11pt}tr,li,.flags{break-inside:avoid}h2{break-after:avoid}section+section{break-before:page;border:0;margin:0;padding:0}.scroll{overflow:visible}}
@page{margin:16mm}`;

/** White-label header. `logo` must be a data: image URL. */
export interface Brand { name?: string; logo?: string }

/** Self-contained page with no scripts; audited sites control some of the text, so everything is escaped. */
export function renderHtml(reports: AuditReport[], lang: Lang, brand: Brand = {}): string {
  const logo = brand.logo && /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(brand.logo) ? `<img class="logo" src="${brand.logo}" alt="">` : '';
  const name = esc(brand.name || 'VisibleHound');
  const t = (x: L) => esc(x[lang]);
  const code = (x: L) => t(x).replace(/`([^`]+)`/g, '<code>$1</code>');
  const G: GroupId[] = ['A', 'B', 'C'];

  const comparison = reports.length < 2 ? '' : `<section><h1>${t(T.compare)}</h1><p class="dim">${t(T.caveat)}</p>${new Set(reports.map((r) => r.contentTier)).size > 1 ? `<p>${t(T.mixedTier)}</p>` : ''}
<div class="scroll"><table><thead><tr><th>${t(T.check)}</th>${reports.map((r) => `<th>${esc(host(r))}</th>`).join('')}</tr></thead><tbody>
<tr><td><b>${t(T.total)}</b></td>${reports.map((r) => `<td><b>${r.total ?? t(T.noScore)}</b></td>`).join('')}</tr>
${G.map((g) => `<tr><td><b>${t(GROUP[g])}</b></td>${reports.map((r) => `<td class="n">${groupText(r, g)}</td>`).join('')}</tr>`).join('')}
${reports[0]!.checks.filter((c) => c.weight).map((c) => `<tr><td>${t(c.title)}</td>${reports.map((r) => { const o = r.checks.find((x) => x.id === c.id); return o ? `<td class="n"><span class="s ${o.status}">${t(STATUS[o.status])}</span> ${pointsOf(o)}</td>` : '<td>–</td>'; }).join('')}</tr>`).join('')}
</tbody></table></div></section>`;

  const one = (r: AuditReport) => {
    const todo = actions(r);
    const extra = r.crawlers.filter((c) => !c.core && c.access === 'blocked').map((c) => esc(c.token));
    return `<section><div class="head"><div>${logo}<p class="dim">${name} · ${t(T.title)}</p><h1>${esc(host(r))}</h1><p class="dim">${esc(r.startedAt.slice(0, 16).replace('T', ' '))} UTC</p></div>
<div class="score${r.total === null ? ' none' : ''}">${r.total === null ? t(T.noScore) : `${r.total}<small> / 100</small>`}</div></div>
<p>${t(T.caveat)}</p>${r.customWeights ? `<p>${t(T.weights)}</p>` : ''}
<div class="groups">${G.map((g) => `<div>${t(GROUP[g])}<b>${groupText(r, g)}</b><div class="bar"><i style="width:${r.groups[g].max ? ((r.groups[g].score ?? 0) / r.groups[g].max) * 100 : 0}%"></i></div></div>`).join('')}</div>
${r.vetoes.length ? `<div class="flags"><h2>${t(T.vetoes)}</h2><ul>${r.vetoes.map((v) => `<li><b>${t(T[v.confidence])}</b> · ${t(v.message)}</li>`).join('')}</ul></div>` : ''}
<h2>${t(T.fixes)}</h2>${todo.length ? `<ol>${todo.map((c) => `<li><b>${t(c.title)}</b> <span class="dim">${t(T.evidence)}: ${t(EVIDENCE[c.evidence])}</span><br>${code(c.fix!)}</li>`).join('')}</ol>` : `<p>${t(T.noFixes)}</p>`}
<h2>${t(T.checks)}</h2><div class="scroll"><table><thead><tr><th>${t(T.check)}</th><th>${t(T.result)}</th><th>${t(T.points)}</th><th>${t(T.evidence)}</th></tr></thead><tbody>
${G.map((g) => `<tr><th colspan="4">${t(GROUP[g])}</th></tr>${r.checks.filter((c) => c.group === g).map((c) => `<tr><td>${t(c.title)}</td><td class="u"><span class="s ${c.status}">${t(STATUS[c.status])}</span> · ${t(c.summary)}${c.details.length ? `<ul>${c.details.map((d) => `<li>${t(d)}</li>`).join('')}</ul>` : ''}</td><td class="n">${pointsOf(c)}</td><td>${t(EVIDENCE[c.evidence])}</td></tr>`).join('')}`).join('')}
</tbody></table></div>
<h2>${t(T.crawlers)}</h2><div class="scroll"><table><thead><tr><th>${t(T.crawler)}</th><th>${t(T.vendor)}</th><th>${t(T.purpose)}</th><th>${t(T.access)}</th></tr></thead><tbody>
${r.crawlers.filter((c) => c.core).map((c) => `<tr><td>${esc(c.token)}</td><td>${esc(c.vendor)}</td><td>${t(PURPOSE[c.purpose])}</td><td class="s ${c.access}">${t(ACCESS[c.access])}</td></tr>`).join('')}</tbody></table></div>
${extra.length ? `<p class="dim">${t(T.community)}: ${extra.join(', ')}</p>` : ''}
<h2>${t(T.pages)} (${r.pages.length})</h2><div class="scroll"><table><thead><tr><th>URL</th><th>HTTP</th><th>${t(T.words)}</th></tr></thead><tbody>${r.pages.map((p) => `<tr><td class="u">${esc(p.url)}</td><td class="n">${p.status || esc(p.error ?? '')}</td><td class="n">${p.units}</td></tr>`).join('')}</tbody></table></div>
<h2>${t(T.notes)}</h2><ul><li>${t(T.list)}: ${esc(r.crawlerList.source)}</li><li>${t(T.tier)}: ${t(tierText(r))}. ${t(T.tierNote)}</li>${r.notes.map((n) => `<li>${t(n)}</li>`).join('')}<li>VisibleHound ${esc(r.tool.version)}</li></ul></section>`;
  };

  return `<!doctype html><html lang="${lang === 'zh' ? 'zh-CN' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"><title>${reports.map((r) => esc(host(r))).join(' / ')} · ${t(T.title)}</title><style>${CSS}</style></head><body><main>${comparison}${reports.map(one).join('')}</main></body></html>\n`;
}
