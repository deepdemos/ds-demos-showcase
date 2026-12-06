import { useCallback, type FocusEvent, type MutableRefObject, type PointerEvent } from 'react';
import type { ModelVoteEntry } from '../../model-votes-data';
import type { ModelVotesActiveIndicator } from '../../model-votes-indicator';
import type { useModelVotesDissolve } from './model-votes-overlay-dissolve';
import type { useModelVotesLayout } from './model-votes-overlay-layout';
import {
  AUTO_COLLAPSE_MS,
  HOVER_OPEN_DELAY_MS,
  LEAVE_COLLAPSE_MS,
  type ModelVotesPhase,
} from './model-votes-overlay-model';
import type { useModelVotesTimers } from './model-votes-overlay-timers';

interface UseModelVotesEventsOptions {
  disposedRef: MutableRefObject<boolean>;
  visibleInArchiveRef: MutableRefObject<boolean>;
  phaseRef: MutableRefObject<ModelVotesPhase>;
  pointerInsideRef: MutableRefObject<boolean>;
  lastPointerXRef: MutableRefObject<number>;
  lastPointerYRef: MutableRefObject<number>;
  layoutRef: MutableRefObject<HTMLDivElement | null>;
  activeIndicatorRef: MutableRefObject<ModelVotesActiveIndicator | null>;
  layout: ReturnType<typeof useModelVotesLayout>;
  timers: ReturnType<typeof useModelVotesTimers>;
  dissolve: ReturnType<typeof useModelVotesDissolve>;
  setHoveredIndex: (index: number) => void;
  setPhase: (next: ModelVotesPhase, instantFlyers?: boolean) => void;
  shouldAnimateIndicator: () => boolean;
  isHoldingOpen: () => boolean;
  onSelectModel: (entry: ModelVoteEntry) => void;
}

export function useModelVotesEvents({
  disposedRef,
  visibleInArchiveRef,
  phaseRef,
  pointerInsideRef,
  lastPointerXRef,
  lastPointerYRef,
  layoutRef,
  activeIndicatorRef,
  layout,
  timers,
  dissolve,
  setHoveredIndex,
  setPhase,
  shouldAnimateIndicator,
  isHoldingOpen,
  onSelectModel,
}: UseModelVotesEventsOptions) {
  const handleLayoutPointerEnter = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (disposedRef.current || !visibleInArchiveRef.current || event.pointerType !== 'mouse') {
        return;
      }
      pointerInsideRef.current = true;
      lastPointerXRef.current = event.clientX;
      lastPointerYRef.current = event.clientY;
      if (phaseRef.current === 'expanded') {
        timers.pauseCountdown();
        activeIndicatorRef.current?.noteActivity(
          layout.measureActiveBarRect(),
          shouldAnimateIndicator(),
        );
        return;
      }
      if (phaseRef.current === 'collapsed' && !timers.hoverOpenTimerRef.current) {
        timers.hoverOpenTimerRef.current = window.setTimeout(() => {
          timers.hoverOpenTimerRef.current = 0;
          if (
            !disposedRef.current &&
            visibleInArchiveRef.current &&
            pointerInsideRef.current &&
            phaseRef.current === 'collapsed'
          ) {
            dissolve.stopDissolve();
            setPhase('expanded');
            timers.pauseCountdown();
          }
        }, HOVER_OPEN_DELAY_MS);
      }
    },
    [
      activeIndicatorRef,
      dissolve,
      disposedRef,
      layout,
      lastPointerXRef,
      lastPointerYRef,
      phaseRef,
      pointerInsideRef,
      setPhase,
      shouldAnimateIndicator,
      timers,
      visibleInArchiveRef,
    ],
  );

  const handleLayoutPointerMove = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (disposedRef.current || !visibleInArchiveRef.current || phaseRef.current !== 'expanded') {
        return;
      }
      const dx = event.clientX - lastPointerXRef.current;
      const dy = event.clientY - lastPointerYRef.current;
      if (lastPointerXRef.current >= 0 && Math.hypot(dx, dy) < 2) {
        return;
      }
      lastPointerXRef.current = event.clientX;
      lastPointerYRef.current = event.clientY;
      activeIndicatorRef.current?.noteActivity(
        layout.measureActiveBarRect(),
        shouldAnimateIndicator(),
      );
    },
    [
      activeIndicatorRef,
      disposedRef,
      lastPointerXRef,
      lastPointerYRef,
      layout,
      phaseRef,
      shouldAnimateIndicator,
      visibleInArchiveRef,
    ],
  );

  const handleLayoutPointerLeave = useCallback(() => {
    pointerInsideRef.current = false;
    setHoveredIndex(-1);
    timers.clearHoverOpenTimer();
    if (phaseRef.current === 'expanded') {
      timers.resumeCountdown(LEAVE_COLLAPSE_MS);
    }
  }, [phaseRef, pointerInsideRef, setHoveredIndex, timers]);

  const handleLayoutFocusCapture = useCallback(() => {
    if (disposedRef.current || !visibleInArchiveRef.current || phaseRef.current !== 'expanded') {
      return;
    }
    if (isHoldingOpen()) timers.pauseCountdown();
    else timers.resumeCountdown();
  }, [disposedRef, isHoldingOpen, phaseRef, timers, visibleInArchiveRef]);

  const handleLayoutBlurCapture = useCallback(
    (event: FocusEvent<HTMLDivElement>) => {
      const related = event.relatedTarget;
      if (related instanceof Node && layoutRef.current?.contains(related)) {
        return;
      }
      if (phaseRef.current === 'expanded') {
        timers.resumeCountdown(LEAVE_COLLAPSE_MS);
      }
    },
    [layoutRef, phaseRef, timers],
  );

  const handleToggleClick = useCallback(() => {
    if (disposedRef.current || !visibleInArchiveRef.current) return;
    timers.clearIntroTimers();
    timers.clearHoverOpenTimer();
    dissolve.stopDissolve();
    if (phaseRef.current === 'expanded') {
      setPhase('collapsed');
    } else {
      setPhase('expanded');
      timers.scheduleAutoCollapse(AUTO_COLLAPSE_MS);
    }
  }, [dissolve, disposedRef, phaseRef, setPhase, timers, visibleInArchiveRef]);

  const handleRowPointerEnter = useCallback(
    (index: number, event: PointerEvent<HTMLButtonElement>) => {
      if (event.pointerType === 'mouse') setHoveredIndex(index);
    },
    [setHoveredIndex],
  );

  const handleRowFocus = useCallback(
    (index: number, event: FocusEvent<HTMLButtonElement>) => {
      if (event.currentTarget.matches(':focus-visible')) {
        setHoveredIndex(index);
      }
      activeIndicatorRef.current?.noteActivity(
        layout.measureActiveBarRect(),
        shouldAnimateIndicator(),
      );
    },
    [activeIndicatorRef, layout, setHoveredIndex, shouldAnimateIndicator],
  );

  const handleRowBlur = useCallback(
    (event: FocusEvent<HTMLButtonElement>) => {
      const related = event.relatedTarget;
      if (related instanceof Element && related.closest('.model-vote-row')) {
        return;
      }
      setHoveredIndex(-1);
    },
    [setHoveredIndex],
  );

  const handleRowClick = useCallback(
    (entry: ModelVoteEntry) => {
      if (disposedRef.current || !visibleInArchiveRef.current || phaseRef.current !== 'expanded') {
        return;
      }
      dissolve.stopDissolve();
      onSelectModel(entry);
      if (phaseRef.current === 'expanded') {
        if (isHoldingOpen()) timers.pauseCountdown();
        else timers.scheduleAutoCollapse(AUTO_COLLAPSE_MS);
      }
    },
    [dissolve, disposedRef, isHoldingOpen, onSelectModel, phaseRef, timers, visibleInArchiveRef],
  );

  return {
    handleLayoutPointerEnter,
    handleLayoutPointerMove,
    handleLayoutPointerLeave,
    handleLayoutFocusCapture,
    handleLayoutBlurCapture,
    handleToggleClick,
    handleRowPointerEnter,
    handleRowFocus,
    handleRowBlur,
    handleRowClick,
  };
}
