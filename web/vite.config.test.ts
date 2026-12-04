import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';

// 模拟事故现场：外部 shell 先导出了 BACKEND_URL 再跑测试。
// 现场必须在文件里自己造——CI 上没有这个预设，直接拿运行时的值当基准，
// 恢复断言就只是在比 undefined 和 undefined：把清理改回裸 delete 也照样绿。
const callerBackendURL = 'http://127.0.0.1:19999';
const outerBackendURL = process.env.BACKEND_URL;

beforeAll(() => {
  process.env.BACKEND_URL = callerBackendURL;
});

afterAll(() => {
  if (outerBackendURL === undefined) delete process.env.BACKEND_URL;
  else process.env.BACKEND_URL = outerBackendURL;
});

afterEach(() => {
  vi.unstubAllEnvs();
  expect(process.env.BACKEND_URL).toBe(callerBackendURL);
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
