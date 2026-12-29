import ElementPlus from 'element-plus';
import 'element-plus/dist/index.css';
import 'element-plus/theme-chalk/dark/css-vars.css';
import { createApp } from 'vue';
import { createRouter, createWebHistory } from 'vue-router';
import { api, whenSignedOut } from './api.ts';
import App from './App.vue';
import './style.css';
import Login from './views/Login.vue';
import Settings from './views/Settings.vue';
import SiteDetail from './views/SiteDetail.vue';
import Sites from './views/Sites.vue';

const dark = matchMedia('(prefers-color-scheme: dark)');
const theme = () => document.documentElement.classList.toggle('dark', dark.matches);
dark.addEventListener('change', theme);
theme();

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/login', component: Login },
    { path: '/', component: Sites },
    { path: '/sites/:id(\\d+)', component: SiteDetail },
    { path: '/settings', component: Settings },
    { path: '/:rest(.*)', redirect: '/' },
  ],
});
let signedIn = false;
router.beforeEach(async (to) => {
  if (to.path === '/login') {
    signedIn = false;
    return true;
  }
  if (!signedIn) signedIn = (await api<{ signedIn: boolean }>('GET', '/session')).signedIn;
  return signedIn || { path: '/login', query: { next: to.fullPath } };
});
whenSignedOut(() => void router.push('/login'));

createApp(App).use(router).use(ElementPlus).mount('#app');
