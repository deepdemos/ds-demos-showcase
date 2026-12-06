import { useCallback, useMemo, type MutableRefObject } from 'react';
import type { IndicatorRect } from '../../model-votes-indicator';
import type { ModelVoteEntry } from '../../model-votes-data';
import { offsetWithinContainer, type ModelVotesPhase } from './model-votes-overlay-model';

interface UseModelVotesLayoutOptions {
  disposedRef: MutableRefObject<boolean>;
  visibleInArchiveRef: MutableRefObject<boolean>;
  phaseRef: MutableRefObject<ModelVotesPhase>;
  activeIdRef: MutableRefObject<string | null>;
  entriesRef: MutableRefObject<readonly ModelVoteEntry[]>;
  rootRef: MutableRefObject<HTMLElement | null>;
  stageWrapRef: MutableRefObject<HTMLDivElement | null>;
  stackAnchorRef: MutableRefObject<HTMLSpanElement | null>;
  flyersLayerRef: MutableRefObject<HTMLDivElement | null>;
  rowButtonRefs: MutableRefObject<(HTMLButtonElement | null)[]>;
  iconSlotRefs: MutableRefObject<(HTMLSpanElement | null)[]>;
  flyerRefs: MutableRefObject<(HTMLSpanElement | null)[]>;
}

export function useModelVotesLayout({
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
}: UseModelVotesLayoutOptions) {
  const readStackStep = useCallback(() => {
    const root = rootRef.current;
    if (!root) return 38;
    const raw = getComputedStyle(root).getPropertyValue('--stack-step').trim();
    const parsed = parseFloat(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 38;
  }, [rootRef]);

  const readFlyerSize = useCallback(() => {
    const root = rootRef.current;
    if (!root) return 32;
    const raw = getComputedStyle(root).getPropertyValue('--flyer-size').trim();
    const parsed = parseFloat(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 32;
  }, [rootRef]);

  const syncFlyerPositions = useCallback(
    (instant = false) => {
      const stageWrap = stageWrapRef.current;
      const anchorEl = stackAnchorRef.current;
      const flyersLayer = flyersLayerRef.current;
      const count = entriesRef.current.length;
      if (disposedRef.current || !stageWrap || !anchorEl || !flyersLayer || count === 0) {
        return;
      }

      const expanded = phaseRef.current === 'expanded';
      if (instant) {
        for (let index = 0; index < count; index++) {
          const flyer = flyerRefs.current[index];
          if (flyer) flyer.style.transition = 'none';
        }
      }

      if (expanded) {
        for (let index = 0; index < count; index++) {
          const slot = iconSlotRefs.current[index];
          const flyer = flyerRefs.current[index];
          if (!slot || !flyer) continue;
          const position = offsetWithinContainer(slot, stageWrap);
          flyer.style.transform = `translate3d(${Math.round(position.x)}px, ${Math.round(position.y)}px, 0)`;
        }
      } else {
        const anchor = offsetWithinContainer(anchorEl, stageWrap);
        const step = readStackStep();
        for (let index = 0; index < count; index++) {
          const flyer = flyerRefs.current[index];
          if (!flyer) continue;
          const x = Math.round(anchor.x + index * step);
          const y = Math.round(anchor.y);
          flyer.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        }
      }

      if (instant) {
        void flyersLayer.offsetWidth;
        for (let index = 0; index < count; index++) {
          const flyer = flyerRefs.current[index];
          if (flyer) flyer.style.removeProperty('transition');
        }
      }
    },
    [
      disposedRef,
      entriesRef,
      flyerRefs,
      flyersLayerRef,
      iconSlotRefs,
      phaseRef,
      readStackStep,
      stageWrapRef,
      stackAnchorRef,
    ],
  );

  const measureActiveBarRect = useCallback((): IndicatorRect | null => {
    const stageWrap = stageWrapRef.current;
    if (
      disposedRef.current ||
      !stageWrap ||
      !visibleInArchiveRef.current ||
      phaseRef.current !== 'expanded' ||
      activeIdRef.current === null
    ) {
      return null;
    }
    const index = entriesRef.current.findIndex((item) => item.id === activeIdRef.current);
    if (index < 0) return null;
    const row = rowButtonRefs.current[index];
    if (!row) return null;
    const position = offsetWithinContainer(row, stageWrap);
    const height = row.offsetHeight > 0 ? Math.max(14, Math.round(row.offsetHeight - 14)) : 20;
    const y = position.y + (row.offsetHeight > 0 ? row.offsetHeight / 2 : 17);
    return { x: Math.round(position.x) + 1.25, y, height };
  }, [
    activeIdRef,
    disposedRef,
    entriesRef,
    phaseRef,
    rowButtonRefs,
    stageWrapRef,
    visibleInArchiveRef,
  ]);

  const measureCollapsedDotRect = useCallback((): IndicatorRect | null => {
    const stageWrap = stageWrapRef.current;
    const anchorEl = stackAnchorRef.current;
    if (
      disposedRef.current ||
      !stageWrap ||
      !anchorEl ||
      !visibleInArchiveRef.current ||
      activeIdRef.current === null
    ) {
      return null;
    }
    const index = entriesRef.current.findIndex((item) => item.id === activeIdRef.current);
    if (index < 0) return null;
    const anchor = offsetWithinContainer(anchorEl, stageWrap);
    const step = readStackStep();
    const flyerSize = readFlyerSize();
    return {
      x: Math.round(anchor.x + index * step) + flyerSize / 2,
      y: Math.round(anchor.y) + flyerSize + 5,
      height: 2.5,
    };
  }, [
    activeIdRef,
    disposedRef,
    entriesRef,
    readFlyerSize,
    readStackStep,
    stageWrapRef,
    stackAnchorRef,
    visibleInArchiveRef,
  ]);

  return useMemo(
    () => ({
      readStackStep,
      readFlyerSize,
      syncFlyerPositions,
      measureActiveBarRect,
      measureCollapsedDotRect,
    }),
    [
      measureActiveBarRect,
      measureCollapsedDotRect,
      readFlyerSize,
      readStackStep,
      syncFlyerPositions,
    ],
  );
}
