<script setup lang="ts">
import { ElMessageBox } from 'element-plus';
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { api, attempt, type Rate, type Sample, type Sampling } from '../api.ts';
import { num, t, time } from '../i18n.ts';
import LineChart from './LineChart.vue';

const props = defineProps<{ siteId: number }>();
const days = ref(90);
const data = ref<Sampling | null>(null);
const form = reactive({ brandTerms: '', schedule: 'off' as Sampling['schedule'], repeats: 3 });
const add = reactive({ texts: '', group: 'category' as 'brand' | 'category' | 'compare' });
const shown = ref<{ text: string; list: Sample[] } | null>(null);
const load = async () => { data.value = await api<Sampling>('GET', `/sites/${props.siteId}/sampling?days=${days.value}`); };
const reset = () => { const d = data.value!; Object.assign(form, { brandTerms: d.brandTerms.join('\n'), schedule: d.schedule, repeats: d.repeats }); };
const busy = computed(() => ['queued', 'running', 'stopping'].includes(data.value?.runs[0]?.status ?? ''));
let timer = 0;
onMounted(async () => {
  if (await attempt(load)) reset();
  timer = window.setInterval(() => { if (busy.value && !document.hidden) load().catch(() => undefined); }, 3000);
});
onBeforeUnmount(() => clearInterval(timer));
watch(days, () => attempt(load));

const GROUPS = { category: () => t('行业词', 'Category'), compare: () => t('对比词', 'Comparison'), brand: () => t('品牌词', 'Brand') };
const pct = (n: number) => `${Math.round(n * 100)}%`;
/** An interval, never a bare percentage: a few answers cannot support one. */
const range = (r: Rate) => (r.n ? `${pct(r.low)}–${pct(r.high)}` : '–');
const money = (n: number) => `$${n < 0.1 ? n.toFixed(3) : n.toFixed(2)}`;
const active = computed(() => data.value?.prompts.filter((p) => p.enabled).length ?? 0);
const calls = computed(() => active.value * (data.value?.repeats ?? 0));
const estimate = computed(() => calls.value * (data.value?.engine.perCall.usd ?? 0));
const trend = computed(() => (data.value?.runs ?? []).filter((r) => r.mentioned.n).reverse());
const line = (k: 'mentioned' | 'cited') => trend.value.map((r) => Math.round((r[k].hits / r[k].n) * 100));

async function start() {
  const d = data.value!;
  const text = t(
    `将向 Perplexity 官方 API 发出 ${calls.value} 次提问，预计约 ${money(estimate.value)}${d.engine.perCall.measured ? '（按最近实际费用估算）' : '（还没有实际数据，按偏高的预留额估算）'}，费用由你的 Perplexity 账户支付。本月已用 ${money(d.engine.spent)} / ${money(d.engine.monthlyBudget)}。`,
    `This sends ${calls.value} questions to Perplexity's official API, about ${money(estimate.value)}${d.engine.perCall.measured ? ' (from recent actual cost)' : ' (no experience yet, so this uses the cautious amount set aside per call)'}, billed to your Perplexity account. Used this month: ${money(d.engine.spent)} of ${money(d.engine.monthlyBudget)}.`);
  if (await ElMessageBox.confirm(text, t('开始采样？', 'Start sampling?'), { confirmButtonText: t('开始', 'Start'), cancelButtonText: t('取消', 'Cancel') }).catch(() => null)) await attempt(async () => { await api('POST', `/sites/${props.siteId}/sampling/run`); await load(); });
}
const stop = () => attempt(async () => { await api('POST', `/sites/${props.siteId}/sampling/stop`); await load(); });
const save = () => attempt(async () => {
  await api('PUT', `/sites/${props.siteId}/sampling`, { brandTerms: form.brandTerms.split(/[\n,，]+/).map((x) => x.trim()).filter(Boolean), schedule: form.schedule, repeats: form.repeats });
  await load();
  reset();
}, t('已保存', 'Saved'));
const addPrompts = () => attempt(async () => {
  await api('POST', `/sites/${props.siteId}/prompts`, { group: add.group, texts: add.texts.split('\n').map((x) => x.trim()).filter(Boolean) });
  add.texts = '';
  await load();
});
const toggle = (id: number, enabled: boolean) => attempt(async () => { await api('PUT', `/prompts/${id}`, { enabled }); await load(); });
async function remove(id: number) {
  if (await ElMessageBox.confirm(t('删除这个问题和它的全部回答？只想暂停的话，关掉开关即可。', 'Delete this question and all its answers? To pause it, switch it off instead.'), { type: 'warning' }).catch(() => null)) await attempt(async () => { await api('DELETE', `/prompts/${id}`); await load(); });
}
const open = (p: { id: number; text: string }) => attempt(async () => { shown.value = { text: p.text, list: await api<Sample[]>('GET', `/prompts/${p.id}/samples`) }; });
const state = (r: Sampling['runs'][number]) => (r.status === 'failed' ? t('失败', 'Failed') : r.stopped === 'budget' ? t('达到预算，已停', 'Stopped at budget') : r.stopped === 'user' ? t('手动停止', 'Stopped') : r.status === 'done' ? t('完成', 'Done') : r.status === 'stopping' ? t('正在停止', 'Stopping') : r.status === 'queued' ? t('排队中', 'Queued') : t('进行中', 'Running'));
</script>

<template>
  <template v-if="data">
    <el-alert v-if="!data.engine.ready" type="info" show-icon :closable="false" class="gap"><template #title>{{ t('采样需要你自己的 Perplexity API key。', 'Sampling needs your own Perplexity API key.') }} <router-link to="/settings">{{ t('去设置', 'Open settings') }}</router-link></template></el-alert>
    <el-alert v-if="data.runs[0]?.error" type="error" show-icon :closable="false" class="gap" :title="`${data.runs[0].status === 'failed' ? t('最近一次采样失败', 'The latest run failed') : t('上次尝试失败，稍后自动继续', 'The last attempt failed; it continues shortly')}: ${data.runs[0].error}`" />
    <div class="row gap">
      <el-radio-group v-model="days"><el-radio-button v-for="d in [30, 90, 365]" :key="d" :value="d">{{ t(`${d} 天`, `${d} days`) }}</el-radio-button></el-radio-group>
      <span class="muted small grow">{{ t('来源：Perplexity Agent API 的抽样提问，是估算。API 的回答不等于用户在 Perplexity 网页或 App 里看到的回答。', 'Source: sampled questions to the Perplexity Agent API; an estimate. API answers are not what people see in the Perplexity site or app.') }}</span>
      <span class="muted small">{{ t('本月', 'This month') }} {{ money(data.engine.spent) }} / {{ money(data.engine.monthlyBudget) }}</span>
      <el-button v-if="busy" :disabled="data.runs[0]!.status === 'stopping'" @click="stop">{{ t('停止', 'Stop') }} ({{ data.runs[0]!.answers }}/{{ data.runs[0]!.planned }})</el-button>
      <el-button v-else type="primary" :disabled="!data.engine.ready || !active" @click="start">{{ t('立即采样', 'Sample now') }}</el-button>
    </div>

    <template v-if="data.runs.length">
      <div class="card">
        <div class="grid2">
          <div v-for="k in (['mentioned', 'cited'] as const)" :key="k">
            <div class="muted">{{ k === 'mentioned' ? t('回答里提到你', 'Answers that mention you') : t('回答引用了你的网站', 'Answers that cite your site') }}</div>
            <div class="big">{{ range(data.summary[k]) }}</div>
            <div class="muted small">{{ t(`${data.summary[k].n} 个回答中 ${data.summary[k].hits} 个，95% 区间`, `${data.summary[k].hits} of ${data.summary[k].n} answers, 95% interval`) }}<el-tag v-if="data.summary[k].n < data.few" type="warning" size="small" style="margin-left:8px">{{ t('样本少，可信度低', 'Few samples, low confidence') }}</el-tag></div>
          </div>
        </div>
        <p class="hint" style="margin-top:14px">{{ t('只统计不含品牌名的问题：问题里已经写了你的名字，回答自然会提到。区间只反映抽样误差，不代表这些问题选得有没有代表性。', 'Counts only questions that do not name your brand, since those that do get it back in the answer. The interval covers sampling error, not how representative your questions are.') }}<template v-if="data.summary.foundOnly"> {{ t(`另有 ${data.summary.foundOnly} 个回答搜到了你的网站，但没有引用。`, `In ${data.summary.foundOnly} more answers your site was found by the search but not cited.`) }}</template><template v-if="data.summary.unsearched"> {{ t(`${data.summary.unsearched} 个回答没有联网搜索，不可能有引用。`, `${data.summary.unsearched} answers were given without a web search, so they could not cite anyone.`) }}</template></p>
      </div>
      <div v-if="trend.length > 1" class="card">
        <LineChart :title="t('每次采样的比例（%）', 'Share per run (%)')" :labels="trend.map((r) => time(r.finished_at ?? r.created_at).split(',')[0]!)" :max="100" :series="[{ name: t('提到', 'Mentioned'), color: 'var(--c1)', values: line('mentioned') }, { name: t('引用', 'Cited'), color: 'var(--c2)', values: line('cited') }]" />
        <p class="hint">{{ t('看趋势，不要看单次涨跌：样本少时波动很大。增删问题或引擎更新后，前后不能直接比较。', 'Read the trend, not single moves: small samples swing a lot. Runs before and after a change of questions or engine version are not directly comparable.') }}</p>
      </div>
    </template>

    <div class="card">
      <h2>{{ t('问题', 'Questions') }}</h2>
      <el-table :data="data.prompts" size="small" :empty-text="t('还没有问题。写下客户会问 AI 的话，每行一个。', 'No questions yet. Write what customers would ask an AI, one per line.')">
        <el-table-column :label="t('问题', 'Question')" min-width="260"><template #default="{ row }"><span class="path">{{ row.text }}</span><div class="muted small">{{ GROUPS[row.group as keyof typeof GROUPS]() }}<template v-if="row.branded && row.group !== 'brand'"> · {{ t('含品牌名，不计入汇总', 'names your brand, left out of the summary') }}</template><template v-if="row.failed"> · {{ t(`${row.failed} 次失败`, `${row.failed} failed`) }}</template></div></template></el-table-column>
        <el-table-column v-for="k in (['mentioned', 'cited'] as const)" :key="k" :label="k === 'mentioned' ? t('提到', 'Mentioned') : t('引用', 'Cited')" min-width="110" align="right"><template #default="{ row }"><template v-if="row[k].n"><b>{{ row[k].hits }}/{{ row[k].n }}</b><div class="muted small">{{ range(row[k]) }}</div></template><template v-else>–</template></template></el-table-column>
        <el-table-column width="190" align="right"><template #default="{ row }"><el-button link type="primary" :disabled="!row.mentioned.n && !row.failed" @click="open(row)">{{ t('回答', 'Answers') }}</el-button><el-button link @click="remove(row.id)">{{ t('删除', 'Delete') }}</el-button><el-switch :model-value="row.enabled" size="small" style="margin-left:10px" :aria-label="t('启用', 'Enabled')" @change="(v: any) => toggle(row.id, v)" /></template></el-table-column>
      </el-table>
      <form style="margin-top:14px" @submit.prevent="addPrompts">
        <el-input v-model="add.texts" type="textarea" :rows="3" :aria-label="t('新问题', 'New questions')" :placeholder="t('每行一个，例如：\n适合小团队的开源网站分析工具有哪些？', 'One per line, for example:\nWhich open-source web analytics tools suit a small team?')" />
        <div class="row" style="margin-top:8px"><el-radio-group v-model="add.group"><el-radio-button v-for="(label, g) in GROUPS" :key="g" :value="g">{{ label() }}</el-radio-button></el-radio-group><el-button native-type="submit" :disabled="!add.texts.trim()">{{ t('添加', 'Add') }}</el-button></div>
        <p class="hint">{{ t('多写不带品牌名的行业词和对比词，品牌词约两成即可。问题文字不能修改，否则前后数据不可比；要改就新增一个。', 'Prefer category and comparison questions without your name; about a fifth can be brand questions. Text cannot be edited, because results before and after would not compare; add a new question instead.') }}</p>
      </form>
    </div>

    <div v-if="data.domains.length" class="card">
      <h2>{{ t('回答引用了谁', 'Who gets cited') }}</h2>
      <el-table :data="data.domains" size="small" max-height="420">
        <el-table-column :label="t('网站', 'Site')" min-width="200"><template #default="{ row }">{{ row.host }}<el-tag v-if="row.own || row.rival" size="small" :type="row.own ? 'success' : 'warning'" style="margin-left:8px">{{ row.own ? t('你', 'You') : t('竞品', 'Competitor') }}</el-tag></template></el-table-column>
        <el-table-column :label="t('引用它的回答', 'Answers citing it')" align="right"><template #default="{ row }"><b>{{ num(row.cited) }}</b> / {{ num(data!.summary.open) }}</template></el-table-column>
        <el-table-column :label="t('搜索到它的回答', 'Answers whose search found it')" align="right"><template #default="{ row }">{{ num(row.found) }}</template></el-table-column>
      </el-table>
    </div>

    <div class="card">
      <h2>{{ t('采样设置', 'Sampling settings') }}</h2>
      <el-form label-position="top" @submit.prevent="save">
        <div class="grid2">
          <el-form-item :label="t('算作“提到”的名称（每行一个，域名自动包含）', 'Names that count as a mention (one per line; your domain is included)')"><el-input v-model="form.brandTerms" type="textarea" :rows="3" /></el-form-item>
          <div>
            <el-form-item :label="t('定时采样', 'Schedule')"><el-radio-group v-model="form.schedule"><el-radio-button value="off">{{ t('关闭', 'Off') }}</el-radio-button><el-radio-button value="weekly">{{ t('每周', 'Weekly') }}</el-radio-button><el-radio-button value="daily">{{ t('每日', 'Daily') }}</el-radio-button></el-radio-group></el-form-item>
            <el-form-item :label="t('每个问题每次问几遍', 'Times to ask each question per run')"><el-input-number v-model="form.repeats" :min="1" :max="10" /></el-form-item>
          </div>
        </div>
        <p class="hint">{{ t(`现有 ${active} 个启用的问题 × ${form.repeats} 遍 = 每次 ${active * form.repeats} 次提问，约 ${money(active * form.repeats * data.engine.perCall.usd)}。`, `${active} active questions × ${form.repeats} = ${active * form.repeats} calls per run, about ${money(active * form.repeats * data.engine.perCall.usd)}.`) }}<template v-if="form.schedule !== 'off'"> {{ t('开启后会马上采样一次。', 'Switching the schedule on samples right away.') }}</template><template v-if="data.nextAt"> {{ t('下次', 'Next') }}: {{ time(data.nextAt) }}</template></p>
        <el-button native-type="submit">{{ t('保存', 'Save') }}</el-button>
      </el-form>
    </div>

    <div v-if="data.runs.length" class="card">
      <h2>{{ t('采样记录', 'Runs') }}</h2>
      <el-table :data="data.runs" size="small" max-height="320">
        <el-table-column :label="t('时间', 'Time')" min-width="150"><template #default="{ row }">{{ time(row.created_at) }}</template></el-table-column>
        <el-table-column :label="t('状态', 'Status')" min-width="130"><template #default="{ row }">{{ state(row) }}</template></el-table-column>
        <el-table-column :label="t('回答 / 计划', 'Answers / planned')" align="right"><template #default="{ row }">{{ row.answers }} / {{ row.planned }}</template></el-table-column>
      </el-table>
      <p class="hint" style="margin-top:8px">{{ t('引擎版本', 'Engine versions') }}: {{ data.versions.map((v) => `${v.model} · ${v.effort} (${v.n})`).join('; ') || '–' }}</p>
    </div>
  </template>

  <el-dialog :model-value="!!shown" :title="shown?.text" width="min(820px, 94vw)" @close="shown = null">
    <p class="muted small">{{ t('最近 50 个原始回答。', 'The latest 50 raw answers.') }}</p>
    <details v-for="(s, i) in shown?.list" :key="s.id" :open="i === 0">
      <summary>{{ time(s.created_at) }} <el-tag v-if="!s.ok" size="small" type="danger">{{ t('失败', 'Failed') }}</el-tag><template v-else><el-tag size="small" :type="s.mentioned ? 'success' : 'info'">{{ s.mentioned ? t('提到', 'Mentioned') : t('未提到', 'Not mentioned') }}</el-tag> <el-tag size="small" :type="s.cited ? 'success' : 'info'">{{ s.cited ? t('引用', 'Cited') : t('未引用', 'Not cited') }}</el-tag></template><span class="muted small"> {{ s.model }}<template v-if="s.cost !== null"> · ${{ s.cost.toFixed(4) }}</template></span></summary>
      <p v-if="s.error" class="muted">{{ s.error }}</p>
      <div class="answer">{{ s.answer }}</div>
      <ul class="small"><li v-for="x in [...s.sources].sort((a, b) => +b.cited - +a.cited)" :key="x.url" class="path" :class="{ muted: !x.cited }"><b v-if="x.cited">{{ t('引用', 'Cited') }} · </b><a :href="x.url" target="_blank" rel="noopener noreferrer nofollow">{{ x.title || x.url }}</a></li></ul>
    </details>
  </el-dialog>
</template>

<style scoped>
.gap { margin-bottom:16px } .big { font-size:32px }
details { border-top:1px solid var(--grid); padding:8px 0 } summary { cursor:pointer } .answer { white-space:pre-wrap; overflow-wrap:anywhere; margin:10px 0 }
</style>
