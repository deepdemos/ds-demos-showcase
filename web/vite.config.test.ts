import { afterEach, expect, test, vi } from 'vitest';

const originalBackendURL = process.env.BACKEND_URL;

afterEach(() => {
  vi.unstubAllEnvs();
  expect(process.env.BACKEND_URL).toBe(originalBackendURL);
});

const expectedPaths = ['/api', '/preview', '/download'];

test('后端代理默认指向 Go 的 8080 端口', async () => {
  vi.stubEnv('BACKEND_URL', undefined);
  const { loadConfigFromFile } = await import('vite');
  const config = await loadConfigFromFile(
    { command: 'serve', mode: 'development' },
    'vite.config.ts',
  );
  expect(config?.config.server?.proxy).toMatchObject({
    '/api': 'http://127.0.0.1:8080',
    '/preview': 'http://127.0.0.1:8080',
    '/download': 'http://127.0.0.1:8080',
  });
});

test('API、预览和下载都跟随 BACKEND_URL', async () => {
  vi.stubEnv('BACKEND_URL', 'http://127.0.0.1:18080');
  const { loadConfigFromFile } = await import('vite');
  const config = await loadConfigFromFile(
    { command: 'serve', mode: 'development' },
    'vite.config.ts',
  );
  for (const path of expectedPaths) {
    expect(config?.config.server?.proxy?.[path]).toBe('http://127.0.0.1:18080');
  }
});
