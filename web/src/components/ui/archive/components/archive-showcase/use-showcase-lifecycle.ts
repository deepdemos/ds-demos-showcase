import { useCallback, useEffect, type MutableRefObject } from 'react';

interface ShowcaseLifecycleOptions {
  runtimeTimersRef: MutableRefObject<Set<number>>;
  focusRafRef: MutableRefObject<number>;
  loadRequestRef: MutableRefObject<AbortController | null>;
}

export function useShowcaseLifecycle({
  runtimeTimersRef,
  focusRafRef,
  loadRequestRef,
}: ShowcaseLifecycleOptions) {
  const scheduleTimeout = useCallback(
    (callback: () => void, delayMs: number) => {
      const id = window.setTimeout(() => {
        runtimeTimersRef.current.delete(id);
        callback();
      }, delayMs);
      runtimeTimersRef.current.add(id);
      return id;
    },
    [runtimeTimersRef],
  );

  useEffect(() => {
    const timers = runtimeTimersRef.current;
    return () => {
      for (const id of timers) window.clearTimeout(id);
      timers.clear();
      if (focusRafRef.current) {
        cancelAnimationFrame(focusRafRef.current);
        focusRafRef.current = 0;
      }
      loadRequestRef.current?.abort();
      loadRequestRef.current = null;
    };
  }, [focusRafRef, loadRequestRef, runtimeTimersRef]);

  return scheduleTimeout;
}
