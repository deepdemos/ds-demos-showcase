import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const loader = vi.hoisted(() => ({ ready: false, attempts: 0 }));

vi.mock('./archive', async () => {
  loader.attempts += 1;
  if (!loader.ready) throw new Error('dynamic import rejected');
  const React = await import('react');
  return {
    ArchiveShowcase: () => React.createElement('div', null, 'preloaded scene'),
  };
});

const records = [
  { id: 'example', title: '示例作品', source: 'https://example.test/demos/example' },
];

let React!: typeof import('react');
let testing!: typeof import('@testing-library/react');
let wrapper!: typeof import('./archive-showcase');

beforeEach(async () => {
  vi.resetModules();
  loader.ready = false;
  loader.attempts = 0;
  React = await import('react');
  testing = await import('@testing-library/react');
  wrapper = await import('./archive-showcase');
});

afterEach(() => {
  testing.cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('预加载并发去重、失败可重试、成功后场景复用同一次模块导入与模型请求', async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2, 3])));
  vi.stubGlobal('fetch', fetcher);
  const { ArchiveShowcase, preloadArchiveShowcase } = wrapper;

  const failed = await Promise.all([preloadArchiveShowcase('low'), preloadArchiveShowcase('low')]);
  expect(failed).toEqual([
    { moduleLoaded: false, cassetteLoaded: true },
    { moduleLoaded: false, cassetteLoaded: true },
  ]);
  expect(loader.attempts).toBe(1);
  expect(fetcher).toHaveBeenCalledOnce();

  loader.ready = true;
  const retried = await Promise.all([preloadArchiveShowcase('low'), preloadArchiveShowcase('low')]);
  expect(retried).toEqual([
    { moduleLoaded: true, cassetteLoaded: true },
    { moduleLoaded: true, cassetteLoaded: true },
  ]);
  expect(loader.attempts).toBe(2);
  expect(fetcher).toHaveBeenCalledOnce();

  expect(await preloadArchiveShowcase('low')).toEqual({
    moduleLoaded: true,
    cassetteLoaded: true,
  });
  expect(loader.attempts).toBe(2);
  expect(fetcher).toHaveBeenCalledOnce();

  testing.render(React.createElement(ArchiveShowcase, { records }));
  expect(await testing.screen.findByText('preloaded scene')).toBeInTheDocument();
  expect(loader.attempts).toBe(2);
  expect(fetcher).toHaveBeenCalledOnce();
});
