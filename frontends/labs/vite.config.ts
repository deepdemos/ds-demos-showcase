import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const backendURL = process.env.BACKEND_URL ?? 'http://127.0.0.1:8080';

export default defineConfig({
  // labs 产物统一挂在 /labs/ 前缀下，避免与默认版的 /assets/ 冲突。
  base: '/labs/',
  plugins: [react()],
  server: {
    proxy: {
      '/api': backendURL,
      '/preview': backendURL,
      '/download': backendURL,
      '/_frontend': backendURL,
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
    css: false,
  },
});
