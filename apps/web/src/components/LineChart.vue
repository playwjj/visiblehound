<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { num, t } from '../i18n.ts';

/** `null` is "no data" and leaves a gap; it is never drawn as zero. */
const props = defineProps<{ labels: string[]; series: { name: string; color: string; values: (number | null)[] }[]; title: string; max?: number; keyName?: string }>();
const box = ref<HTMLElement>();
const width = ref(600);
const at = ref<number | null>(null);
const table = ref(false);
const H = 220;
const M = { top: 10, right: 14, bottom: 26, left: 44 };
let observer: ResizeObserver | undefined;
onMounted(() => {
  observer = new ResizeObserver(([e]) => { if (e!.contentRect.width) width.value = e!.contentRect.width; });
  observer.observe(box.value!);
});
onBeforeUnmount(() => observer?.disconnect());

const top = computed(() => {
  if (props.max) return props.max;
  const m = Math.max(1, ...props.series.flatMap((s) => s.values.map((v) => v ?? 0)));
  const step = 10 ** Math.floor(Math.log10(m));
  const nice = [1, 2, 4, 5, 10].map((k) => k * step).find((v) => v >= m)!;
  return nice < 4 ? 4 : nice;
});
const ticks = computed(() => [0, 0.25, 0.5, 0.75, 1].map((f) => f * top.value).filter((v) => Number.isInteger(v)));
const x = (i: number) => (props.labels.length < 2 ? (width.value + M.left - M.right) / 2 : M.left + (i * (width.value - M.left - M.right)) / (props.labels.length - 1));
const y = (v: number) => M.top + (1 - v / top.value) * (H - M.top - M.bottom);
const path = (values: (number | null)[]) => values.map((v, i) => (v === null ? '' : `${values[i - 1] == null ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`)).join('');
const alone = (values: (number | null)[], i: number) => values[i] !== null && values[i - 1] == null && values[i + 1] == null;
const shown = computed(() => {
  const every = Math.max(1, Math.ceil((props.labels.length * 78) / Math.max(1, width.value - M.left)));
  return props.labels.map((label, i) => ({ label, i })).filter(({ i }) => i % every === 0);
});
function move(e: PointerEvent) {
  const px = e.clientX - box.value!.getBoundingClientRect().left;
  const n = props.labels.length - 1;
  at.value = n < 1 ? 0 : Math.min(n, Math.max(0, Math.round(((px - M.left) / (width.value - M.left - M.right)) * n)));
}
function key(e: KeyboardEvent) {
  const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
  if (!d) return;
  e.preventDefault();
  at.value = Math.min(props.labels.length - 1, Math.max(0, (at.value ?? (d > 0 ? -1 : props.labels.length)) + d));
}
</script>

<template>
  <div>
    <div class="row head"><h2 class="grow">{{ title }}</h2>
      <template v-if="series.length > 1"><span v-for="s in series" :key="s.name" class="small muted row key"><i :style="{ background: s.color }" />{{ s.name }}</span></template>
      <el-button link size="small" @click="table = !table">{{ table ? t('图表', 'Chart') : t('表格', 'Table') }}</el-button></div>
    <div v-show="!table" ref="box" class="plot" tabindex="0" role="img" :aria-label="title" @pointermove="move" @pointerdown="move" @pointerleave="at = null" @blur="at = null" @keydown="key">
      <svg :width="width" :height="H">
        <g v-for="v in ticks" :key="v"><line :x1="M.left" :x2="width - M.right" :y1="y(v)" :y2="y(v)" class="grid" /><text :x="M.left - 8" :y="y(v) + 4" text-anchor="end">{{ num(v) }}</text></g>
        <text v-for="s in shown" :key="s.i" :x="x(s.i)" :y="H - 6" :text-anchor="s.i === 0 && labels.length > 1 ? 'start' : s.i === labels.length - 1 && labels.length > 1 ? 'end' : 'middle'">{{ s.label }}</text>
        <line v-if="at !== null" :x1="x(at)" :x2="x(at)" :y1="M.top" :y2="H - M.bottom" class="cross" />
        <g v-for="s in series" :key="s.name">
          <path :d="path(s.values)" fill="none" :stroke="s.color" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
          <template v-for="(v, i) in s.values" :key="i"><circle v-if="v !== null && (i === at || alone(s.values, i))" :cx="x(i)" :cy="y(v)" r="4" :fill="s.color" class="dot" /></template>
        </g>
      </svg>
      <div v-if="at !== null" class="tip" :style="x(at) > width / 2 ? { right: `${width - x(at) + 12}px` } : { left: `${x(at) + 12}px` }">
        <b>{{ labels[at] }}</b>
        <div v-for="s in series" :key="s.name" class="row key"><i :style="{ background: s.color }" /><span class="grow">{{ s.name }}</span><b>{{ s.values[at] == null ? t('无数据', 'no data') : num(s.values[at]!) }}</b></div>
      </div>
    </div>
    <el-table v-if="table" :data="labels.map((label, i) => ({ label, i }))" size="small" max-height="260">
      <el-table-column prop="label" :label="keyName ?? t('日期', 'Date')" />
      <el-table-column v-for="s in series" :key="s.name" :label="s.name" align="right"><template #default="{ row }">{{ s.values[row.i] == null ? '–' : num(s.values[row.i]!) }}</template></el-table-column>
    </el-table>
  </div>
</template>

<style scoped>
.head { margin-bottom:6px } .head h2 { margin:0 }
.plot { position:relative; touch-action:pan-y; outline-offset:4px } svg { display:block }
text { font-size:11.5px; fill:var(--ink2) } .grid { stroke:var(--grid) } .cross { stroke:var(--ink2); stroke-dasharray:3 3 } .dot { stroke:var(--surface); stroke-width:2 }
.key { gap:6px; flex-wrap:nowrap } .key i { width:12px; height:3px; border-radius:2px; flex:none }
.tip { position:absolute; top:8px; min-width:150px; background:var(--surface); border:1px solid var(--grid); border-radius:6px; padding:8px 10px; font-size:12.5px; pointer-events:none; box-shadow:0 2px 10px #0002 }
</style>
