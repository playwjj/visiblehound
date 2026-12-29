<script setup lang="ts">
import { ElMessageBox } from 'element-plus';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, attempt, type AuditRow, type Site } from '../api.ts';
import AuditPanel from '../components/AuditPanel.vue';
import LogPanel from '../components/LogPanel.vue';
import SamplePanel from '../components/SamplePanel.vue';
import SiteForm from '../components/SiteForm.vue';
import { t, time } from '../i18n.ts';

const route = useRoute();
const router = useRouter();
const id = Number(route.params.id);
const site = ref<Site | null>(null);
const audits = ref<AuditRow[]>([]);
const tab = ref(String(route.query.tab ?? 'audit'));
const busy = computed(() => ['queued', 'running'].includes(audits.value[0]?.status ?? ''));
const failed = computed(() => (audits.value[0]?.error ? audits.value[0] : null));
const load = async () => { [site.value, audits.value] = await Promise.all([api<Site>('GET', `/sites/${id}`), api<AuditRow[]>('GET', `/sites/${id}/audits`)]); };
let timer = 0;
let idle = 0;
onMounted(() => {
  void attempt(load);
  timer = window.setInterval(() => { if (!document.hidden && (busy.value || ++idle % 5 === 0)) load().catch(() => undefined); }, 3000);
});
onBeforeUnmount(() => clearInterval(timer));
const run = () => attempt(async () => { await api('POST', `/sites/${id}/audits`); await load(); });
async function remove() {
  if (await ElMessageBox.confirm(t('删除这个站点，以及它的全部审计、日志统计和采样回答？此操作无法撤销。', 'Delete this site with all its audits, log statistics and sampled answers? This cannot be undone.'), { type: 'warning' }).catch(() => null)) await attempt(async () => { await api('DELETE', `/sites/${id}`); await router.push('/'); });
}
</script>

<template>
  <template v-if="site">
    <div class="row" style="margin-bottom:12px">
      <div class="grow"><h1>{{ site.name }}</h1><a :href="site.url" target="_blank" rel="noopener noreferrer" class="path">{{ site.url }}</a><span v-if="site.nextAuditAt" class="muted small"> · {{ t('下次审计', 'Next audit') }} {{ time(site.nextAuditAt) }}</span></div>
      <el-button type="primary" :loading="busy" @click="run">{{ busy ? t('审计中…', 'Auditing…') : t('立即审计', 'Audit now') }}</el-button>
    </div>
    <el-alert v-if="failed" type="error" show-icon :closable="false" :title="`${busy ? t('上次尝试失败，稍后自动重试', 'The last attempt failed; retrying shortly') : t('最近一次审计失败', 'The latest audit failed')}: ${failed.error}`" style="margin-bottom:12px" />
    <el-tabs v-model="tab" @tab-change="(n: any) => router.replace({ query: { tab: n } })">
      <el-tab-pane name="audit" :label="t('审计', 'Audit')" lazy>
        <AuditPanel v-if="audits.some((a) => a.status === 'done')" :site-id="id" :audits="audits" @changed="load" />
        <div v-else class="card muted">{{ busy ? t('正在抓取并分析页面，通常需要几十秒。', 'Fetching and analysing pages; this usually takes under a minute.') : t('还没有完成的审计。', 'No finished audit yet.') }}</div>
      </el-tab-pane>
      <el-tab-pane name="logs" :label="t('日志', 'Logs')" lazy><LogPanel :site="site" @changed="load" /></el-tab-pane>
      <el-tab-pane name="answers" :label="t('AI 回答', 'AI answers')" lazy><SamplePanel :site-id="id" /></el-tab-pane>
      <el-tab-pane name="settings" :label="t('站点设置', 'Site settings')" lazy>
        <div class="card"><SiteForm :site="site" @saved="load" /></div>
        <el-button type="danger" plain @click="remove">{{ t('删除站点', 'Delete site') }}</el-button>
      </el-tab-pane>
    </el-tabs>
  </template>
</template>
