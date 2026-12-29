import { ref, watchEffect } from 'vue';

export type Lang = 'zh' | 'en';
const saved = localStorage.getItem('vh-lang');
export const lang = ref<Lang>(saved === 'zh' || saved === 'en' ? saved : navigator.language.startsWith('zh') ? 'zh' : 'en');
watchEffect(() => {
  localStorage.setItem('vh-lang', lang.value);
  document.documentElement.lang = lang.value;
});
export const t = (zh: string, en: string) => (lang.value === 'zh' ? zh : en);
export const pick = (s: { zh: string; en: string }) => s[lang.value];
export const time = (v: string | null | undefined) => (v ? new Date(v).toLocaleString(lang.value === 'zh' ? 'zh-CN' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '–');
export const num = (n: number) => n.toLocaleString(lang.value === 'zh' ? 'zh-CN' : 'en-GB');
export const PURPOSES = ['search', 'user', 'training', 'other'] as const;
export const purpose = (p: string) => ({ search: t('AI 搜索', 'AI search'), user: t('用户触发', 'User-triggered'), training: t('训练', 'Training'), other: t('其他', 'Other') })[p] ?? p;
