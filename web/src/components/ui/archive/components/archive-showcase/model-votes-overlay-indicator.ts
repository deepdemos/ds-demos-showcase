import {
  useCallback,
  useMemo,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import type { ModelVoteEntry } from '../../model-votes-data';
import type { ModelVotesActiveIndicator } from '../../model-votes-indicator';
import type { useModelVotesLayout } from './model-votes-overlay-layout';
import type { ModelVotesPhase } from './model-votes-overlay-model';

interface UseModelVotesIndicatorOptions {
  disposedRef: MutableRefObject<boolean>;
  visibleInArchiveRef: MutableRefObject<boolean>;
  phaseRef: MutableRefObject<ModelVotesPhase>;
  activeIdRef: MutableRefObject<string | null>;
  entriesRef: MutableRefObject<readonly ModelVoteEntry[]>;
  rootRef: MutableRefObject<HTMLElement | null>;
  shouldAnimateRef: MutableRefObject<() => boolean>;
  activeIndicatorRef: MutableRefObject<ModelVotesActiveIndicator | null>;
  layout: ReturnType<typeof useModelVotesLayout>;
  setHoveredIndexState: Dispatch<SetStateAction<number>>;
}

export function useModelVotesIndicator({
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
}: UseModelVotesIndicatorOptions) {
  const hoveredIndexRef = useRef(-1);

  const releaseFocusBeforeInert = useCallback(() => {
    const root = rootRef.current;
    if (!root || typeof document === 'undefined') return;
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !root.contains(active)) return;
    const stage = root.closest<HTMLElement>('#stage');
    const hasModal = Boolean(stage?.querySelector('.terminal-modal'));
    const threeScene = stage?.querySelector<HTMLElement>('#three-scene');
    if (!hasModal && threeScene) {
      threeScene.focus({ preventScroll: true });
    } else {
      active.blur();
    }
  }, [rootRef]);

  const shouldAnimateIndicator = useCallback(() => {
    if (!shouldAnimateRef.current()) return false;
    const root = rootRef.current;
    return !root || root.closest('.reduce-motion, .reduce-surfaces') === null;
  }, [rootRef, shouldAnimateRef]);

  const setHoveredIndex = useCallback(
    (index: number) => {
      const count = entriesRef.current.length;
      const next =
        disposedRef.current ||
        !visibleInArchiveRef.current ||
        phaseRef.current !== 'expanded' ||
        index < 0 ||
        index >= count
          ? -1
          : index;
      if (next === hoveredIndexRef.current) return;
      hoveredIndexRef.current = next;
      setHoveredIndexState(next);
      if (rootRef.current) {
        rootRef.current.dataset.rowHovered = next >= 0 ? 'true' : 'false';
      }
    },
    [disposedRef, entriesRef, phaseRef, rootRef, setHoveredIndexState, visibleInArchiveRef],
  );

  const syncIndicatorAfterReveal = useCallback(
    (animated: boolean) => {
      const indicator = activeIndicatorRef.current;
      if (
        !indicator ||
        disposedRef.current ||
        !visibleInArchiveRef.current ||
        activeIdRef.current === null
      ) {
        return;
      }
      const activeIndex = entriesRef.current.findIndex((item) => item.id === activeIdRef.current);
      if (activeIndex < 0) {
        indicator.snapHidden();
        return;
      }
      if (phaseRef.current === 'collapsed') {
        const collapsedRect = layout.measureCollapsedDotRect();
        if (collapsedRect) {
          indicator.dockToCollapsed(collapsedRect, activeIndex * 24, animated);
        } else {
          indicator.snapHidden();
        }
        return;
      }
      if (phaseRef.current === 'expanded') {
        const barRect = layout.measureActiveBarRect();
        if (barRect) {
          indicator.activate(barRect, animated);
        } else {
          indicator.snapHidden();
        }
      }
    },
    [
      activeIdRef,
      activeIndicatorRef,
      disposedRef,
      entriesRef,
      layout,
      phaseRef,
      visibleInArchiveRef,
    ],
  );

  return useMemo(
    () => ({
      hoveredIndexRef,
      releaseFocusBeforeInert,
      shouldAnimateIndicator,
      setHoveredIndex,
      syncIndicatorAfterReveal,
    }),
    [releaseFocusBeforeInert, setHoveredIndex, shouldAnimateIndicator, syncIndicatorAfterReveal],
  );
}
