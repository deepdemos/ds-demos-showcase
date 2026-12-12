import { afterEach, expect, it, vi } from 'vitest';
import { preloadArchiveShowcase } from '@/components/ui/archive-showcase';
import { scheduleExplorePreload } from './preload';

vi.mock('@/components/ui/archive-showcase', () => ({ preloadArchiveShowcase: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('等待页面完成后空闲执行，离开首页时取消', () => {
  let ready: DocumentReadyState = 'loading';
  vi.spyOn(document, 'readyState', 'get').mockImplementation(() => ready);
  const idle = vi.fn().mockReturnValue(7);
  const cancel = vi.fn();
  vi.stubGlobal('requestIdleCallback', idle);
  vi.stubGlobal('cancelIdleCallback', cancel);
  const stop = scheduleExplorePreload();
  expect(idle).not.toHaveBeenCalled();
  ready = 'complete';
  window.dispatchEvent(new Event('load'));
  expect(idle).toHaveBeenCalledOnce();
  stop?.();
  expect(cancel).toHaveBeenCalledWith(7);
  expect(preloadArchiveShowcase).not.toHaveBeenCalled();
});
it('后台等待恢复可见，定时回退只触发一次', () => {
  vi.useFakeTimers();
  vi.stubGlobal('requestIdleCallback', undefined);
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  const stop = scheduleExplorePreload();
  vi.advanceTimersByTime(3000);
  expect(preloadArchiveShowcase).not.toHaveBeenCalled();
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event('visibilitychange'));
  vi.advanceTimersByTime(1500);
  document.dispatchEvent(new Event('visibilitychange'));
  vi.advanceTimersByTime(1500);
  expect(preloadArchiveShowcase).toHaveBeenCalledOnce();
  stop?.();
});
it.each([{ saveData: true }, { effectiveType: '3g' }, { effectiveType: '2g' }])(
  '省流或弱网跳过 %o',
  (connection) => {
    vi.stubGlobal('navigator', { onLine: true, connection });
    expect(scheduleExplorePreload()).toBeUndefined();
  },
);
