import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'web',
  plugins: [react()],
  base: '/',
  build: {
    // 输出目录刻意不叫 dist：部署工具会排除常见构建产物目录，改名为 site 后
    // 前端产物才会随源码一起上传，线上页面才不会出现「前端未构建」。
    outDir: 'site',
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: 'http://127.0.0.1:8787', changeOrigin: true },
      '/raw': { target: 'http://127.0.0.1:8787', changeOrigin: true },
    },
  },
});
