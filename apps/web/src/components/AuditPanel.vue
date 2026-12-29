<script setup lang="ts">
import type { AuditReport } from '@visiblehound/core';
import { ElMessageBox } from 'element-plus';
import { computed, ref, watch } from 'vue';
import { api, attempt, type AuditRow } from '../api.ts';
import { pick, purpose, t, time } from '../i18n.ts';
import LineChart from './LineChart.vue';

const props = defineProps<{ siteId: number; audits: AuditRow[] }>();
const emit = defineEmits<{ changed: [] }>();
const done = computed(() => props.audits.filter((a) => a.status === 'done'));
const selected = ref<number | null>(null);
const reports = ref<AuditReport[]>([]);
const row = computed(() => done.value.find((a) => a.id === selected.value));
const r = computed(() => reports.value[0]);

watch(done, (now, old) => {
  // Follow new results unless an older audit was opened on purpose.
  if (!row.value || selected.value === old?.[0]?.id) selected.value = now[0]?.id ?? null;
}, { immediate: true });
watch(selected, async (id) => {
  if (id === null) return void (reports.value = []);
  await attempt(async () => {
    const data = await api<AuditReport[]>('GET', `/audits/${id}`);
    if (selected.value === id) reports.value = data;
  });
}, { immediate: true });

const trend = computed(() => {
  const list = [...done.value].reverse().slice(-60);
  return { labels: list.map((a) => (a.finished_at ?? a.created_at).slice(0, 10)), values: list.map((a) => a.total), versions: new Set(list.map((a) => a.tool_version)).size };
});
const GROUPS = [['A', '可抓取性', 'Crawlability', '证据强', 'strong evidence'], ['B', '内容可引用性', 'Citability', '证据中', 'medium evidence'], ['C', '卫生项', 'Hygiene', '卫生', 'hygiene']] as const;
const STATUS = { pass: ['success', '通过', 'Pass'], warn: ['warning', '注意', 'Warning'], fail: ['danger', '未通过', 'Fail'], info: ['info', '信息', 'Info'], unknown: ['info', '无法判断', 'Unknown'] } as const;
const ACCESS = { allowed: ['允许', 'Allowed'], partial: ['部分', 'Partial'], blocked: ['封锁', 'Blocked'], ambiguous: ['有歧义', 'Ambiguous'], unknown: ['未知', 'Unknown'] } as const;
const crawlers = computed(() => r.value?.crawlers.filter((c) => c.core || c.access === 'blocked') ?? []);
const shareUrl = computed(() => (row.value?.share_token ? `${location.origin}/share/${row.value.share_token}` : ''));
const share = (enabled: boolean) => attempt(async () => { await api('POST', `/audits/${selected.value}/share`, { enabled }); emit('changed'); });
const copy = (text: string) => attempt(() => navigator.clipboard.writeText(text), t('已复制', 'Copied'));
async function remove() {
  if (await ElMessageBox.confirm(t('删除这次审计及其分享链接？', 'Delete this audit and its share link?'), { type: 'warning' }).catch(() => null)) await attempt(async () => { await api('DELETE', `/audits/${selected.value}`); emit('changed'); });
}

const fixFile = ref<'robots' | 'llms' | null>(null);
const fixText = ref('');
const training = ref<'allow' | 'block'>('allow');
async function fix(file: 'robots' | 'llms') {
  fixFile.value = file;
  fixText.value = '';
  if (!(await attempt(async () => { fixText.value = (await api<{ text: string }>('GET', `/sites/${props.siteId}/fix?file=${file}&training=${training.value}`)).text; }))) fixFile.value = null;
}
</script>

<template>
  <div v-if="done.length > 1" class="card">
    <LineChart :title="t('可读性分走势', 'Readability score over time')" :labels="trend.labels" :series="[{ name: t('总分', 'Score'), color: 'var(--c1)', values: trend.values }]" :max="100" />
    <p v-if="trend.versions > 1" class="hint">{{ t('期间工具版本有更新，评分规则可能变化，跨版本的分差仅供参考。', 'The tool was updated in this period; differences across versions may come from changed rules.') }}</p>
  </div>
  <div v-if="r && row" class="card">
    <div class="row">
      <el-select v-model="selected" style="width:250px" :aria-label="t('选择审计', 'Choose audit')"><el-option v-for="a in done" :key="a.id" :value="a.id" :label="`${time(a.finished_at)} · ${a.total ?? t('未评分', 'unscored')}`" /></el-select>
      <span class="grow" />
      <a v-for="f in ['html', 'pdf', 'md', 'json']" :key="f" :href="`/api/audits/${row.id}/report.${f}`" target="_blank" rel="noopener">{{ f.toUpperCase() }}</a>
      <el-popover trigger="click" width="380">
        <template #reference><el-button>{{ row.share_token ? t('已分享', 'Shared') : t('分享', 'Share') }}</el-button></template>
        <el-switch :model-value="!!row.share_token" :active-text="t('任何有链接的人都能看这份报告', 'Anyone with the link can read this report')" @change="share(!row.share_token)" />
        <div v-if="shareUrl" class="row" style="margin-top:10px;flex-wrap:nowrap"><el-input :model-value="shareUrl" readonly /><el-button @click="copy(shareUrl)">{{ t('复制', 'Copy') }}</el-button></div>
      </el-popover>
      <el-button @click="remove">{{ t('删除', 'Delete') }}</el-button>
    </div>
    <div class="row scores">
      <div><div class="big">{{ r.total ?? '–' }}</div><div class="muted small">{{ r.total === null ? t('未评分：读不到页面正文', 'Unscored: page content could not be read') : t('总分 / 100（准备程度，不是引用率）', 'of 100 (readiness, not citation rate)') }}</div></div>
      <div v-for="g in GROUPS" :key="g[0]"><div class="mid">{{ r.groups[g[0]].score ?? '–' }}<span class="muted small"> / {{ r.groups[g[0]].max }}</span></div><div class="muted small">{{ g[0] }} {{ t(g[1], g[2]) }} · {{ t(g[3], g[4]) }}</div></div>
    </div>
    <el-alert v-for="v in r.vetoes" :key="v.id" type="error" show-icon :closable="false" :title="`${v.confidence === 'confirmed' ? t('红标', 'Red flag') : t('疑似红标', 'Suspected red flag')}：${pick(v.message)}`" />
    <el-alert v-for="(n, i) in r.notes" :key="i" type="info" :closable="false" :title="pick(n)" />
    <div v-if="reports.length > 1" style="margin-top:16px">
      <h2>{{ t('竞品对比', 'Competitors') }}</h2>
      <el-table :data="reports" size="small">
        <el-table-column :label="t('站点', 'Site')" min-width="200"><template #default="{ row: x }"><span class="path">{{ x.target }}</span></template></el-table-column>
        <el-table-column :label="t('总分', 'Score')" align="right"><template #default="{ row: x }"><b>{{ x.total ?? '–' }}</b></template></el-table-column>
        <el-table-column v-for="g in GROUPS" :key="g[0]" :label="t(g[1], g[2])" align="right"><template #default="{ row: x }">{{ x.groups[g[0]].score ?? '–' }}</template></el-table-column>
        <el-table-column :label="t('红标', 'Red flags')" align="right"><template #default="{ row: x }">{{ x.vetoes.length }}</template></el-table-column>
      </el-table>
    </div>
  </div>
  <template v-if="r">
    <div v-for="g in GROUPS" :key="g[0]" class="card">
      <h2>{{ g[0] }} {{ t(g[1], g[2]) }}</h2>
      <details v-for="c in r.checks.filter((x) => x.group === g[0])" :key="c.id">
        <summary><el-tag size="small" :type="STATUS[c.status][0]">{{ t(STATUS[c.status][1], STATUS[c.status][2]) }}</el-tag><b>{{ pick(c.title) }}</b><span class="muted grow">{{ pick(c.summary) }}</span>
          <span class="small muted">{{ c.weight ? (c.score === null ? t('不计分', 'not scored') : `${+(c.score * c.weight).toFixed(1)} / ${c.weight}`) : t('仅提示', 'informational') }}</span></summary>
        <div class="body"><p v-for="(d, i) in c.details" :key="i" class="path">{{ pick(d) }}</p><p v-if="c.fix"><b>{{ t('怎么改：', 'Fix: ') }}</b>{{ pick(c.fix) }}</p><p v-if="!c.details.length && !c.fix" class="muted">{{ t('没有更多细节', 'No further details') }}</p></div>
      </details>
      <div v-if="g[0] === 'A'" class="row" style="margin-top:14px">
        <el-button @click="fix('robots')">{{ t('生成 robots.txt 片段', 'Generate robots.txt snippet') }}</el-button><el-button @click="fix('llms')">{{ t('生成 llms.txt 草稿', 'Generate llms.txt draft') }}</el-button>
      </div>
    </div>
    <div class="card">
      <h2>{{ t('爬虫准入（robots.txt）', 'Crawler access (robots.txt)') }}</h2>
      <el-table :data="crawlers" size="small">
        <el-table-column prop="token" :label="t('爬虫', 'Crawler')" min-width="170" /><el-table-column prop="vendor" :label="t('厂商', 'Vendor')" min-width="120" />
        <el-table-column :label="t('用途', 'Purpose')" width="130"><template #default="{ row: c }">{{ purpose(c.purpose) }}</template></el-table-column>
        <el-table-column :label="t('判定', 'Access')" width="130"><template #default="{ row: c }"><el-tag size="small" :type="c.access === 'allowed' ? 'success' : c.access === 'blocked' ? 'danger' : 'warning'">{{ t(...(ACCESS[c.access as keyof typeof ACCESS] as unknown as [string, string])) }}</el-tag></template></el-table-column>
      </el-table>
    </div>
  </template>
  <el-dialog :model-value="!!fixFile" :title="`${fixFile}.txt`" width="min(720px, 94vw)" @close="fixFile = null">
    <p class="muted">{{ t('这是草稿，核对后自行放到网站上。', 'This is a draft. Review it before putting it on your site.') }}</p>
    <el-radio-group v-if="fixFile === 'robots'" v-model="training" style="margin-bottom:10px" @change="fix('robots')"><el-radio-button value="allow">{{ t('允许训练爬虫', 'Allow training crawlers') }}</el-radio-button><el-radio-button value="block">{{ t('封锁训练爬虫', 'Block training crawlers') }}</el-radio-button></el-radio-group>
    <el-input v-loading="!fixText" :model-value="fixText" type="textarea" :rows="16" readonly class="mono" />
    <template #footer><el-button type="primary" :disabled="!fixText" @click="copy(fixText)">{{ t('复制', 'Copy') }}</el-button></template>
  </el-dialog>
</template>

<style scoped>
.scores { gap:36px; margin:18px 0; align-items:flex-end } .mid { font-size:24px; font-weight:600; line-height:1.2 }
.el-alert { margin-top:8px } details { border-top:1px solid var(--grid) } summary { display:flex; gap:10px; align-items:baseline; padding:10px 0; cursor:pointer; flex-wrap:wrap } summary::-webkit-details-marker { display:none } summary::before { content:'›'; color:var(--ink2); width:8px; transition:transform .15s } details[open]>summary::before { transform:rotate(90deg) }
@media (max-width:760px) { summary .grow { order:9; flex-basis:100%; padding-left:18px } summary b { flex:1 } .scores { gap:18px 28px } }
.body { padding:0 0 12px 12px; border-left:2px solid var(--grid); margin:0 0 12px 4px } .mono :deep(textarea) { font-family:ui-monospace,Menlo,monospace; font-size:12.5px }
</style>
