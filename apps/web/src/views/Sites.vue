<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { api, attempt, type SiteRow } from '../api.ts';
import SiteForm from '../components/SiteForm.vue';
import { t, time } from '../i18n.ts';

const router = useRouter();
const sites = ref<SiteRow[] | null>(null);
const adding = ref(false);
const load = async () => { sites.value = await api('GET', '/sites'); };
let timer = 0;
onMounted(() => {
  void attempt(load);
  timer = window.setInterval(() => { if (!document.hidden) load().catch(() => undefined); }, 10_000);
});
onBeforeUnmount(() => clearInterval(timer));
const created = (id: number) => router.push(`/sites/${id}`);
const delta = (s: SiteRow) => (s.last?.total != null && s.previousTotal != null ? s.last.total - s.previousTotal : 0);
</script>

<template>
  <div class="row" style="margin-bottom:16px"><h1 class="grow">{{ t('站点', 'Sites') }}</h1><el-button type="primary" @click="adding = true">{{ t('添加站点', 'Add site') }}</el-button></div>
  <div v-if="sites && !sites.length" class="card">
    <h2>{{ t('还没有站点', 'No sites yet') }}</h2>
    <p class="muted">{{ t('添加一个网站，VisibleHound 会检查 AI 搜索爬虫能否进入并读懂它。', 'Add a website and VisibleHound checks whether AI search crawlers can reach and read it.') }}</p>
  </div>
  <div v-else class="card" style="padding:4px 8px">
    <el-table v-loading="!sites" :data="sites ?? []" @row-click="(r: SiteRow) => router.push(`/sites/${r.id}`)" style="cursor:pointer">
      <el-table-column :label="t('站点', 'Site')" min-width="240">
        <template #default="{ row }"><router-link :to="`/sites/${row.id}`" @click.stop>{{ row.name }}</router-link><div class="muted small path">{{ row.url }}</div></template>
      </el-table-column>
      <el-table-column :label="t('可读性分', 'Readability')" width="130">
        <template #default="{ row }"><b>{{ row.last ? row.last.total ?? t('未评分', 'Unscored') : '–' }}</b>
          <span v-if="delta(row)" class="muted small"> {{ delta(row) > 0 ? '▲' : '▼' }}{{ Math.abs(delta(row)) }}</span></template>
      </el-table-column>
      <el-table-column :label="t('红标', 'Red flags')" width="120">
        <template #default="{ row }"><el-tag v-if="row.last?.flags.length" type="danger">{{ row.last.flags.length }}</el-tag><span v-else class="muted">{{ row.last ? t('无', 'None') : '–' }}</span></template>
      </el-table-column>
      <el-table-column :label="t('最近审计', 'Last audit')" width="210">
        <template #default="{ row }">
          <span v-if="row.status === 'queued' || row.status === 'running'">{{ t('审计中…', 'Auditing…') }}</span>
          <span v-else-if="row.status === 'failed'" style="color:var(--el-color-danger)">{{ t('失败', 'Failed') }}</span>
          <span v-else>{{ time(row.last?.finished_at) }}</span>
        </template>
      </el-table-column>
    </el-table>
  </div>
  <el-dialog v-model="adding" :title="t('添加站点', 'Add site')" width="min(640px, 94vw)" destroy-on-close><SiteForm @saved="created" /></el-dialog>
</template>
