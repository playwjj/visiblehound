import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

const api = { target: process.env.API_URL ?? 'http://127.0.0.1:8080' };
export default defineConfig({
  plugins: [vue()],
  server: { proxy: { '/api': api, '/share': api } },
  build: { chunkSizeWarningLimit: 1500, assetsInlineLimit: 0 },
});
