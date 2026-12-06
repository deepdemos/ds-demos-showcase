import {
  useCallback,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import { wrap, type ArchiveNavigation } from '../../archive-loop';
import type { ArchiveModelSortTarget, ArchiveStore } from '../../data';
import type { MotionKey } from '../../motion-preferences';
import type { ArchiveScene } from '../../scene';
import type { ArchiveToastHandle } from './ArchiveToast';
import type { MobileDetailSheetHandle } from './MobileDetailSheet';
import type { ModelVotesOverlayHandle } from './ModelVotesOverlay';
import type { SearchModalHandle } from './SearchModal';
import type { ShowcaseMode } from './types';

interface NavigationSetters {
  setHoveredIndex: Dispatch<SetStateAction<number | null>>;
  setModalClosing: Dispatch<SetStateAction<boolean>>;
  setModalOpen: Dispatch<SetStateAction<boolean>>;
  setSearchFilter: Dispatch<SetStateAction<string>>;
  setSearchQuery: Dispatch<SetStateAction<string>>;
  setSelectedIndex: Dispatch<SetStateAction<number>>;
  setStoreRevision: Dispatch<SetStateAction<number>>;
}

interface ShowcaseNavigationOptions {
  storeRef: MutableRefObject<ArchiveStore>;
  sceneRef: MutableRefObject<ArchiveScene | null>;
  mobileSheetRef: MutableRefObject<MobileDetailSheetHandle | null>;
  modelVotesRef: MutableRefObject<ModelVotesOverlayHandle | null>;
  searchModalRef: MutableRefObject<SearchModalHandle | null>;
  toastRef: MutableRefObject<ArchiveToastHandle | null>;
  stageRef: MutableRefObject<HTMLDivElement | null>;
  sceneContainerRef: MutableRefObject<HTMLDivElement | null>;
  activeModeRef: MutableRefObject<ShowcaseMode>;
  selectedIndexRef: MutableRefObject<number>;
  selectedIdRef: MutableRefObject<string>;
  selectedIdStableRef: MutableRefObject<boolean>;
  columnMemoryRef: MutableRefObject<number[]>;
  previousFocusRef: MutableRefObject<HTMLElement | null>;
  focusRafRef: MutableRefObject<number>;
  controlledSelectedIdRef: MutableRefObject<string | undefined>;
  onSelectRecordRef: MutableRefObject<
    ((record: ArchiveStore['records'][number], index: number) => void) | undefined
  >;
  onModelSortChangeRef: MutableRefObject<((modelId: string | null) => void) | undefined>;
  exposeWindowDebugApiRef: MutableRefObject<boolean>;
  modalOpenRef: MutableRefObject<boolean>;
  modalClosingRef: MutableRefObject<boolean>;
  readyRef: MutableRefObject<boolean>;
  setters: NavigationSetters;
  motionActive: (key: MotionKey) => boolean;
  dispatchDataChange: (kind?: 'replace' | 'update' | 'reorder') => void;
  rebuildColumnMemory: (index: number) => void;
  scheduleTimeout: (fn: () => void, delayMs: number) => number;
  setMode: (mode: ShowcaseMode) => void;
}

export function useShowcaseNavigation(options: ShowcaseNavigationOptions) {
  const {
    storeRef,
    sceneRef,
    mobileSheetRef,
    modelVotesRef,
    searchModalRef,
    toastRef,
    stageRef,
    sceneContainerRef,
    activeModeRef,
    selectedIndexRef,
    selectedIdRef,
    selectedIdStableRef,
    columnMemoryRef,
    previousFocusRef,
    focusRafRef,
    controlledSelectedIdRef,
    onSelectRecordRef,
    onModelSortChangeRef,
    exposeWindowDebugApiRef,
    modalOpenRef,
    modalClosingRef,
    readyRef,
    setters,
    motionActive,
    dispatchDataChange,
    rebuildColumnMemory,
    scheduleTimeout,
    setMode,
  } = options;
  const controlledRevertSeqRef = useRef(0);
  const {
    setHoveredIndex,
    setModalClosing,
    setModalOpen,
    setSearchFilter,
    setSearchQuery,
    setSelectedIndex,
    setStoreRevision,
  } = setters;

  const notify = useCallback(
    (message: string) => {
      toastRef.current?.show(message, motionActive('surfaceTransitions'));
    },
    [motionActive, toastRef],
  );

  const returnFocusToScene = useCallback(() => {
    sceneContainerRef.current?.focus({ preventScroll: true });
  }, [sceneContainerRef]);

  const closeModal = useCallback(
    (afterClose?: () => void) => {
      if (!modalOpenRef.current) {
        afterClose?.();
        return;
      }
      if (modalClosingRef.current) return;
      setModalClosing(true);
      const reduced = !motionActive('surfaceTransitions');
      searchModalRef.current?.hide(reduced, () => {
        setModalOpen(false);
        setModalClosing(false);
        modelVotesRef.current?.setPaused(false);
        const previous = previousFocusRef.current;
        previousFocusRef.current = null;
        if (
          previous &&
          previous.isConnected &&
          !previous.closest('[inert]') &&
          typeof previous.focus === 'function'
        ) {
          previous.focus({ preventScroll: true });
        }
        if (
          !previous ||
          !previous.isConnected ||
          Boolean(previous.closest('[inert]')) ||
          document.activeElement !== previous
        ) {
          returnFocusToScene();
        }
        if (focusRafRef.current) {
          cancelAnimationFrame(focusRafRef.current);
        }
        focusRafRef.current = requestAnimationFrame(() => {
          focusRafRef.current = 0;
          const active = document.activeElement;
          if (!active || active === document.body || Boolean(active.closest('#modal-root'))) {
            returnFocusToScene();
          }
        });
        afterClose?.();
      });
    },
    [
      focusRafRef,
      modalClosingRef,
      modalOpenRef,
      modelVotesRef,
      motionActive,
      previousFocusRef,
      returnFocusToScene,
      searchModalRef,
      setModalClosing,
      setModalOpen,
    ],
  );

  const openModal = useCallback(() => {
    if (!readyRef.current || modalClosingRef.current) return;
    if (!modalOpenRef.current) {
      previousFocusRef.current = document.activeElement as HTMLElement | null;
    }
    setModalClosing(false);
    setModalOpen(true);
    modelVotesRef.current?.setPaused(true);
    setSearchQuery('');
    setSearchFilter(storeRef.current.categories[0] ?? '全部作品');
  }, [
    modalClosingRef,
    modalOpenRef,
    modelVotesRef,
    previousFocusRef,
    readyRef,
    setModalClosing,
    setModalOpen,
    setSearchFilter,
    setSearchQuery,
    storeRef,
  ]);

  const selectIndex = useCallback(
    (index: number, navigation?: ArchiveNavigation) => {
      const store = storeRef.current;
      if (!store.records.length) return;
      const next = wrap(Math.trunc(index), store.records.length);
      setSelectedIndex(next);
      selectedIndexRef.current = next;
      const record = store.records[next];
      selectedIdRef.current = record.id;
      selectedIdStableRef.current = store.hasStableArchiveId(record.id);
      setHoveredIndex(null);
      columnMemoryRef.current[store.fileLocation(next).lane] = next;
      if (activeModeRef.current === 'detail') setMode('archive');
      sceneRef.current?.select(next, navigation);
      mobileSheetRef.current?.clearCopiedFeedback();
      onSelectRecordRef.current?.(record, next);
      if (controlledSelectedIdRef.current !== undefined) {
        const seq = ++controlledRevertSeqRef.current;
        scheduleTimeout(() => {
          if (controlledRevertSeqRef.current !== seq) return;
          if (sceneRef.current?.holdingArchive) return;
          const expected = controlledSelectedIdRef.current;
          if (expected === undefined) return;
          const activeStore = storeRef.current;
          if (activeStore.records[selectedIndexRef.current]?.id === expected) {
            return;
          }
          const expectedIndex = activeStore.records.findIndex((item) => item.id === expected);
          if (expectedIndex >= 0) {
            setSelectedIndex(expectedIndex);
            selectedIndexRef.current = expectedIndex;
            selectedIdRef.current = activeStore.records[expectedIndex].id;
            selectedIdStableRef.current = activeStore.hasStableArchiveId(
              activeStore.records[expectedIndex].id,
            );
            rebuildColumnMemory(expectedIndex);
            sceneRef.current?.select(expectedIndex);
          }
        }, 50);
      }
    },
    [
      activeModeRef,
      columnMemoryRef,
      controlledSelectedIdRef,
      mobileSheetRef,
      onSelectRecordRef,
      rebuildColumnMemory,
      sceneRef,
      scheduleTimeout,
      selectedIdRef,
      selectedIdStableRef,
      selectedIndexRef,
      setHoveredIndex,
      setMode,
      setSelectedIndex,
      storeRef,
    ],
  );

  const stepFile = useCallback(
    (direction: number) => {
      const store = storeRef.current;
      const files = store.columnFiles(store.fileLocation(selectedIndexRef.current).lane);
      if (files.length < 2) return;
      selectIndex(files[wrap(files.indexOf(selectedIndexRef.current) + direction, files.length)], {
        axis: 'row',
        direction,
      });
    },
    [selectIndex, selectedIndexRef, storeRef],
  );

  const stepColumn = useCallback(
    (direction: number) => {
      const store = storeRef.current;
      if (store.archiveColumns.length < 2) return;
      const lane = store.fileLocation(selectedIndexRef.current).lane;
      const next = wrap(lane + direction, store.archiveColumns.length);
      selectIndex(columnMemoryRef.current[next] ?? 0, {
        axis: 'lane',
        direction,
      });
    },
    [columnMemoryRef, selectIndex, selectedIndexRef, storeRef],
  );

  const openFile = useCallback(() => {
    if (!readyRef.current) return;
    closeModal(() => setMode('detail'));
  }, [closeModal, readyRef, setMode]);

  const applyModelSort = useCallback(
    (target: ArchiveModelSortTarget | null) => {
      const store = storeRef.current;
      if (target && target.id === store.getActiveModelSortId()) {
        const reset = store.sortArchiveByModel(null);
        onModelSortChangeRef.current?.(reset.activeId);
        setSelectedIndex(0);
        selectedIndexRef.current = 0;
        rebuildColumnMemory(0);
        sceneRef.current?.reloadData(0, {
          animate: motionActive('selectionTransition'),
          rearrange: motionActive('selectionTransition') && motionActive('selectionWave'),
        });
        setStoreRevision((revision) => revision + 1);
        if (exposeWindowDebugApiRef.current && reset.changed) {
          dispatchDataChange('reorder');
        }
        return reset;
      }
      const result = store.sortArchiveByModel(target);
      if (target !== null && result.matchCount === 0) {
        if (stageRef.current?.dataset.orientation === 'portrait') {
          modelVotesRef.current?.setOpen(false);
        }
        notify(`当前档案库暂无 ${target.name} 对应作品`);
        return result;
      }
      onModelSortChangeRef.current?.(result.activeId);
      setSelectedIndex(0);
      selectedIndexRef.current = 0;
      rebuildColumnMemory(0);
      sceneRef.current?.reloadData(0, {
        animate: motionActive('selectionTransition'),
        rearrange: motionActive('selectionTransition') && motionActive('selectionWave'),
      });
      setStoreRevision((revision) => revision + 1);
      if (exposeWindowDebugApiRef.current && result.changed) {
        dispatchDataChange('reorder');
      }
      return result;
    },
    [
      dispatchDataChange,
      exposeWindowDebugApiRef,
      modelVotesRef,
      motionActive,
      notify,
      onModelSortChangeRef,
      rebuildColumnMemory,
      sceneRef,
      selectedIndexRef,
      setSelectedIndex,
      setStoreRevision,
      stageRef,
      storeRef,
    ],
  );

  const setModelVotesOpen = useCallback(
    (open: boolean) => {
      modelVotesRef.current?.setOpen(Boolean(open));
    },
    [modelVotesRef],
  );

  return {
    applyModelSort,
    closeModal,
    notify,
    openFile,
    openModal,
    returnFocusToScene,
    selectIndex,
    setModelVotesOpen,
    stepColumn,
    stepFile,
  };
}
