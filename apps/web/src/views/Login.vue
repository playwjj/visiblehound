<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, attempt } from '../api.ts';
import { t } from '../i18n.ts';

const route = useRoute();
const router = useRouter();
const setup = ref(false);
const code = ref('');
const password = ref('');
const busy = ref(false);

onMounted(() => attempt(async () => { setup.value = (await api<{ setup: boolean }>('GET', '/session')).setup; }));
async function submit() {
  busy.value = true;
  await attempt(async () => {
    await (setup.value ? api('POST', '/setup', { code: code.value, password: password.value }) : api('POST', '/login', { password: password.value }));
    const next = String(route.query.next ?? '/');
    await router.push(/^\/(?!\/)/.test(next) ? next : '/');
  });
  busy.value = false;
}
</script>

<template>
  <form class="card box" @submit.prevent="submit">
    <h1>{{ setup ? t('首次设置', 'First-time setup') : t('登录', 'Sign in') }}</h1>
    <template v-if="setup">
      <p class="muted">{{ t('初始化码在服务器日志里，用', 'The setup code is in the server log. Find it with') }} <code>docker compose logs visiblehound</code>{{ t(' 查看。', '.') }}</p>
      <label>{{ t('初始化码', 'Setup code') }}<el-input v-model="code" autocomplete="off" name="code" /></label>
    </template>
    <label>{{ setup ? t('设置密码（至少 10 位）', 'Choose a password (10 characters or more)') : t('密码', 'Password') }}
      <el-input v-model="password" type="password" show-password name="password" :autocomplete="setup ? 'new-password' : 'current-password'" /></label>
    <el-button type="primary" native-type="submit" :loading="busy" :disabled="!password || (setup && (password.length < 10 || !code))">{{ setup ? t('完成', 'Finish') : t('登录', 'Sign in') }}</el-button>
  </form>
</template>

<style scoped>
.box { max-width:400px; margin:8vh auto; display:grid; gap:16px } label { display:grid; gap:4px }
</style>
