<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { api, attempt } from '../api.ts';
import { t, time } from '../i18n.ts';

interface Data {
  preferences: { lang: 'zh' | 'en'; brandName: string; brandLogo: string; retentionDays: number; autoUpdateLists: boolean };
  lists: { crawlers: { version: string; count: number; stale: boolean }; ipRanges: { fetchedAt: string | null; lists: number } }; smtp: boolean; logDir: boolean;
}
interface Engine { effort: 'fast' | 'low'; monthlyBudget: number; hasKey: boolean; spent: { usd: number; calls: number } }
const data = ref<Data | null>(null);
const engine = ref<Engine | null>(null);
const key = ref('');
const busy = ref(false);
const pw = reactive({ current: '', password: '' });
const logoInput = ref<HTMLInputElement>();
const load = async () => { [data.value, engine.value] = await Promise.all([api<Data>('GET', '/settings'), api<Engine>('GET', '/engine')]); };
const saveEngine = (clear = false) => attempt(async () => {
  const { effort, monthlyBudget } = engine.value!;
  await api('PUT', '/engine', { effort, monthlyBudget, ...((clear || key.value) && { key: clear ? '' : key.value }) });
  key.value = '';
  engine.value = await api<Engine>('GET', '/engine');
}, t('已保存', 'Saved'));
onMounted(() => attempt(load));
const save = () => attempt(() => api('PUT', '/settings', data.value!.preferences), t('已保存', 'Saved'));
async function refresh() {
  busy.value = true;
  await attempt(async () => {
    const { errors } = await api<{ errors: string[] }>('POST', '/settings/refresh-lists');
    const { lists } = await api<Data>('GET', '/settings');
    data.value!.lists = lists;
    if (errors.length) throw new Error(errors.join('; '));
  }, t('名单已更新', 'Lists updated'));
  busy.value = false;
}
const logo = () => attempt(async () => {
  const f = logoInput.value?.files?.[0];
  if (!f) return;
  if (!/^image\/(png|jpeg|webp|gif)$/.test(f.type) || f.size > 250_000) throw new Error(t('请选择 250 KB 以内的 PNG、JPEG、WebP 或 GIF', 'Choose a PNG, JPEG, WebP or GIF under 250 KB'));
  data.value!.preferences.brandLogo = await new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => no(r.error); r.readAsDataURL(f); });
  logoInput.value!.value = '';
});
const change = async () => { if (await attempt(() => api('POST', '/password', pw), t('密码已更改，其他会话已退出', 'Password changed; other sessions were signed out'))) pw.current = pw.password = ''; };
</script>

<template>
  <h1 style="margin-bottom:16px">{{ t('设置', 'Settings') }}</h1>
  <template v-if="data">
    <div class="card">
      <h2>{{ t('报告', 'Reports') }}</h2>
      <el-form label-position="top" @submit.prevent="save">
        <el-form-item :label="t('报告和告警的语言', 'Language of reports and alerts')"><el-radio-group v-model="data.preferences.lang"><el-radio-button value="zh">中文</el-radio-button><el-radio-button value="en">English</el-radio-button></el-radio-group></el-form-item>
        <div class="grid2">
          <el-form-item :label="t('报告上的品牌名', 'Brand name on reports')"><el-input v-model="data.preferences.brandName" maxlength="80" placeholder="VisibleHound" /></el-form-item>
          <el-form-item label="Logo"><div class="row"><img v-if="data.preferences.brandLogo" :src="data.preferences.brandLogo" alt="" style="max-height:36px;max-width:160px">
            <input ref="logoInput" type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden @change="logo"><el-button @click="logoInput!.click()">{{ t('选择图片', 'Choose image') }}</el-button><el-button v-if="data.preferences.brandLogo" link @click="data.preferences.brandLogo = ''">{{ t('移除', 'Remove') }}</el-button></div></el-form-item>
        </div>
        <el-form-item :label="t('日志统计保留天数', 'Days to keep log statistics')"><el-input-number v-model="data.preferences.retentionDays" :min="30" :max="3650" /></el-form-item>
        <el-form-item><el-checkbox v-model="data.preferences.autoUpdateLists">{{ t('每天自动更新爬虫名单和官方 IP 段（只下载公开文件，不发送任何信息）', 'Update crawler lists and official IP ranges daily (downloads public files only, sends nothing)') }}</el-checkbox></el-form-item>
        <el-button type="primary" native-type="submit">{{ t('保存', 'Save') }}</el-button>
      </el-form>
    </div>
    <div v-if="engine" class="card">
      <h2>{{ t('引用采样', 'Citation sampling') }}</h2>
      <el-form label-position="top" @submit.prevent="saveEngine()">
        <el-form-item label="Perplexity API key"><div class="row" style="width:100%"><el-input v-model="key" type="password" autocomplete="off" :placeholder="engine.hasKey ? t('已保存，留空则不变', 'Saved; leave empty to keep') : 'pplx-…'" style="max-width:420px" /><el-button v-if="engine.hasKey" link @click="saveEngine(true)">{{ t('移除', 'Remove') }}</el-button></div>
          <p class="hint">{{ t('加密保存在你自己的数据库里。采样时只把问题发给 Perplexity 官方 API，费用计入你的 Perplexity 账户。', 'Stored encrypted in your own database. Sampling sends only your questions to the official Perplexity API and is billed to your Perplexity account.') }}</p></el-form-item>
        <div class="grid2">
          <el-form-item :label="t('每月预算（美元，全部站点合计）', 'Monthly budget (USD, all sites together)')"><el-input-number v-model="engine.monthlyBudget" :min="0" :max="10000" :step="1" :precision="2" />
            <p class="hint">{{ t(`本月（UTC）已用约 $${engine.spent.usd.toFixed(3)}，${engine.spent.calls} 次。达到预算就停止并告警。按 API 返回的费用估算累计，以 Perplexity 账单为准；请在那边也设好限额。`, `About $${engine.spent.usd.toFixed(3)} used this month (UTC) in ${engine.spent.calls} calls. Sampling stops and alerts at the budget. Totals add up the cost estimates the API returns; the Perplexity bill is what counts, so set a limit there too.`) }}</p></el-form-item>
          <el-form-item :label="t('回答深度', 'Effort')"><el-radio-group v-model="engine.effort"><el-radio-button value="fast">Fast</el-radio-button><el-radio-button value="low">Low</el-radio-button></el-radio-group>
            <p class="hint">{{ t('Low 会多次搜索再回答；Fast 更便宜。切换后，前后数据不可直接比较。', 'Low searches several times before it answers; Fast is cheaper. Results before and after a change are not directly comparable.') }}</p></el-form-item>
        </div>
        <el-button type="primary" native-type="submit">{{ t('保存', 'Save') }}</el-button>
      </el-form>
    </div>
    <div class="card">
      <h2>{{ t('名单', 'Lists') }}</h2>
      <p>{{ t('爬虫名单', 'Crawler list') }}: {{ data.lists.crawlers.version }} · {{ data.lists.crawlers.count }}<el-tag v-if="data.lists.crawlers.stale" type="warning" size="small" style="margin-left:8px">{{ t('已过期', 'Out of date') }}</el-tag></p>
      <p>{{ t('官方 IP 段', 'Official IP ranges') }}: {{ data.lists.ipRanges.fetchedAt ? time(data.lists.ipRanges.fetchedAt) : t('尚未下载，来访无法验真', 'not downloaded, visits cannot be verified') }}</p>
      <el-button :loading="busy" @click="refresh">{{ t('立即更新', 'Update now') }}</el-button>
      <p class="hint" style="margin-top:12px">{{ t('邮件', 'Email') }}: {{ data.smtp ? t('已配置', 'configured') : t('未配置（SMTP_URL、MAIL_FROM）', 'not configured (SMTP_URL, MAIL_FROM)') }} · {{ t('日志目录', 'Log directory') }}: {{ data.logDir ? t('已挂载', 'mounted') : t('未挂载（LOG_DIR）', 'not mounted (LOG_DIR)') }}</p>
    </div>
    <form class="card" style="display:grid;gap:12px;justify-items:start" @submit.prevent="change">
      <h2 style="margin:0">{{ t('修改密码', 'Change password') }}</h2>
      <el-input v-model="pw.current" type="password" autocomplete="current-password" :placeholder="t('当前密码', 'Current password')" style="max-width:340px" />
      <el-input v-model="pw.password" type="password" autocomplete="new-password" :placeholder="t('新密码（至少 10 位）', 'New password (10 characters or more)')" style="max-width:340px" />
      <el-button native-type="submit" :disabled="!pw.current || pw.password.length < 10">{{ t('修改', 'Change') }}</el-button>
    </form>
  </template>
</template>
