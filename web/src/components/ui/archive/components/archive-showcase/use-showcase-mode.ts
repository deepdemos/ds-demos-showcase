import {
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import type { ArchiveStore } from '../../data';
import type { MotionKey } from '../../motion-preferences';
import type { ArchiveScene } from '../../scene';
import type { ArchiveTitleOverlayHandle } from './ArchiveTitleOverlay';
import type { ModelVotesOverlayHandle } from './ModelVotesOverlay';
import type { ShowcaseMode } from './types';

interface ShowcaseModeOptions {
  activeMode: ShowcaseMode;
  storeRef: MutableRefObject<ArchiveStore>;
  sceneRef: MutableRefObject<ArchiveScene | null>;
  sceneContainerRef: MutableRefObject<HTMLDivElement | null>;
  stageRef: MutableRefObject<HTMLDivElement | null>;
  titleOverlayRef: MutableRefObject<ArchiveTitleOverlayHandle | null>;
  modelVotesRef: MutableRefObject<ModelVotesOverlayHandle | null>;
  controlledModeRef: MutableRefObject<ShowcaseMode | undefined>;
  activeModeRef: MutableRefObject<ShowcaseMode>;
  startedRef: MutableRefObject<boolean>;
  modalOpenRef: MutableRefObject<boolean>;
  pendingDetailFocusRef: MutableRefObject<boolean>;
  columnMemoryRef: MutableRefObject<number[]>;
  onModeChangeRef: MutableRefObject<((mode: ShowcaseMode) => void) | undefined>;
  setHoveredIndex: Dispatch<SetStateAction<number | null>>;
  setUncontrolledMode: Dispatch<SetStateAction<ShowcaseMode>>;
  motionActive: (key: MotionKey) => boolean;
}

export function useShowcaseMode({
  activeMode,
  storeRef,
  sceneRef,
  sceneContainerRef,
  stageRef,
  titleOverlayRef,
  modelVotesRef,
  controlledModeRef,
  activeModeRef,
  startedRef,
  modalOpenRef,
  pendingDetailFocusRef,
  columnMemoryRef,
  onModeChangeRef,
  setHoveredIndex,
  setUncontrolledMode,
  motionActive,
}: ShowcaseModeOptions) {
  const setMode = useCallback(
    (next: ShowcaseMode) => {
      if (controlledModeRef.current === undefined) {
        setUncontrolledMode(next);
      }
      if (next !== activeModeRef.current) {
        onModeChangeRef.current?.(next);
      }
    },
    [activeModeRef, controlledModeRef, onModeChangeRef, setUncontrolledMode],
  );

  const rebuildColumnMemory = useCallback(
    (index: number) => {
      const store = storeRef.current;
      columnMemoryRef.current = store.archiveColumns.map(
        (_, lane) => store.columnFiles(lane)[0] ?? 0,
      );
      if (store.records.length > 0 && index >= 0 && index < store.records.length) {
        columnMemoryRef.current[store.fileLocation(index).lane] = index;
      }
    },
    [columnMemoryRef, storeRef],
  );

  const previousModeRef = useRef(activeMode);
  useEffect(() => {
    const previousMode = previousModeRef.current;
    previousModeRef.current = activeMode;
    if (activeMode !== 'archive') {
      setHoveredIndex(null);
      titleOverlayRef.current?.finish();
    }
    if (stageRef.current) {
      stageRef.current.dataset.mode = activeMode;
    }
    if (previousMode !== activeMode) {
      sceneRef.current?.resize();
    }
    if (previousMode === 'detail' && activeMode !== 'detail') {
      pendingDetailFocusRef.current = false;
      if (!modalOpenRef.current && activeMode === 'archive') {
        sceneContainerRef.current?.focus({
          preventScroll: true,
        });
      }
    }
    sceneRef.current?.setMode(activeMode);
    if (startedRef.current) {
      modelVotesRef.current?.setArchiveVisible(
        activeMode === 'archive',
        motionActive('surfaceTransitions'),
      );
    }
    if (activeMode === 'detail' && previousMode !== 'detail') {
      pendingDetailFocusRef.current = true;
    }
  }, [
    activeMode,
    modalOpenRef,
    modelVotesRef,
    motionActive,
    pendingDetailFocusRef,
    sceneContainerRef,
    sceneRef,
    setHoveredIndex,
    stageRef,
    startedRef,
    titleOverlayRef,
  ]);

  return {
    rebuildColumnMemory,
    setMode,
  };
}
