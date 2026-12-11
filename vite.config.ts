import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 纯静态构建：dist/ 可整体交给任意静态主机（Nginx / OSS / CDN）。
export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    target: 'es2020',
    sourcemap: false,
  },
});
