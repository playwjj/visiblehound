<script setup lang="ts">
import en from 'element-plus/es/locale/lang/en';
import zhCn from 'element-plus/es/locale/lang/zh-cn';
import { useRoute, useRouter } from 'vue-router';
import { api, attempt } from './api.ts';
import { lang, t } from './i18n.ts';

const route = useRoute();
const router = useRouter();
const logout = () => attempt(async () => { await api('POST', '/logout'); await router.push('/login'); });
</script>

<template>
  <el-config-provider :locale="lang === 'zh' ? zhCn : en">
    <header>
      <div class="bar row">
        <router-link to="/" class="brand"><img src="/logo.png" width="22" height="22" alt="">VisibleHound</router-link>
        <span class="grow" />
        <template v-if="route.path !== '/login'">
          <router-link to="/">{{ t('站点', 'Sites') }}</router-link>
          <router-link to="/settings">{{ t('设置', 'Settings') }}</router-link>
        </template>
        <el-button link @click="lang = lang === 'zh' ? 'en' : 'zh'">{{ lang === 'zh' ? 'English' : '中文' }}</el-button>
        <el-button v-if="route.path !== '/login'" link @click="logout">{{ t('退出', 'Sign out') }}</el-button>
      </div>
    </header>
    <main><router-view /></main>
  </el-config-provider>
</template>

<style scoped>
header { background:var(--surface); border-bottom:1px solid var(--grid) }
.bar { max-width:1120px; margin:0 auto; padding:10px 20px }
.brand img { background:#fff; border-radius:5px }
.brand { display:flex; align-items:center; gap:8px; font-weight:650; font-size:16px; color:var(--ink) }
.el-button+.el-button { margin-left:0 }
</style>
