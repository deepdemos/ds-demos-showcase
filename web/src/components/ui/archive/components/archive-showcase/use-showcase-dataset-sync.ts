import {
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import type { ArchiveScene } from '../../scene';
import {
  createArchiveStore,
  normalizeArchiveDataset,
  type ArchiveCoverResolver,
  type ArchiveDatasetInput,
  type ArchiveModelSortTarget,
  type ArchiveRecord,
  type ArchiveRecordInput,
  type ArchiveStore,
} from '../../data';
import { modelProvider, type ModelProvider } from '../../model-provider';
import type { ModelVoteEntry } from '../../model-votes-data';
import type { MotionKey } from '../../motion-preferences';
import type { ArchiveTitleOverlayHandle } from './ArchiveTitleOverlay';
import type { StartupPhase } from './ArchiveStartupOverlay';
import type { ShowcaseMode } from './types';

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

function sameStats(a: ArchiveRecord['stats'], b: ArchiveRecord['stats']): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.sample === b.sample && a.downloads === b.downloads && a.comments === b.comments;
}

function sameNormalizedRecord(a: ArchiveRecord, b: ArchiveRecord): boolean {
  return (
    a.id === b.id &&
    a.title === b.title &&
    a.en === b.en &&
    a.department === b.department &&
    a.category === b.category &&
    a.date === b.date &&
    a.lead === b.lead &&
    a.clearance === b.clearance &&
    a.abstract === b.abstract &&
    a.prompt === b.prompt &&
    a.source === b.source &&
    a.cover === b.cover &&
    sameStringArray(a.findings, b.findings) &&
    sameStats(a.stats, b.stats)
  );
}

interface DatasetSyncSetters {
  setCardPhotoOverrideSeq: Dispatch<SetStateAction<number>>;
  setDetailCardOpen: Dispatch<SetStateAction<boolean>>;
  setHoveredIndex: Dispatch<SetStateAction<number | null>>;
  setModalClosing: Dispatch<SetStateAction<boolean>>;
  setModalOpen: Dispatch<SetStateAction<boolean>>;
  setReady: Dispatch<SetStateAction<boolean>>;
  setSearchFilter: Dispatch<SetStateAction<string>>;
  setSelectedIndex: Dispatch<SetStateAction<number>>;
  setStarted: Dispatch<SetStateAction<boolean>>;
  setStartupError: Dispatch<SetStateAction<unknown>>;
  setStartupFading: Dispatch<SetStateAction<boolean>>;
  setStartupOverlayVisible: Dispatch<SetStateAction<boolean>>;
  setStartupPhase: Dispatch<SetStateAction<StartupPhase>>;
  setStoreRevision: Dispatch<SetStateAction<number>>;
}

interface DatasetSyncOptions {
  rawRecords: readonly ArchiveRecordInput[];
  columns?: readonly string[];
  rawCategories?: readonly string[];
  coverResolver?: ArchiveCoverResolver | null;
  defaultSelectedIndex: number;
  modelVotes: readonly ModelVoteEntry[];
  controlledSelectedId?: string;
  controlledDetailOpen?: boolean;
  controlledSortId?: string | null;
  activeMode: ShowcaseMode;
  ready: boolean;
  started: boolean;
  storeRevision: number;
  storeRef: MutableRefObject<ArchiveStore>;
  sceneRef: MutableRefObject<ArchiveScene | null>;
  titleOverlayRef: MutableRefObject<ArchiveTitleOverlayHandle | null>;
  activeModeRef: MutableRefObject<ShowcaseMode>;
  startedRef: MutableRefObject<boolean>;
  readyRef: MutableRefObject<boolean>;
  selectedIndexRef: MutableRefObject<number>;
  selectedIdRef: MutableRefObject<string>;
  selectedIdStableRef: MutableRefObject<boolean>;
  columnMemoryRef: MutableRefObject<number[]>;
  cardPhotoOverridesRef: MutableRefObject<Map<number, string | null>>;
  controlledSelectedIdRef: MutableRefObject<string | undefined>;
  controlledDetailOpenRef: MutableRefObject<boolean | undefined>;
  exposeWindowDebugApiRef: MutableRefObject<boolean>;
  suppressDetailCallbackRef: MutableRefObject<boolean>;
  motionActive: (key: MotionKey) => boolean;
  dispatchDataChange: (kind?: 'replace' | 'update' | 'reorder') => void;
  setters: DatasetSyncSetters;
}

export function useShowcaseDatasetSync({
  rawRecords,
  columns,
  rawCategories,
  coverResolver,
  defaultSelectedIndex,
  modelVotes,
  controlledSelectedId,
  controlledDetailOpen,
  controlledSortId,
  activeMode,
  ready,
  started,
  storeRevision,
  storeRef,
  sceneRef,
  titleOverlayRef,
  activeModeRef,
  startedRef,
  readyRef,
  selectedIndexRef,
  selectedIdRef,
  selectedIdStableRef,
  columnMemoryRef,
  cardPhotoOverridesRef,
  controlledSelectedIdRef,
  controlledDetailOpenRef,
  exposeWindowDebugApiRef,
  suppressDetailCallbackRef,
  motionActive,
  dispatchDataChange,
  setters,
}: DatasetSyncOptions) {
  const {
    setCardPhotoOverrideSeq,
    setDetailCardOpen,
    setHoveredIndex,
    setModalClosing,
    setModalOpen,
    setReady,
    setSearchFilter,
    setSelectedIndex,
    setStarted,
    setStartupError,
    setStartupFading,
    setStartupOverlayVisible,
    setStartupPhase,
    setStoreRevision,
  } = setters;
  const hasMountedStoreRef = useRef(false);
  const previousCoverResolverRef = useRef<ArchiveCoverResolver | null | undefined>(coverResolver);

  const rebuildColumnMemory = useCallback(
    (idx: number) => {
      const store = storeRef.current;
      columnMemoryRef.current = store.archiveColumns.map(
        (_, lane) => store.columnFiles(lane)[0] ?? 0,
      );
      if (store.records.length > 0 && idx >= 0 && idx < store.records.length) {
        columnMemoryRef.current[store.fileLocation(idx).lane] = idx;
      }
    },
    [columnMemoryRef, storeRef],
  );

  const prewarmDatasetProviders = useCallback(() => {
    if (activeModeRef.current === 'detail') return;
    const store = storeRef.current;
    const initialProvider = modelProvider(store.records[selectedIndexRef.current]?.en ?? '');
    titleOverlayRef.current?.prewarmProviders(
      new Set(
        store.records
          .map((record) => modelProvider(record.en))
          .filter(
            (provider): provider is ModelProvider =>
              Boolean(provider) && provider !== initialProvider,
          ),
      ),
    );
  }, [activeModeRef, selectedIndexRef, storeRef, titleOverlayRef]);

  useEffect(() => {
    if (!rawRecords.length) {
      previousCoverResolverRef.current = coverResolver;
      if (hasMountedStoreRef.current || storeRef.current.records.length > 0) {
        storeRef.current = createArchiveStore();
        cardPhotoOverridesRef.current.clear();
        setCardPhotoOverrideSeq((sequence) => sequence + 1);
        setHoveredIndex(null);
        setSelectedIndex(0);
        selectedIndexRef.current = 0;
        selectedIdRef.current = '';
        selectedIdStableRef.current = false;
        columnMemoryRef.current = [];
        setModalOpen(false);
        setModalClosing(false);
        setReady(false);
        readyRef.current = false;
        setStarted(false);
        startedRef.current = false;
        setDetailCardOpen(Boolean(controlledDetailOpenRef.current));
        setStoreRevision((revision) => revision + 1);
        hasMountedStoreRef.current = false;
      }
      setStartupPhase('empty');
      setStartupOverlayVisible(true);
      setStartupFading(false);
      setStartupError(undefined);
      return;
    }

    const payload: ArchiveDatasetInput = {
      records: [...rawRecords],
      ...(columns ? { columns: [...columns] } : {}),
      ...(rawCategories ? { categories: [...rawCategories] } : {}),
      ...(coverResolver !== undefined ? { coverResolver } : {}),
    };
    const store = storeRef.current;
    const normalized = normalizeArchiveDataset(payload);
    const expectedBookmarkScope = normalized.bookmarkScope
      ? `external:${normalized.bookmarkScope}`
      : null;
    const canUpdateInPlace =
      hasMountedStoreRef.current &&
      previousCoverResolverRef.current === coverResolver &&
      store.getActiveModelSortId() === null &&
      store.getArchiveBookmarkScope() === expectedBookmarkScope &&
      normalized.records.length === store.records.length &&
      sameStringArray(normalized.columns, store.archiveColumns) &&
      sameStringArray(normalized.categories, store.categories.slice(1)) &&
      normalized.records.every(
        (record, index) =>
          record.id === store.records[index]?.id &&
          record.category === store.records[index]?.category,
      );
    previousCoverResolverRef.current = coverResolver;

    if (canUpdateInPlace) {
      let anyUpdated = false;
      let anyCoverChanged = false;
      let anyProviderChanged = false;
      for (let i = 0; i < normalized.records.length; i++) {
        const current = store.records[i];
        const next = normalized.records[i];
        if (sameNormalizedRecord(current, next)) continue;
        const coverChanged = current.cover !== next.cover;
        const statsChanged = !sameStats(current.stats, next.stats);
        if (current.en !== next.en) anyProviderChanged = true;
        if (coverChanged) {
          anyCoverChanged = true;
          cardPhotoOverridesRef.current.delete(i);
        }
        store.updateArchiveRecord(i, {
          ...next,
          prompt: next.prompt ?? null,
          cover: next.cover ?? null,
          stats: next.stats ?? null,
        });
        sceneRef.current?.refreshRecord(i, { coverChanged, statsChanged });
        anyUpdated = true;
      }
      if (anyCoverChanged) {
        setCardPhotoOverrideSeq((sequence) => sequence + 1);
      }
      if (anyUpdated) {
        setStoreRevision((revision) => revision + 1);
        if (startedRef.current && anyProviderChanged) prewarmDatasetProviders();
        if (exposeWindowDebugApiRef.current) {
          dispatchDataChange('update');
        }
      }
      return;
    }

    const previousStable = selectedIdStableRef.current;
    const previousId = selectedIdRef.current;
    store.setArchiveDataset(payload);
    cardPhotoOverridesRef.current.clear();
    setCardPhotoOverrideSeq((sequence) => sequence + 1);

    const controlledTargetId = controlledSelectedIdRef.current;
    const controlledIdx =
      controlledTargetId !== undefined
        ? store.records.findIndex((record) => record.id === controlledTargetId)
        : -1;
    const preserved =
      controlledIdx >= 0
        ? controlledIdx
        : previousStable && store.hasStableArchiveId(previousId)
          ? store.records.findIndex((record) => record.id === previousId)
          : -1;
    const nextIdx =
      preserved >= 0
        ? preserved
        : Math.max(0, Math.min(store.records.length - 1, defaultSelectedIndex));

    setSelectedIndex(nextIdx);
    selectedIndexRef.current = nextIdx;
    const record = store.records[nextIdx];
    selectedIdRef.current = record?.id ?? '';
    selectedIdStableRef.current = record ? store.hasStableArchiveId(record.id) : false;
    setHoveredIndex(null);
    setSearchFilter(store.categories[0] ?? '全部作品');
    rebuildColumnMemory(nextIdx);
    sceneRef.current?.reloadData(nextIdx);
    setStoreRevision((revision) => revision + 1);
    if (startedRef.current) prewarmDatasetProviders();
    hasMountedStoreRef.current = true;
  }, [
    rawRecords,
    columns,
    rawCategories,
    coverResolver,
    defaultSelectedIndex,
    dispatchDataChange,
    exposeWindowDebugApiRef,
    prewarmDatasetProviders,
    rebuildColumnMemory,
    cardPhotoOverridesRef,
    columnMemoryRef,
    controlledDetailOpenRef,
    controlledSelectedIdRef,
    readyRef,
    sceneRef,
    selectedIdRef,
    selectedIdStableRef,
    selectedIndexRef,
    setCardPhotoOverrideSeq,
    setDetailCardOpen,
    setHoveredIndex,
    setModalClosing,
    setModalOpen,
    setReady,
    setSearchFilter,
    setSelectedIndex,
    setStarted,
    setStartupError,
    setStartupFading,
    setStartupOverlayVisible,
    setStartupPhase,
    setStoreRevision,
    startedRef,
    storeRef,
  ]);

  useEffect(() => {
    if (controlledSelectedId === undefined) return;
    const store = storeRef.current;
    if (!store.records.length) return;
    const idx = store.records.findIndex((record) => record.id === controlledSelectedId);
    if (idx < 0 || idx === selectedIndexRef.current) return;
    setSelectedIndex(idx);
    selectedIndexRef.current = idx;
    selectedIdRef.current = store.records[idx].id;
    selectedIdStableRef.current = store.hasStableArchiveId(store.records[idx].id);
    rebuildColumnMemory(idx);
    sceneRef.current?.select(idx);
  }, [
    controlledSelectedId,
    storeRevision,
    rebuildColumnMemory,
    sceneRef,
    selectedIdRef,
    selectedIdStableRef,
    selectedIndexRef,
    setSelectedIndex,
    storeRef,
  ]);

  useEffect(() => {
    if (controlledDetailOpen === undefined) return;
    setDetailCardOpen(controlledDetailOpen);
    const scene = sceneRef.current;
    if (!scene) return;
    suppressDetailCallbackRef.current = true;
    try {
      if (ready && started && activeMode === 'detail') {
        scene.setDetailCardOpen(controlledDetailOpen);
      } else if (!controlledDetailOpen) {
        scene.setDetailCardOpen(false);
      }
    } finally {
      suppressDetailCallbackRef.current = false;
    }
  }, [
    controlledDetailOpen,
    ready,
    started,
    activeMode,
    sceneRef,
    setDetailCardOpen,
    suppressDetailCallbackRef,
  ]);

  useEffect(() => {
    if (controlledSortId === undefined) return;
    const store = storeRef.current;
    if (!store.records.length) return;
    const current = store.getActiveModelSortId();
    if (current === controlledSortId) return;
    if (controlledSortId === null) {
      store.sortArchiveByModel(null);
    } else {
      const matched = modelVotes.find(
        (model) => model.id === controlledSortId || model.name === controlledSortId,
      );
      const target: ArchiveModelSortTarget = matched
        ? {
            id: matched.id,
            name: matched.name,
            provider: matched.provider,
          }
        : {
            id: controlledSortId,
            name: controlledSortId,
            provider: modelProvider(controlledSortId),
          };
      store.sortArchiveByModel(target);
    }
    const controlledIdx =
      controlledSelectedIdRef.current !== undefined
        ? store.records.findIndex((record) => record.id === controlledSelectedIdRef.current)
        : -1;
    const nextIdx = controlledIdx >= 0 ? controlledIdx : 0;
    setSelectedIndex(nextIdx);
    selectedIndexRef.current = nextIdx;
    const record = store.records[nextIdx];
    selectedIdRef.current = record?.id ?? '';
    selectedIdStableRef.current = record ? store.hasStableArchiveId(record.id) : false;
    rebuildColumnMemory(nextIdx);
    const animateSort = startedRef.current && motionActive('selectionTransition');
    sceneRef.current?.reloadData(nextIdx, {
      animate: animateSort,
      rearrange: animateSort && motionActive('selectionWave'),
    });
    setStoreRevision((revision) => revision + 1);
    if (exposeWindowDebugApiRef.current) {
      dispatchDataChange('reorder');
    }
  }, [
    controlledSortId,
    storeRevision,
    modelVotes,
    motionActive,
    rebuildColumnMemory,
    dispatchDataChange,
    controlledSelectedIdRef,
    exposeWindowDebugApiRef,
    sceneRef,
    selectedIdRef,
    selectedIdStableRef,
    selectedIndexRef,
    setSelectedIndex,
    setStoreRevision,
    startedRef,
    storeRef,
  ]);

  return {
    prewarmDatasetProviders,
    rebuildColumnMemory,
  };
}
