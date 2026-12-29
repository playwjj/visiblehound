<script setup lang="ts">
import { ElMessage, ElMessageBox } from 'element-plus';
import { computed, onMounted, ref, watch } from 'vue';
import { api, attempt, type Insights, type LogSource, type Site } from '../api.ts';
import { num, pick, purpose, PURPOSES, t, time } from '../i18n.ts';
import LineChart from './LineChart.vue';

const props = defineProps<{ site: Site }>();
const emit = defineEmits<{ changed: [] }>();
const days = ref(30);
const channel = ref<'log' | 'cloudflare' | undefined>();
const data = ref<Insights | null>(null);
const sources = ref<LogSource[]>([]);
const uploading = ref(false);
const input = ref<HTMLInputElement>();
const load = () => attempt(async () => {
  const q = `days=${days.value}${channel.value ? `&channel=${channel.value}` : ''}`;
  [data.value, sources.value] = await Promise.all([api<Insights>('GET', `/sites/${props.site.id}/insights?${q}`), api<LogSource[]>('GET', `/sites/${props.site.id}/log-sources`)]);
});
onMounted(load);
watch([days, channel], load);

const labels = computed(() => Array.from({ length: data.value?.days ?? 0 }, (_, i) => new Date(Date.parse(data.value!.from) + i * 86_400_000).toISOString().slice(0, 10)));
const covered = computed(() => new Set(data.value?.coverage.map((c) => c.day)));
function perDay(rows: { day: string; hits: number }[]): (number | null)[] {
  const m = new Map<string, number>();
  for (const r of rows) m.set(r.day, (m.get(r.day) ?? 0) + r.hits);
  return labels.value.map((d) => (covered.value.has(d) ? m.get(d) ?? 0 : null));
}
const COLOR = { search: 'var(--c1)', user: 'var(--c2)', training: 'var(--c3)', other: 'var(--c4)' };
const visits = computed(() => PURPOSES.map((p) => ({ name: purpose(p), color: COLOR[p], values: perDay(data.value!.daily.filter((d) => d.purpose === p)) })).filter((s, i) => i === 0 || s.values.some(Boolean)));
const platforms = computed(() => {
  const m = new Map<string, number>();
  for (const r of data.value?.referrals ?? []) m.set(r.platform, (m.get(r.platform) ?? 0) + r.hits);
  return [...m].map(([platform, hits]) => ({ platform, hits })).sort((a, b) => b.hits - a.hits);
});
const sum = (a: { hits: number }[]) => a.reduce((n, x) => n + x.hits, 0);
const short = computed(() => labels.value.map((d) => d.slice(5)));
const LEVEL = { bad: ['error', '问题', 'Problem'], warn: ['warning', '注意', 'Warning'], good: ['success', '正常', 'OK'], info: ['info', '信息', 'Info'] } as const;

async function upload() {
  const files = [...(input.value?.files ?? [])];
  uploading.value = true;
  for (const f of files) await attempt(async () => {
    const r = await api<{ lines: number; skipped: number }>('POST', `/sites/${props.site.id}/log-sources?name=${encodeURIComponent(f.name)}`, f);
    ElMessage.success(t(`${f.name}：读取 ${num(r.lines)} 行，跳过 ${num(r.skipped)} 行`, `${f.name}: read ${num(r.lines)} lines, skipped ${num(r.skipped)}`));
  });
  input.value!.value = '';
  uploading.value = false;
  await load();
}
async function remove(s: LogSource) {
  if (await ElMessageBox.confirm(t(`删除“${s.name}”以及由它统计出的全部数字？`, `Delete "${s.name}" and everything counted from it?`), { type: 'warning' }).catch(() => null)) {
    await attempt(() => api('DELETE', `/sites/${props.site.id}/log-sources/${s.id}`));
    await load();
  }
}
const sync = async () => { if (await attempt(() => api('POST', `/sites/${props.site.id}/log-sync`), t('已排队，约半分钟后刷新', 'Queued; refresh in about half a minute'))) emit('changed'); };
const kind = (k: string) => ({ upload: t('上传', 'Upload'), watch: t('目录', 'Directory'), cloudflare: 'Cloudflare' })[k] ?? k;
</script>

<template>
  <el-alert v-if="site.logError" type="error" show-icon :closable="false" :title="`${t('读取日志失败', 'Reading logs failed')}: ${site.logError}`" class="gap" />
  <el-alert v-if="site.cfError" type="error" show-icon :closable="false" :title="`${t('Cloudflare 同步失败', 'Cloudflare sync failed')}: ${site.cfError}`" class="gap" />
  <template v-if="data">
    <div class="row gap">
      <el-radio-group v-model="days"><el-radio-button v-for="d in [7, 30, 90]" :key="d" :value="d">{{ t(`${d} 天`, `${d} days`) }}</el-radio-button></el-radio-group>
      <el-radio-group v-if="data.channels.length > 1" :model-value="data.channel" @change="(v: any) => (channel = v)"><el-radio-button value="log">{{ t('访问日志', 'Access log') }}</el-radio-button><el-radio-button value="cloudflare">Cloudflare</el-radio-button></el-radio-group>
      <span class="muted small grow">{{ data.channel === 'cloudflare' ? t('来源：Cloudflare 分析，自适应采样的估算值。零不代表没来过。', 'Source: Cloudflare analytics, estimated from adaptive samples. Zero does not mean no visits.') : t('来源：访问日志，逐条计数。被 CDN 缓存或拦截的请求不在源站日志里。日期按 UTC。', 'Source: access log, counted line by line. Requests answered or blocked by a CDN never reach an origin log. Days are UTC.') }}</span>
    </div>
    <template v-if="data.coverage.length">
      <div class="card">
        <h2>{{ t('诊断', 'Diagnosis') }}</h2>
        <el-alert v-for="(f, i) in data.findings" :key="i" :type="LEVEL[f.level][0]" show-icon :closable="false" :title="pick(f.message)" class="finding" />
      </div>
      <div class="card">
        <LineChart :title="t('AI 爬虫每日请求', 'Daily AI crawler requests')" :labels="short" :series="visits" />
        <p class="hint">{{ t(`有数据的天数：${data.coverage.length} / ${data.days}。线条断开处没有日志，不是零。`, `Days with data: ${data.coverage.length} of ${data.days}. Gaps are missing logs, not zero.`) }}<template v-if="data.coverage.some((c) => c.truncated)"> {{ t('部分日期只有不完整的数据。', 'Some days are incomplete.') }}</template></p>
      </div>
      <div class="card">
        <h2>{{ t('按爬虫', 'By crawler') }}</h2>
        <el-table :data="data.crawlers" size="small" :empty-text="t('这段时间没有 AI 爬虫来访', 'No AI crawler visits in this period')">
          <el-table-column prop="token" :label="t('爬虫', 'Crawler')" min-width="150" /><el-table-column :label="t('用途', 'Purpose')" min-width="110"><template #default="{ row }">{{ purpose(row.purpose) }}</template></el-table-column>
          <el-table-column :label="t('请求', 'Requests')" align="right"><template #default="{ row }"><b>{{ num(row.genuine) }}</b></template></el-table-column>
          <el-table-column :label="t('已验真', 'Verified')" align="right"><template #default="{ row }">{{ num(row.verified) }}</template></el-table-column>
          <el-table-column :label="t('成功', 'OK')" align="right"><template #default="{ row }">{{ num(row.ok) }}</template></el-table-column>
          <el-table-column :label="t('被拒', 'Refused')" align="right"><template #default="{ row }">{{ num(row.denied) }}</template></el-table-column>
          <el-table-column label="404" align="right"><template #default="{ row }">{{ num(row.notFound) }}</template></el-table-column>
          <el-table-column label="5xx" align="right"><template #default="{ row }">{{ num(row.serverError) }}</template></el-table-column>
          <el-table-column v-if="data.channel === 'log'" :label="t('冒充', 'Spoofed')" align="right"><template #default="{ row }">{{ num(row.spoofed) }}</template></el-table-column>
        </el-table>
        <p class="hint">{{ data.channel === 'log' ? t('“已验真”= 来源 IP 在厂商当前公布的网段内。没有公布网段的厂商无法验真，仍计入请求。“冒充”不计入请求。', '"Verified" means the address is in the ranges the vendor publishes today. Vendors without published ranges cannot be verified but still count. "Spoofed" is excluded from requests.') : t('“已验真”= Cloudflare 识别为已验证机器人。', '"Verified" means Cloudflare classed it as a verified bot.') }}</p>
      </div>
      <div class="grid2">
        <div class="card"><h2>{{ t('AI 爬虫最常抓的页面', 'Pages crawled most') }}</h2>
          <el-table :data="data.pages" size="small" max-height="340"><el-table-column :label="t('路径', 'Path')" min-width="180"><template #default="{ row }"><span class="path">{{ row.path }}</span></template></el-table-column><el-table-column :label="t('请求', 'Requests')" width="90" align="right"><template #default="{ row }">{{ num(row.hits) }}</template></el-table-column></el-table></div>
        <div class="card"><h2>{{ t('AI 平台带来的访问', 'Visits from AI platforms') }}</h2>
          <p v-if="!data.referralsAvailable" class="muted">{{ t('当前 Cloudflare 套餐不提供来源数据，导入访问日志即可查看。', 'This Cloudflare plan does not expose referrers. Import an access log to see them.') }}</p>
          <template v-else>
            <div class="mid">{{ num(sum(data.referrals)) }}</div>
            <el-table :data="platforms" size="small" :empty-text="t('没有识别到', 'None found')"><el-table-column prop="platform" :label="t('平台', 'Platform')" /><el-table-column :label="t('访问', 'Visits')" align="right"><template #default="{ row }">{{ num(row.hits) }}</template></el-table-column></el-table>
            <p class="hint">{{ t('按来源页识别，是下限：很多 AI 应用不带来源信息。', 'Identified by referrer, so this is a minimum: many AI apps send none.') }}</p>
          </template></div>
      </div>
      <div v-if="data.landing.length" class="card"><h2>{{ t('AI 访客的落地页', 'Landing pages of AI visitors') }}</h2>
        <el-table :data="data.landing" size="small" max-height="300"><el-table-column :label="t('路径', 'Path')"><template #default="{ row }"><span class="path">{{ row.path }}</span></template></el-table-column><el-table-column :label="t('访问', 'Visits')" width="100" align="right"><template #default="{ row }">{{ num(row.hits) }}</template></el-table-column></el-table></div>
    </template>
    <div v-else class="card"><h2>{{ t('这段时间没有日志数据', 'No log data for this period') }}</h2><p class="muted">{{ t('上传访问日志，或在站点设置中配置日志目录或 Cloudflare。', 'Upload an access log, or set up a log directory or Cloudflare in the site settings.') }}</p></div>
    <div class="card">
      <div class="row"><h2 class="grow" style="margin:0">{{ t('日志来源', 'Log sources') }}</h2>
        <el-button v-if="site.logPattern || (site.cfZoneId && site.hasCfToken)" @click="sync">{{ t('立即同步', 'Sync now') }}</el-button>
        <input ref="input" type="file" multiple hidden @change="upload"><el-button type="primary" :loading="uploading" @click="input!.click()">{{ t('上传日志', 'Upload log') }}</el-button></div>
      <p class="hint">{{ t('支持 nginx/Apache combined、JSON 行、Cloudflare Logpush，可为 .gz。只保存按天汇总的数字，不保存原始日志和 IP。', 'nginx/Apache combined, JSON lines or Cloudflare Logpush, optionally .gz. Only daily totals are kept, never raw lines or addresses.') }}</p>
      <el-table v-if="sources.length" :data="sources" size="small">
        <el-table-column :label="t('来源', 'Source')" min-width="200"><template #default="{ row }">{{ kind(row.kind) }} · <span class="path">{{ row.name }}</span><div v-if="row.overlaps.length" style="color:var(--el-color-warning)">{{ t('与其他来源时间重叠，可能重复计数：', 'Overlaps in time with another source, may be counted twice: ') }}{{ row.overlaps.join(', ') }}</div></template></el-table-column>
        <el-table-column :label="t('时间范围', 'Period')" min-width="200"><template #default="{ row }">{{ row.kind === 'cloudflare' ? `${t('同步于', 'Synced')} ${time(row.last_at)}` : `${time(row.first_at)} – ${time(row.last_at)}` }}</template></el-table-column>
        <el-table-column :label="t('行数（跳过）', 'Lines (skipped)')" width="150" align="right"><template #default="{ row }">{{ row.kind === 'cloudflare' ? '–' : `${num(row.line_count)} (${num(row.skipped)})` }}</template></el-table-column>
        <el-table-column width="80" align="right"><template #default="{ row }"><el-button link type="danger" @click="remove(row)">{{ t('删除', 'Delete') }}</el-button></template></el-table-column>
      </el-table>
    </div>
  </template>
</template>

<style scoped>.gap { margin-bottom:16px } .finding { margin-bottom:8px } .mid { font-size:28px; font-weight:600 }</style>
