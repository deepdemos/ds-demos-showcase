import { afterEach, describe, expect, it, vi } from 'vitest';

const preloader = vi.hoisted(() => ({
  fn: vi.fn(),
  abort: vi.fn(),
}));

vi.mock('@/components/ui/archive-showcase', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui/archive-showcase')>();
  return {
    ...actual,
    abortSpeculativeCassette: preloader.abort,
    preloadArchiveShowcase: preloader.fn,
  };
});

const ok = { moduleLoaded: true, cassetteLoaded: true };

async function loadPreload() {
  vi.resetModules();
  return import('./preload');
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  preloader.fn.mockReset();
  preloader.abort.mockReset();
});

describe('探索页预加载意图', () => {
  it('连续悬停、聚焦、按下、激活等并发意图只发起一次加载，成功后重复意图不再触发', async () => {
    const { requestExplorePreload } = await loadPreload();
    let finish!: (value: typeof ok) => void;
    preloader.fn.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );

    const first = requestExplorePreload('low');
    expect(preloader.fn).toHaveBeenCalledExactlyOnceWith('low');
    expect(requestExplorePreload('low')).toBe(first);
    expect(requestExplorePreload('high')).toBe(first);
    expect(preloader.fn).toHaveBeenCalledOnce();

    finish(ok);
    await first;
    expect(requestExplorePreload('low')).toBeUndefined();
    expect(preloader.fn).toHaveBeenCalledOnce();
  });

  it('加载失败不缓存失败状态，后续明确意图会重试并在成功后去重', async () => {
    const { requestExplorePreload } = await loadPreload();
    preloader.fn
      .mockRejectedValueOnce(new Error('module import failed'))
      .mockResolvedValueOnce({ moduleLoaded: false, cassetteLoaded: true })
      .mockResolvedValueOnce(ok);

    await requestExplorePreload();
    expect(preloader.fn).toHaveBeenCalledTimes(1);
    await requestExplorePreload();
    expect(preloader.fn).toHaveBeenCalledTimes(2);
    await requestExplorePreload();
    expect(preloader.fn).toHaveBeenCalledTimes(3);
    expect(requestExplorePreload()).toBeUndefined();
    expect(preloader.fn).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['离线', { onLine: false }],
    ['Save-Data', { onLine: true, connection: { saveData: true } }],
    ['slow-2g', { onLine: true, connection: { effectiveType: 'slow-2g' } }],
    ['2g', { onLine: true, connection: { effectiveType: '2g' } }],
    ['3g', { onLine: true, connection: { effectiveType: '3g' } }],
  ])('弱网、省流或离线跳过预加载且条件恢复后仍可触发：%s', async (_label, navigatorValue) => {
    const { requestExplorePreload } = await loadPreload();
    vi.stubGlobal('navigator', navigatorValue);
    preloader.fn.mockResolvedValue(ok);

    expect(requestExplorePreload()).toBeUndefined();
    expect(preloader.abort).toHaveBeenCalledOnce();
    expect(preloader.fn).not.toHaveBeenCalled();

    preloader.abort.mockClear();
    vi.stubGlobal('navigator', { onLine: true });
    await requestExplorePreload();
    expect(preloader.abort).not.toHaveBeenCalled();
    expect(preloader.fn).toHaveBeenCalledExactlyOnceWith('low');
  });

  it('后台页签跳过且恢复可见本身不触发，只有新的明确意图才触发一次', async () => {
    const { requestExplorePreload } = await loadPreload();
    preloader.fn.mockResolvedValue(ok);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);

    expect(requestExplorePreload()).toBeUndefined();
    expect(preloader.abort).toHaveBeenCalledOnce();
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('load'));
    expect(preloader.fn).not.toHaveBeenCalled();

    preloader.abort.mockClear();
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(preloader.fn).not.toHaveBeenCalled();

    await requestExplorePreload();
    expect(preloader.abort).not.toHaveBeenCalled();
    expect(preloader.fn).toHaveBeenCalledExactlyOnceWith('low');
  });

  it('无 Network Information API 时保留 onLine 与后台页签降级，并校验 canPreloadExplore', async () => {
    const { canPreloadExplore, requestExplorePreload } = await loadPreload();
    preloader.fn.mockResolvedValue(ok);
    vi.stubGlobal('navigator', { onLine: true });
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    expect(canPreloadExplore()).toBe(true);

    hidden.mockReturnValue(true);
    expect(canPreloadExplore()).toBe(false);
    expect(requestExplorePreload()).toBeUndefined();
    expect(preloader.abort).toHaveBeenCalledOnce();
    expect(preloader.fn).not.toHaveBeenCalled();

    hidden.mockReturnValue(false);
    vi.stubGlobal('navigator', { onLine: false });
    expect(canPreloadExplore()).toBe(false);
    expect(requestExplorePreload()).toBeUndefined();
    expect(preloader.abort).toHaveBeenCalledTimes(2);
    expect(preloader.fn).not.toHaveBeenCalled();
  });

  it.each([
    ['后台页签', true, { onLine: true }],
    ['离线', false, { onLine: false }],
    ['Save-Data', false, { onLine: true, connection: { saveData: true } }],
    ['slow-2g', false, { onLine: true, connection: { effectiveType: 'slow-2g' } }],
    ['2g', false, { onLine: true, connection: { effectiveType: '2g' } }],
    ['3g', false, { onLine: true, connection: { effectiveType: '3g' } }],
  ])(
    '守卫覆盖直达探索页：%s 时不发起并行预加载，恢复后仍立即高优先级加载',
    async (_label, hiddenValue, navigatorValue) => {
      const { preloadExplorePage } = await loadPreload();
      preloader.fn.mockResolvedValue(ok);
      const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(hiddenValue);
      vi.stubGlobal('navigator', navigatorValue);

      expect(() => preloadExplorePage()).not.toThrow();
      expect(preloader.abort).toHaveBeenCalledOnce();
      expect(preloader.fn).not.toHaveBeenCalled();

      preloader.abort.mockClear();
      hidden.mockReturnValue(false);
      vi.stubGlobal('navigator', { onLine: true });
      preloadExplorePage();
      expect(preloader.abort).not.toHaveBeenCalled();
      expect(preloader.fn).toHaveBeenCalledExactlyOnceWith('high', { speculative: false });
    },
  );
});
