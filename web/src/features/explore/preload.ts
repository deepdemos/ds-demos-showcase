import { preloadArchiveShowcase } from '@/components/ui/archive-showcase';

function canPreload() {
  const { connection } = navigator as Navigator & {
    connection?: { saveData?: boolean; effectiveType?: string };
  };
  return (
    navigator.onLine !== false &&
    !connection?.saveData &&
    !['slow-2g', '2g', '3g'].includes(connection?.effectiveType ?? '')
  );
}

export function scheduleExplorePreload() {
  let cancel: (() => void) | undefined;
  function run() {
    cancel = undefined;
    if (document.hidden) return;
    cleanup();
    if (canPreload()) void preloadArchiveShowcase();
  }
  function schedule() {
    if (document.hidden || cancel || document.readyState !== 'complete') return;
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(run);
      cancel = () => window.cancelIdleCallback(id);
    } else {
      const id = window.setTimeout(run, 1500);
      cancel = () => window.clearTimeout(id);
    }
  }
  function cleanup() {
    cancel?.();
    window.removeEventListener('load', schedule);
    document.removeEventListener('visibilitychange', schedule);
  }
  if (!canPreload()) return;
  window.addEventListener('load', schedule);
  document.addEventListener('visibilitychange', schedule);
  schedule();
  return cleanup;
}
