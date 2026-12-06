import { useCallback, useMemo, useRef, type MutableRefObject } from 'react';
import type { ModelVotesPhase } from './model-votes-overlay-model';

interface UseModelVotesTimersOptions {
  disposedRef: MutableRefObject<boolean>;
  phaseRef: MutableRefObject<ModelVotesPhase>;
  rootRef: MutableRefObject<HTMLElement | null>;
  setPhaseRef: MutableRefObject<(next: ModelVotesPhase, instant?: boolean) => void>;
  isHoldingOpen: () => boolean;
  autoCollapseMs: number;
  leaveCollapseMs: number;
}

export function useModelVotesTimers({
  disposedRef,
  phaseRef,
  rootRef,
  setPhaseRef,
  isHoldingOpen,
  autoCollapseMs,
  leaveCollapseMs,
}: UseModelVotesTimersOptions) {
  const introDelayTimerRef = useRef(0);
  const collapseTimerRef = useRef(0);
  const hoverOpenTimerRef = useRef(0);
  const remainingCollapseMsRef = useRef(autoCollapseMs);
  const collapseStartedAtRef = useRef(0);

  const clearIntroTimers = useCallback(() => {
    if (introDelayTimerRef.current) {
      window.clearTimeout(introDelayTimerRef.current);
      introDelayTimerRef.current = 0;
    }
  }, []);

  const clearCollapseTimer = useCallback(() => {
    if (collapseTimerRef.current) {
      window.clearTimeout(collapseTimerRef.current);
      collapseTimerRef.current = 0;
    }
  }, []);

  const clearHoverOpenTimer = useCallback(() => {
    if (hoverOpenTimerRef.current) {
      window.clearTimeout(hoverOpenTimerRef.current);
      hoverOpenTimerRef.current = 0;
    }
  }, []);

  const clearAllTimers = useCallback(() => {
    clearIntroTimers();
    clearCollapseTimer();
    clearHoverOpenTimer();
  }, [clearCollapseTimer, clearHoverOpenTimer, clearIntroTimers]);

  const setCountdownState = useCallback(
    (state: 'running' | 'paused' | 'idle') => {
      if (rootRef.current) rootRef.current.dataset.countdown = state;
    },
    [rootRef],
  );

  const scheduleAutoCollapse = useCallback(
    (delayMs: number) => {
      clearCollapseTimer();
      remainingCollapseMsRef.current = Math.max(400, delayMs);
      if (phaseRef.current !== 'expanded' || disposedRef.current) return;

      if (isHoldingOpen()) {
        setCountdownState('paused');
        return;
      }

      collapseStartedAtRef.current = performance.now();
      setCountdownState('running');
      collapseTimerRef.current = window.setTimeout(() => {
        collapseTimerRef.current = 0;
        if (disposedRef.current || phaseRef.current !== 'expanded') return;
        if (isHoldingOpen()) {
          setCountdownState('paused');
          return;
        }
        setPhaseRef.current('collapsed');
      }, remainingCollapseMsRef.current);
    },
    [clearCollapseTimer, disposedRef, isHoldingOpen, phaseRef, setCountdownState, setPhaseRef],
  );

  const pauseCountdown = useCallback(() => {
    if (phaseRef.current !== 'expanded') return;
    if (collapseTimerRef.current) {
      const elapsed = performance.now() - collapseStartedAtRef.current;
      remainingCollapseMsRef.current = Math.max(600, remainingCollapseMsRef.current - elapsed);
      clearCollapseTimer();
    }
    setCountdownState('paused');
  }, [clearCollapseTimer, phaseRef, setCountdownState]);

  const resumeCountdown = useCallback(
    (minRemainingMs = leaveCollapseMs) => {
      if (phaseRef.current !== 'expanded' || isHoldingOpen()) return;
      const targetMs = Math.max(
        minRemainingMs,
        Math.min(autoCollapseMs, remainingCollapseMsRef.current),
      );
      scheduleAutoCollapse(targetMs);
    },
    [autoCollapseMs, isHoldingOpen, leaveCollapseMs, phaseRef, scheduleAutoCollapse],
  );

  return useMemo(
    () => ({
      introDelayTimerRef,
      collapseTimerRef,
      hoverOpenTimerRef,
      clearIntroTimers,
      clearCollapseTimer,
      clearHoverOpenTimer,
      clearAllTimers,
      setCountdownState,
      scheduleAutoCollapse,
      pauseCountdown,
      resumeCountdown,
    }),
    [
      clearAllTimers,
      clearCollapseTimer,
      clearHoverOpenTimer,
      clearIntroTimers,
      pauseCountdown,
      resumeCountdown,
      scheduleAutoCollapse,
      setCountdownState,
    ],
  );
}
