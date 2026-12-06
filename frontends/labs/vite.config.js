import { defineConfig } from 'vite';

export default defineConfig({
  // 产物与资源都必须落在 /labs/ 下：默认版继续独占 / 与 /assets/。
  base: '/labs/',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
