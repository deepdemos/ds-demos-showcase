import { afterEach, expect, it, vi } from 'vitest';
import { assetUrl } from './asset-url';
import { CASSETTE_PATH, takeCassette, warmCassette } from './cassette-preload';

const url = assetUrl(CASSETTE_PATH);
afterEach(() => {
  takeCassette(url);
  vi.unstubAllGlobals();
});
it('场景接手正在下载的默认模型，定制地址不消费预加载', async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2, 3])));
  vi.stubGlobal('fetch', fetcher);
  const request = warmCassette();
  expect(warmCassette('high')).toBe(request);
  expect(fetcher).toHaveBeenCalledWith(url, expect.objectContaining({ priority: 'low' }));
  expect(takeCassette('/custom.glb')).toBeUndefined();
  const bytes = takeCassette(url);
  expect(bytes).toBe(request);
  expect((await bytes)?.byteLength).toBe(3);
  expect(takeCassette(url)).toBeUndefined();
  expect(fetcher).toHaveBeenCalledOnce();
});
it('失败时返回空值，场景可使用原有加载路径', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
  await warmCassette();
  expect(await takeCassette(url)).toBeUndefined();
});

it('直达探索页时立即按高优先级请求模型', async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response(new Uint8Array([1])));
  vi.stubGlobal('fetch', fetcher);
  await warmCassette('high');
  expect(fetcher).toHaveBeenCalledWith(url, expect.objectContaining({ priority: 'high' }));
});
