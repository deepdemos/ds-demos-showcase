import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { MIST_HIDE_DURATION_MS, MIST_RETURN_DURATION_MS } from '../../mist-etch-dissolve';
import type { ModelProvider } from '../../model-provider';
import type { ModelVoteEntry } from '../../model-votes-data';
import { ModelVotesActiveIndicator } from '../../model-votes-indicator';
import { useEtchMaskHandle } from './shared';
import { useModelVotesDissolve } from './model-votes-overlay-dissolve';
import { useModelVotesEvents } from './model-votes-overlay-events';
import { useModelVotesIndicator } from './model-votes-overlay-indicator';
import { useModelVotesLayout } from './model-votes-overlay-layout';
import {
  AUTO_COLLAPSE_MS,
  INTRO_DISSOLVE_DELAY_MS,
  INTRO_DISSOLVE_DURATION_MS,
  LEAVE_COLLAPSE_MS,
  MAX_VISIBLE_MODELS,
  type ModelVotesOverlayProps,
  type ModelVotesPhase,
} from './model-votes-overlay-model';
import { useModelVotesTimers } from './model-votes-overlay-timers';

export function useModelVotesOverlayController({
  entries: rawEntries,
  activeSortId,
  resolveProviderUrl,
  shouldAnimate,
  onSelectModel,
}: ModelVotesOverlayProps) {
  const uid = useId().replace(/:/g, '');
  const entries = useMemo(
    () => rawEntries.slice(0, MAX_VISIBLE_MODELS).map((entry) => ({ ...entry })),
    [rawEntries],
  );

  const rootRef = useRef<HTMLElement | null>(null);
  const stageWrapRef = useRef<HTMLDivElement | null>(null);
  const layoutRef = useRef<HTMLDivElement | null>(null);
  const barRef = useRef<HTMLButtonElement | null>(null);
  const barMetaRef = useRef<HTMLSpanElement | null>(null);
  const stackAnchorRef = useRef<HTMLSpanElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const flyersLayerRef = useRef<HTMLDivElement | null>(null);
  const activeBarRef = useRef<HTMLSpanElement | null>(null);

  const rowButtonRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const iconSlotRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const infoRefs = useRef<(HTMLDivElement | null)[]>([]);
  const flyerRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const flyerInnerRefs = useRef<(HTMLSpanElement | null)[]>([]);

  const headerMask = useEtchMaskHandle(`model-votes-bar-mask-${uid}`, 10, 4, 31);
  const iconMask0 = useEtchMaskHandle(`model-votes-icon-mask-${uid}-0`, 5, 5, 101);
  const iconMask1 = useEtchMaskHandle(`model-votes-icon-mask-${uid}-1`, 5, 5, 118);
  const iconMask2 = useEtchMaskHandle(`model-votes-icon-mask-${uid}-2`, 5, 5, 135);
  const iconMask3 = useEtchMaskHandle(`model-votes-icon-mask-${uid}-3`, 5, 5, 152);
  const iconMask4 = useEtchMaskHandle(`model-votes-icon-mask-${uid}-4`, 5, 5, 169);
  const iconMask5 = useEtchMaskHandle(`model-votes-icon-mask-${uid}-5`, 5, 5, 186);
  const infoMask0 = useEtchMaskHandle(`model-votes-info-mask-${uid}-0`, 10, 5, 211);
  const infoMask1 = useEtchMaskHandle(`model-votes-info-mask-${uid}-1`, 10, 5, 234);
  const infoMask2 = useEtchMaskHandle(`model-votes-info-mask-${uid}-2`, 10, 5, 257);
  const infoMask3 = useEtchMaskHandle(`model-votes-info-mask-${uid}-3`, 10, 5, 280);
  const infoMask4 = useEtchMaskHandle(`model-votes-info-mask-${uid}-4`, 10, 5, 303);
  const infoMask5 = useEtchMaskHandle(`model-votes-info-mask-${uid}-5`, 10, 5, 326);

  const iconMasks = useMemo(
    () => [iconMask0, iconMask1, iconMask2, iconMask3, iconMask4, iconMask5],
    [iconMask0, iconMask1, iconMask2, iconMask3, iconMask4, iconMask5],
  );
  const infoMasks = useMemo(
    () => [infoMask0, infoMask1, infoMask2, infoMask3, infoMask4, infoMask5],
    [infoMask0, infoMask1, infoMask2, infoMask3, infoMask4, infoMask5],
  );
  const allMasks = useMemo(
    () => [headerMask, ...iconMasks, ...infoMasks],
    [headerMask, iconMasks, infoMasks],
  );

  const activeIndicatorRef = useRef<ModelVotesActiveIndicator | null>(null);
  const prewarmedImagesRef = useRef(new Map<ModelProvider, HTMLImageElement>());

  const [phase, setPhaseState] = useState<ModelVotesPhase>('hidden');
  const [hoveredIndex, setHoveredIndexState] = useState(-1);

  const entriesRef = useRef<readonly ModelVoteEntry[]>(entries);
  entriesRef.current = entries;
  const activeIdRef = useRef<string | null>(activeSortId);
  activeIdRef.current = activeSortId;
  const shouldAnimateRef = useRef(shouldAnimate);
  shouldAnimateRef.current = shouldAnimate;
  const resolveProviderUrlRef = useRef(resolveProviderUrl);
  resolveProviderUrlRef.current = resolveProviderUrl;

  const phaseRef = useRef<ModelVotesPhase>('hidden');
  const visibleInArchiveRef = useRef(true);
  const activatedRef = useRef(false);
  const lastPointerXRef = useRef(-1);
  const lastPointerYRef = useRef(-1);
  const pointerInsideRef = useRef(false);
  const externalPausedRef = useRef(false);
  const disposedRef = useRef(false);

  const layout = useModelVotesLayout({
    disposedRef,
    visibleInArchiveRef,
    phaseRef,
    activeIdRef,
    entriesRef,
    rootRef,
    stageWrapRef,
    stackAnchorRef,
    flyersLayerRef,
    rowButtonRefs,
    iconSlotRefs,
    flyerRefs,
  });
  const indicatorController = useModelVotesIndicator({
    disposedRef,
    visibleInArchiveRef,
    phaseRef,
    activeIdRef,
    entriesRef,
    rootRef,
    shouldAnimateRef,
    activeIndicatorRef,
    layout,
    setHoveredIndexState,
  });

  const isHoldingOpen = useCallback(() => {
    const focused = document.activeElement;
    return (
      pointerInsideRef.current ||
      externalPausedRef.current ||
      Boolean(focused?.matches(':focus-visible') && layoutRef.current?.contains(focused))
    );
  }, []);

  const setPhaseRef = useRef<(next: ModelVotesPhase, instant?: boolean) => void>(() => {});
  const timers = useModelVotesTimers({
    disposedRef,
    phaseRef,
    rootRef,
    setPhaseRef,
    isHoldingOpen,
    autoCollapseMs: AUTO_COLLAPSE_MS,
    leaveCollapseMs: LEAVE_COLLAPSE_MS,
  });
  const dissolve = useModelVotesDissolve({
    disposedRef,
    entriesRef,
    phaseRef,
    rootRef,
    barMetaRef,
    infoRefs,
    flyerInnerRefs,
    headerMask,
    iconMasks,
    infoMasks,
  });

  const setPhase = useCallback(
    (next: ModelVotesPhase, instantFlyers = false) => {
      const root = rootRef.current;
      const indicator = activeIndicatorRef.current;
      if (!entriesRef.current.length) next = 'hidden';
      phaseRef.current = next;
      setPhaseState(next);
      if (!root || !indicator) return;

      root.dataset.phase = next;
      const isHidden = next === 'hidden' || !visibleInArchiveRef.current;
      const expanded = next === 'expanded';
      if (isHidden) {
        pointerInsideRef.current = false;
        indicatorController.releaseFocusBeforeInert();
      } else if (!expanded && typeof document !== 'undefined') {
        const activeElement = document.activeElement;
        if (activeElement instanceof HTMLElement && listRef.current?.contains(activeElement)) {
          if (!externalPausedRef.current) {
            barRef.current?.focus({ preventScroll: true });
          }
          if (listRef.current?.contains(document.activeElement)) {
            indicatorController.releaseFocusBeforeInert();
          }
        }
      }
      root.hidden = isHidden;
      root.inert = isHidden || externalPausedRef.current;

      if (!expanded) {
        indicatorController.setHoveredIndex(-1);
        timers.clearCollapseTimer();
        timers.setCountdownState('idle');
      }
      if (isHidden) {
        root.style.setProperty('--collapse-lift-delay', '0ms');
        indicator.snapHidden();
        return;
      }

      const animateIndicator = !instantFlyers && indicatorController.shouldAnimateIndicator();
      if (next === 'collapsed') {
        const collapsedRect = layout.measureCollapsedDotRect();
        const activeIndex =
          activeIdRef.current !== null
            ? entriesRef.current.findIndex((item) => item.id === activeIdRef.current)
            : -1;
        if (collapsedRect && activeIndex >= 0) {
          const liftDelay = indicator.dockToCollapsed(
            collapsedRect,
            activeIndex * 24,
            animateIndicator,
          );
          root.style.setProperty('--collapse-lift-delay', `${liftDelay}ms`);
        } else {
          root.style.setProperty('--collapse-lift-delay', '0ms');
          indicator.retract(animateIndicator, 'collapse');
        }
        layout.syncFlyerPositions(instantFlyers);
        return;
      }

      root.style.setProperty('--collapse-lift-delay', '0ms');
      layout.syncFlyerPositions(instantFlyers);
      if (activeIdRef.current !== null) {
        const barRect = layout.measureActiveBarRect();
        const activeIndex = entriesRef.current.findIndex((item) => item.id === activeIdRef.current);
        if (barRect && activeIndex >= 0) {
          const state = indicator.getState();
          if (state === 'docked' || state === 'docking') {
            indicator.undockToExpanded(barRect, activeIndex * 24, animateIndicator);
          } else {
            indicator.activate(barRect, animateIndicator);
          }
        } else {
          indicator.retract(animateIndicator, 'deactivate');
        }
      }
    },
    [indicatorController, layout, timers],
  );
  setPhaseRef.current = setPhase;

  const isPhoneLandscape = useCallback(() => {
    const stage = rootRef.current?.closest<HTMLElement>('#stage');
    return stage?.dataset.layout === 'phone' && stage?.dataset.orientation === 'landscape';
  }, []);

  const beginIntroDissolve = useCallback(
    (startCollapsed: boolean) => {
      if (disposedRef.current || !visibleInArchiveRef.current) return;
      setPhase(startCollapsed ? 'collapsed' : 'expanded', true);
      if (
        !indicatorController.shouldAnimateIndicator() ||
        (typeof document !== 'undefined' && document.hidden)
      ) {
        indicatorController.syncIndicatorAfterReveal(false);
        if (!startCollapsed) {
          timers.scheduleAutoCollapse(AUTO_COLLAPSE_MS);
        }
        return;
      }
      if (activeIdRef.current !== null) {
        activeIndicatorRef.current?.snapHidden();
      }
      dissolve.startDissolve('reveal', INTRO_DISSOLVE_DURATION_MS, () => {
        indicatorController.syncIndicatorAfterReveal(indicatorController.shouldAnimateIndicator());
      });
      if (!startCollapsed) {
        timers.scheduleAutoCollapse(INTRO_DISSOLVE_DURATION_MS + AUTO_COLLAPSE_MS);
      }
    },
    [dissolve, indicatorController, setPhase, timers],
  );

  const preloadIcons = useCallback(() => {
    for (const entry of entriesRef.current) {
      if (!entry.provider || prewarmedImagesRef.current.has(entry.provider)) {
        continue;
      }
      const image = new Image();
      image.decoding = 'async';
      image.src = resolveProviderUrlRef.current(entry.provider);
      prewarmedImagesRef.current.set(entry.provider, image);
    }
  }, []);

  const startIntro = useCallback(
    (animated: boolean) => {
      if (disposedRef.current) return;
      activatedRef.current = true;
      if (!visibleInArchiveRef.current || !entriesRef.current.length) return;
      timers.clearAllTimers();
      dissolve.stopDissolve();
      preloadIcons();
      const startCollapsed = isPhoneLandscape();

      if (!animated || (typeof document !== 'undefined' && document.hidden)) {
        setPhase(startCollapsed ? 'collapsed' : 'expanded', true);
        if (!startCollapsed) {
          timers.scheduleAutoCollapse(AUTO_COLLAPSE_MS);
        }
        return;
      }

      setPhase('hidden', true);
      timers.introDelayTimerRef.current = window.setTimeout(() => {
        timers.introDelayTimerRef.current = 0;
        if (disposedRef.current || !visibleInArchiveRef.current) return;
        beginIntroDissolve(isPhoneLandscape());
      }, INTRO_DISSOLVE_DELAY_MS);
    },
    [beginIntroDissolve, dissolve, isPhoneLandscape, preloadIcons, setPhase, timers],
  );

  const interruptIntro = useCallback(() => {
    if (disposedRef.current || !entriesRef.current.length) return;
    if (phaseRef.current === 'hidden') {
      timers.clearIntroTimers();
      dissolve.stopDissolve();
      if (visibleInArchiveRef.current) {
        setPhase('collapsed', true);
      }
      return;
    }
    if (dissolve.maskActiveRef.current && dissolve.dissolveModeRef.current === 'reveal') {
      dissolve.stopDissolve();
      indicatorController.syncIndicatorAfterReveal(false);
    }
  }, [dissolve, indicatorController, setPhase, timers]);

  const setArchiveVisible = useCallback(
    (visible: boolean, animated = false) => {
      if (disposedRef.current) return;
      activatedRef.current = true;
      if (visible === visibleInArchiveRef.current) return;
      visibleInArchiveRef.current = visible;
      timers.clearAllTimers();
      if (!entriesRef.current.length) {
        dissolve.stopDissolve();
        setPhase('hidden', true);
        return;
      }

      if (!visible) {
        pointerInsideRef.current = false;
        timers.clearCollapseTimer();
        timers.setCountdownState('idle');

        const hiddenNow = typeof document !== 'undefined' && document.hidden;
        if (phaseRef.current === 'hidden' || !animated || hiddenNow) {
          dissolve.stopDissolve();
          indicatorController.releaseFocusBeforeInert();
          setPhase('hidden', true);
          return;
        }

        indicatorController.releaseFocusBeforeInert();
        if (rootRef.current) {
          rootRef.current.hidden = false;
          rootRef.current.inert = true;
        }
        activeIndicatorRef.current?.retract(
          indicatorController.shouldAnimateIndicator(),
          'collapse',
        );
        dissolve.startDissolve('hide', MIST_HIDE_DURATION_MS, () => {
          if (!visibleInArchiveRef.current) {
            setPhase('hidden', true);
          }
        });
        return;
      }

      dissolve.stopDissolve();
      setPhase('collapsed', true);
      if (animated && !(typeof document !== 'undefined' && document.hidden)) {
        if (activeIdRef.current !== null) {
          activeIndicatorRef.current?.snapHidden();
        }
        dissolve.startDissolve('reveal', MIST_RETURN_DURATION_MS, () => {
          indicatorController.syncIndicatorAfterReveal(
            indicatorController.shouldAnimateIndicator(),
          );
        });
      }
    },
    [dissolve, indicatorController, setPhase, timers],
  );

  const setOpen = useCallback(
    (open: boolean) => {
      if (disposedRef.current || !visibleInArchiveRef.current || !entriesRef.current.length) {
        return;
      }
      activatedRef.current = true;
      timers.clearIntroTimers();
      timers.clearHoverOpenTimer();
      if (!open && phaseRef.current === 'collapsed') return;
      if (open && phaseRef.current === 'expanded') {
        timers.scheduleAutoCollapse(AUTO_COLLAPSE_MS);
        return;
      }
      dissolve.stopDissolve();
      const wasHidden = phaseRef.current === 'hidden';
      if (open) {
        if (wasHidden) setPhase('collapsed', true);
        setPhase('expanded', false);
        timers.scheduleAutoCollapse(AUTO_COLLAPSE_MS);
      } else {
        setPhase('collapsed', wasHidden);
      }
    },
    [dissolve, setPhase, timers],
  );

  const setPaused = useCallback(
    (paused: boolean) => {
      if (disposedRef.current || externalPausedRef.current === paused) return;
      externalPausedRef.current = paused;
      if (paused) {
        pointerInsideRef.current = false;
        timers.clearHoverOpenTimer();
      }
      if (rootRef.current) {
        rootRef.current.inert =
          phaseRef.current === 'hidden' ||
          !visibleInArchiveRef.current ||
          externalPausedRef.current;
      }
      if (phaseRef.current !== 'expanded') return;
      if (paused) timers.pauseCountdown();
      else timers.resumeCountdown(LEAVE_COLLAPSE_MS);
    },
    [timers],
  );

  const resize = useCallback(() => {
    if (
      disposedRef.current ||
      phaseRef.current === 'hidden' ||
      (!visibleInArchiveRef.current && !dissolve.maskActiveRef.current)
    ) {
      return;
    }
    layout.syncFlyerPositions(true);
    activeIndicatorRef.current?.reposition(
      phaseRef.current === 'collapsed'
        ? layout.measureCollapsedDotRect()
        : layout.measureActiveBarRect(),
    );
  }, [dissolve.maskActiveRef, layout]);

  const finish = useCallback(() => {
    if (disposedRef.current || !entriesRef.current.length) return;
    if (dissolve.maskActiveRef.current) {
      const mode = dissolve.dissolveModeRef.current;
      dissolve.stopDissolve();
      if (mode === 'hide' && !visibleInArchiveRef.current) {
        setPhase('hidden', true);
      } else if (mode === 'reveal' && visibleInArchiveRef.current) {
        indicatorController.syncIndicatorAfterReveal(false);
      }
    }
    if (timers.introDelayTimerRef.current) {
      timers.clearIntroTimers();
      if (visibleInArchiveRef.current) {
        const startCollapsed = isPhoneLandscape();
        setPhase(startCollapsed ? 'collapsed' : 'expanded', true);
        if (!startCollapsed) {
          timers.scheduleAutoCollapse(AUTO_COLLAPSE_MS);
        }
      }
    }
    activeIndicatorRef.current?.finish();
  }, [dissolve, indicatorController, isPhoneLandscape, setPhase, timers]);

  useEffect(() => {
    const activeBarElement = activeBarRef.current;
    if (!activeBarElement) return;
    disposedRef.current = false;
    const indicator = new ModelVotesActiveIndicator({ el: activeBarElement });
    activeIndicatorRef.current = indicator;
    const prewarmed = prewarmedImagesRef.current;
    return () => {
      disposedRef.current = true;
      indicatorController.hoveredIndexRef.current = -1;
      timers.clearAllTimers();
      dissolve.stopDissolve();
      indicator.dispose();
      activeIndicatorRef.current = null;
      prewarmed.clear();
    };
  }, [dissolve, indicatorController, timers]);

  const prevCountRef = useRef(0);
  useEffect(() => {
    const wasEmpty = prevCountRef.current === 0;
    const count = entries.length;
    prevCountRef.current = count;
    if (dissolve.maskActiveRef.current) {
      dissolve.stopDissolve();
      if (!visibleInArchiveRef.current) {
        setPhase('hidden', true);
      }
    }
    preloadIcons();
    indicatorController.setHoveredIndex(-1);

    if (!count) {
      indicatorController.releaseFocusBeforeInert();
      timers.clearAllTimers();
      dissolve.stopDissolve();
      activeIndicatorRef.current?.snapHidden();
      setPhase('hidden', true);
      return;
    }

    if (wasEmpty && visibleInArchiveRef.current && activatedRef.current) {
      startIntro(indicatorController.shouldAnimateIndicator());
    }

    if (phaseRef.current !== 'hidden' && visibleInArchiveRef.current) {
      layout.syncFlyerPositions(true);
      const rect =
        phaseRef.current === 'collapsed'
          ? layout.measureCollapsedDotRect()
          : layout.measureActiveBarRect();
      if (rect) activeIndicatorRef.current?.reposition(rect);
      else activeIndicatorRef.current?.snapHidden();
    }
  }, [dissolve, entries, indicatorController, layout, preloadIcons, setPhase, startIntro, timers]);

  const prevSortIdRef = useRef<string | null>(null);
  useEffect(() => {
    const previousId = prevSortIdRef.current;
    prevSortIdRef.current = activeSortId;
    const indicator = activeIndicatorRef.current;
    if (!indicator) return;
    const animated = indicatorController.shouldAnimateIndicator();

    if (activeSortId !== null) {
      if (phaseRef.current === 'collapsed') {
        const collapsedRect = layout.measureCollapsedDotRect();
        if (!collapsedRect) {
          indicator.retract(animated, 'deactivate');
          return;
        }
        if (previousId !== activeSortId || indicator.getState() !== 'docked') {
          const index = entries.findIndex((item) => item.id === activeSortId);
          indicator.dockToCollapsed(collapsedRect, Math.max(0, index) * 24, animated);
        }
        return;
      }
      const rect = layout.measureActiveBarRect();
      if (!rect) {
        indicator.retract(animated, 'deactivate');
        return;
      }
      const state = indicator.getState();
      if (
        previousId !== activeSortId ||
        state === 'hidden' ||
        state === 'retracting' ||
        state === 'dot' ||
        state === 'docked' ||
        state === 'docking'
      ) {
        indicator.activate(rect, animated);
      } else {
        indicator.reposition(rect);
      }
    } else if (previousId !== null) {
      indicator.retract(animated, 'deactivate');
    }
  }, [
    activeSortId,
    entries,
    layout.measureActiveBarRect,
    layout.measureCollapsedDotRect,
    layout,
    indicatorController,
  ]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    if (root.dataset.phase === undefined) {
      root.dataset.phase = 'hidden';
      root.hidden = true;
    }
    if (root.dataset.dissolving === undefined) root.dataset.dissolving = 'false';
    if (root.dataset.hiding === undefined) root.dataset.hiding = 'false';
    if (root.dataset.countdown === undefined) root.dataset.countdown = 'idle';
    if (root.dataset.rowHovered === undefined) root.dataset.rowHovered = 'false';
  }, []);

  const events = useModelVotesEvents({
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
    setHoveredIndex: indicatorController.setHoveredIndex,
    setPhase,
    shouldAnimateIndicator: indicatorController.shouldAnimateIndicator,
    isHoldingOpen,
    onSelectModel,
  });

  const stats = useCallback(
    () => ({
      phase: phaseRef.current,
      expanded: phaseRef.current === 'expanded',
      count: entriesRef.current.length,
      activeSort: activeIdRef.current,
    }),
    [],
  );

  return {
    rootRef,
    stageWrapRef,
    layoutRef,
    barRef,
    barMetaRef,
    stackAnchorRef,
    listRef,
    flyersLayerRef,
    activeBarRef,
    rowButtonRefs,
    iconSlotRefs,
    infoRefs,
    flyerRefs,
    flyerInnerRefs,
    allMasks,
    entries,
    expanded: phase === 'expanded',
    hoveredIndex,
    startIntro,
    interruptIntro,
    setArchiveVisible,
    setOpen,
    setPaused,
    resize,
    finish,
    stats,
    setHoveredIndex: indicatorController.setHoveredIndex,
    ...events,
  };
}

export type ModelVotesOverlayController = ReturnType<typeof useModelVotesOverlayController>;
