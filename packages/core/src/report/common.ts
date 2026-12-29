import { l, type AuditReport, type Check, type Evidence, type GroupId, type L, type Status } from '../types.ts';

export const T = {
  title: l('AI 可读性审计报告', 'AI-readability audit'),
  caveat: l('可读性分 = 准备程度，不是引用率。真实引用率对全行业都是黑盒。', 'The readability score measures readiness, not citation rate. Real citation rates are a black box for the whole industry.'),
  noScore: l('无法评分', 'Not scored'),
  vetoes: l('红标问题（不被总分掩盖）', 'Red flags (not hidden by the score)'),
  suspected: l('疑似', 'suspected'),
  confirmed: l('确定', 'confirmed'),
  fixes: l('修复清单（按证据强度排序）', 'Fix list (strongest evidence first)'),
  noFixes: l('没有需要修复的计分项', 'No scored item needs fixing'),
  checks: l('检查项', 'Checks'),
  crawlers: l('AI 爬虫访问权限（robots.txt）', 'AI crawler access (robots.txt)'),
  pages: l('已检查页面', 'Pages checked'),
  notes: l('说明', 'Notes'),
  compare: l('竞品对比', 'Competitor comparison'),
  check: l('检查项', 'Check'), evidence: l('证据', 'Evidence'), result: l('结果', 'Result'), points: l('得分', 'Points'), total: l('总分', 'Total'),
  crawler: l('爬虫', 'Crawler'), vendor: l('厂商', 'Vendor'), purpose: l('用途', 'Purpose'), access: l('结论', 'Access'), words: l('约词数', 'Words'),
  list: l('爬虫名单', 'Crawler list'), tier: l('B 组判定档位', 'Group B tier'),
  community: l('社区名单中另有被封锁的爬虫', 'Also blocked, from the community list'),
  tierNote: l('规则版与深度判定的分数不可直接比较', 'Rule-based and deep scores are not comparable'),
  weights: l('使用了自定义权重，分数不可与默认权重比较', 'Custom weights were used; scores are not comparable with the defaults'),
  mixedTier: l('对比的报告使用了不同的 B 组档位，B 组分数与总分不可直接比较', 'The compared reports use different group B tiers, so group B and total scores are not directly comparable'),
} satisfies Record<string, L>;

export const GROUP: Record<GroupId, L> = { A: l('A 可抓取性', 'A Crawlability'), B: l('B 内容可引用性', 'B Citable content'), C: l('C 卫生项', 'C Hygiene') };
export const EVIDENCE: Record<Evidence, L> = { strong: l('强', 'strong'), medium: l('中', 'medium'), hygiene: l('卫生', 'hygiene') };
export const STATUS: Record<Status, L> = { pass: l('通过', 'pass'), warn: l('注意', 'warn'), fail: l('未通过', 'fail'), info: l('提示', 'info'), unknown: l('未知', 'unknown') };
export const PURPOSE = { search: l('搜索索引', 'search'), training: l('训练', 'training'), user: l('用户触发', 'user-triggered'), other: l('其他', 'other') };
export const ACCESS = { allowed: l('放行', 'allowed'), partial: l('部分', 'partial'), blocked: l('封锁', 'blocked'), ambiguous: l('因解析器而异', 'parser-dependent'), unknown: l('未知', 'unknown') };

const RANK: Record<Evidence, number> = { strong: 0, medium: 1, hygiene: 2 };
const lost = (c: Check) => c.weight * (1 - (c.score ?? 0));

export function actions(r: AuditReport): Check[] {
  return r.checks.filter((c) => c.fix && c.weight > 0).sort((a, b) => RANK[a.evidence] - RANK[b.evidence] || lost(b) - lost(a));
}

export const pointsOf = (c: Check): string => (!c.weight ? '–' : c.score === null ? `? / ${c.weight}` : `${+(c.weight * c.score).toFixed(1)} / ${c.weight}`);
export const groupText = (r: AuditReport, g: GroupId): string => `${r.groups[g].score ?? '?'} / ${r.groups[g].max}`;
export const tierText = (r: AuditReport): L => (r.deep
  ? l(`LLM 深度判定（${r.deep.model}，${r.deep.pages} 页，${r.deep.inputTokens}+${r.deep.outputTokens} token）`, `LLM deep judgement (${r.deep.model}, ${r.deep.pages} pages, ${r.deep.inputTokens}+${r.deep.outputTokens} tokens)`)
  : l('规则版（代理指标）', 'rule-based (proxy metrics)'));
export const host = (r: AuditReport): string => new URL(r.finalUrl).host;
