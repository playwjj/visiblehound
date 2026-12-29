<script setup lang="ts">
import { reactive, ref } from 'vue';
import { api, attempt, type Site } from '../api.ts';
import { t } from '../i18n.ts';

const props = defineProps<{ site?: Site }>();
const emit = defineEmits<{ saved: [id: number] }>();
const s = props.site;
const form = reactive({
  name: s?.name ?? '', url: s?.url ?? '', competitors: s?.competitors.join('\n') ?? '', maxPages: s?.maxPages ?? 50, ownSite: s?.ownSite ?? false, schedule: s?.schedule ?? 'weekly',
  alertDrop: s?.alertDrop ?? 5, alertEmail: s?.alertEmail ?? '', webhook: '', logPattern: s?.logPattern ?? '', cfZoneId: s?.cfZoneId ?? '', cfToken: '',
});
const clear = reactive({ webhook: false, cfToken: false });
const busy = ref(false);
const kept = () => t('已保存，留空则不变', 'Saved; leave empty to keep');

async function save() {
  busy.value = true;
  await attempt(async () => {
    const { webhook, cfToken, ...rest } = form;
    const body = {
      ...rest, name: form.name || form.url.replace(/^https?:\/\//, '').replace(/\/.*$/, ''), competitors: form.competitors.split(/[\s,，]+/).filter(Boolean),
      ...((webhook || clear.webhook) && { webhook: clear.webhook ? '' : webhook }), ...((cfToken || clear.cfToken) && { cfToken: clear.cfToken ? '' : cfToken }),
    };
    const r = await api<{ id: number }>(s ? 'PUT' : 'POST', s ? `/sites/${s.id}` : '/sites', body);
    form.webhook = form.cfToken = '';
    clear.webhook = clear.cfToken = false;
    emit('saved', r.id);
  }, s ? t('已保存', 'Saved') : undefined);
  busy.value = false;
}
const testAlert = () => attempt(async () => {
  const { errors } = await api<{ errors: string[] }>('POST', `/sites/${s!.id}/alert-test`);
  if (errors.length) throw new Error(errors.join('; '));
}, t('测试消息已发出', 'Test message sent'));
</script>

<template>
  <el-form label-position="top" @submit.prevent="save">
    <el-form-item :label="t('网址', 'Address')" required><el-input v-model="form.url" placeholder="example.com" /></el-form-item>
    <el-form-item :label="t('名称', 'Name')"><el-input v-model="form.name" :placeholder="t('留空则用域名', 'Defaults to the domain')" maxlength="120" /></el-form-item>
    <el-form-item :label="t('竞品（最多 3 个，每行一个）', 'Competitors (up to 3, one per line)')"><el-input v-model="form.competitors" type="textarea" :rows="2" /></el-form-item>
    <div class="grid2">
      <el-form-item :label="t('自动复审', 'Repeat audit')">
        <el-radio-group v-model="form.schedule"><el-radio-button value="weekly">{{ t('每周', 'Weekly') }}</el-radio-button><el-radio-button value="daily">{{ t('每天', 'Daily') }}</el-radio-button><el-radio-button value="off">{{ t('关闭', 'Off') }}</el-radio-button></el-radio-group>
      </el-form-item>
      <el-form-item :label="t('最多抽样页数', 'Pages to sample')"><el-input-number v-model="form.maxPages" :min="1" :max="500" /></el-form-item>
    </div>
    <el-form-item><el-checkbox v-model="form.ownSite">{{ t('这是我自己的站点，审计时忽略 robots.txt 对 VisibleHound 的限制', 'This is my own site; audit it even where robots.txt excludes VisibleHound') }}</el-checkbox></el-form-item>

    <template v-if="s">
      <h2>{{ t('变化告警', 'Change alerts') }}</h2>
      <div class="grid2">
        <el-form-item :label="t('Webhook 地址', 'Webhook address')">
          <el-input v-model="form.webhook" :disabled="clear.webhook" :placeholder="s.hasWebhook ? kept() : 'https://'" autocomplete="off" />
          <el-checkbox v-if="s.hasWebhook" v-model="clear.webhook">{{ t('删除已保存的地址', 'Remove the saved address') }}</el-checkbox>
        </el-form-item>
        <el-form-item :label="t('邮箱', 'Email')"><el-input v-model="form.alertEmail" type="email" /><div class="hint">{{ t('需要在服务器设置 SMTP_URL 和 MAIL_FROM', 'Needs SMTP_URL and MAIL_FROM on the server') }}</div></el-form-item>
        <el-form-item :label="t('总分下降多少分时告警', 'Alert when the score falls by')"><el-input-number v-model="form.alertDrop" :min="1" :max="100" /></el-form-item>
        <el-form-item label=" "><el-button @click="testAlert">{{ t('发送测试消息', 'Send test message') }}</el-button></el-form-item>
      </div>

      <h2>{{ t('日志来源', 'Log sources') }}</h2>
      <el-form-item :label="t('挂载目录中的日志文件', 'Log files in the mounted directory')">
        <el-input v-model="form.logPattern" placeholder="nginx/access.log*" />
        <div class="hint">{{ t('相对 LOG_DIR 的路径，文件名可用 *。请包含轮转后的文件（如 access.log*），否则轮转瞬间的几行会漏掉。每 15 分钟增量读取。', 'Path inside LOG_DIR; * works in the file name. Include rotated files (such as access.log*) or lines written just before rotation are missed. Read every 15 minutes.') }}</div>
      </el-form-item>
      <div class="grid2">
        <el-form-item label="Cloudflare Zone ID"><el-input v-model="form.cfZoneId" autocomplete="off" /></el-form-item>
        <el-form-item label="Cloudflare API token">
          <el-input v-model="form.cfToken" type="password" :disabled="clear.cfToken" :placeholder="s.hasCfToken ? kept() : ''" autocomplete="new-password" />
          <el-checkbox v-if="s.hasCfToken" v-model="clear.cfToken">{{ t('删除已保存的 token', 'Remove the saved token') }}</el-checkbox>
        </el-form-item>
      </div>
      <div class="hint" style="margin:-8px 0 18px">{{ t('只需给该 zone 的 Analytics Read 权限。token 加密保存，不会再显示。每 6 小时同步一次。', 'The token needs Analytics Read on this zone only. It is stored encrypted and never shown again. Synced every 6 hours.') }}</div>
    </template>
    <el-button type="primary" native-type="submit" :loading="busy" :disabled="!form.url">{{ s ? t('保存', 'Save') : t('添加并审计', 'Add and audit') }}</el-button>
  </el-form>
</template>
