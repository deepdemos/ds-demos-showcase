import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { ArchiveNavigation } from '../../archive-loop';
import type {
  ArchiveCoverResolver,
  ArchiveModelSortTarget,
  ArchiveRecordInput,
  ArchiveStore,
} from '../../data';
import type { ArchiveDataPayload, FetchAdapterOptions } from '../../data-source';
import { createFetchAdapter } from '../../data-source';
import type { ArchiveScene } from '../../scene';
import { sanitizeCoverUrl } from '../../url';
import {
  normalizeModelVotes,
  type ModelVoteEntry,
  type ModelVotePayload,
} from '../../model-votes-data';
import type { ModelVotesOverlayHandle } from './ModelVotesOverlay';
import type { ShowcaseMode } from './types';

interface SceneCardDebugMethods {
  setCardPhoto(source: string | null, index: number): void;
  setCardStats(
    stats: {
      sample?: string;
      downloads?: number;
      comments?: number;
    } | null,
    index?: number,
  ): void;
}

interface DebugApiSetters {
  setCardPhotoOverrideSeq: Dispatch<SetStateAction<number>>;
  setHoveredIndex: Dispatch<SetStateAction<number | null>>;
  setRuntimeVotesOverride: Dispatch<SetStateAction<ModelVotePayload | null | undefined>>;
  setSearchFilter: Dispatch<SetStateAction<string>>;
  setSelectedIndex: Dispatch<SetStateAction<number>>;
  setStoreRevision: Dispatch<SetStateAction<number>>;
}

interface ShowcaseDebugApiOptions {
  exposeWindowDebugApi: boolean;
  storeRef: MutableRefObject<ArchiveStore>;
  sceneRef: MutableRefObject<ArchiveScene | null>;
  modelVotesRef: MutableRefObject<ModelVotesOverlayHandle | null>;
  selectedIndexRef: MutableRefObject<number>;
  selectedIdRef: MutableRefObject<string>;
  selectedIdStableRef: MutableRefObject<boolean>;
  cardPhotoOverridesRef: MutableRefObject<Map<number, string | null>>;
  loadRequestRef: MutableRefObject<AbortController | null>;
  modelVotes: readonly ModelVoteEntry[];
  setters: DebugApiSetters;
  applyModelSort: (target: ArchiveModelSortTarget | null) => {
    activeId: string | null;
    matchCount: number;
    changed: boolean;
  };
  buildStats: () => Record<string, unknown>;
  dispatchDataChange: (kind?: 'replace' | 'update' | 'reorder') => void;
  openFile: () => void;
  rebuildColumnMemory: (index: number) => void;
  selectIndex: (index: number, navigation?: ArchiveNavigation) => void;
  setMode: (mode: ShowcaseMode) => void;
}

export function useShowcaseDebugApi(options: ShowcaseDebugApiOptions) {
  const {
    exposeWindowDebugApi,
    storeRef,
    sceneRef,
    modelVotesRef,
    selectedIndexRef,
    selectedIdRef,
    selectedIdStableRef,
    cardPhotoOverridesRef,
    loadRequestRef,
    modelVotes,
    setters,
    applyModelSort,
    buildStats,
    dispatchDataChange,
    openFile,
    rebuildColumnMemory,
    selectIndex,
    setMode,
  } = options;
  const {
    setCardPhotoOverrideSeq,
    setHoveredIndex,
    setRuntimeVotesOverride,
    setSearchFilter,
    setSelectedIndex,
    setStoreRevision,
  } = setters;

  useEffect(() => {
    if (!exposeWindowDebugApi) return;
    const applyRuntimePayload = (payload: ArchiveDataPayload) => {
      const snapshot = storeRef.current.setArchiveDataset(payload);
      if (payload && !Array.isArray(payload) && payload.modelVotes !== undefined) {
        const normalized = payload.modelVotes ? normalizeModelVotes(payload.modelVotes) : [];
        setRuntimeVotesOverride(payload.modelVotes);
        window.dispatchEvent(
          new CustomEvent('rhine:model-votes-change', {
            detail: normalized,
          }),
        );
      }
      cardPhotoOverridesRef.current.clear();
      setCardPhotoOverrideSeq((sequence) => sequence + 1);
      setHoveredIndex(null);
      setSelectedIndex(0);
      selectedIndexRef.current = 0;
      const firstRecord = storeRef.current.records[0];
      selectedIdRef.current = firstRecord?.id ?? '';
      selectedIdStableRef.current = firstRecord
        ? storeRef.current.hasStableArchiveId(firstRecord.id)
        : false;
      setSearchFilter(storeRef.current.categories[0] ?? '全部作品');
      rebuildColumnMemory(0);
      sceneRef.current?.reloadData(0);
      setStoreRevision((revision) => revision + 1);
      dispatchDataChange('replace');
      return snapshot;
    };
    const rhineDebug = {
      archive: () => setMode('archive'),
      detail: () => openFile(),
      setDetailCardOpen: (open: boolean) => sceneRef.current?.setDetailCardOpen(Boolean(open)),
      select: (index: number) => {
        if (!storeRef.current.records.length || !Number.isFinite(index)) {
          return;
        }
        selectIndex(index);
      },
      replayIntro: () => sceneRef.current?.playIntro(),
      slotLightGain: (gain: number) => sceneRef.current?.setOverviewSlotLightGain(gain),
      setCardPhoto: (source: string | null, index?: number) => {
        const length = storeRef.current.records.length;
        if (!length) return;
        const target =
          index === undefined || !Number.isFinite(index)
            ? selectedIndexRef.current
            : Math.max(0, Math.min(length - 1, Math.floor(index)));
        const safeSource = source === null ? null : (sanitizeCoverUrl(source) ?? null);
        if (source !== null && safeSource === null) return;
        (sceneRef.current as (ArchiveScene & SceneCardDebugMethods) | null)?.setCardPhoto(
          safeSource,
          target,
        );
        cardPhotoOverridesRef.current.set(target, safeSource);
        setCardPhotoOverrideSeq((sequence) => sequence + 1);
      },
      setCardStats: (
        stats: {
          sample?: string;
          downloads?: number;
          comments?: number;
        } | null,
        index?: number,
      ) =>
        (sceneRef.current as (ArchiveScene & SceneCardDebugMethods) | null)?.setCardStats(
          stats,
          index,
        ),
      setData: (payload: ArchiveDataPayload) => applyRuntimePayload(payload),
      loadData: async (url: string, fetchOptions?: FetchAdapterOptions) => {
        loadRequestRef.current?.abort();
        const controller = new AbortController();
        loadRequestRef.current = controller;
        try {
          const payload = await createFetchAdapter(url, fetchOptions).load(controller.signal);
          if (controller.signal.aborted) {
            throw controller.signal.reason;
          }
          return applyRuntimePayload(payload);
        } finally {
          if (loadRequestRef.current === controller) {
            loadRequestRef.current = null;
          }
        }
      },
      updateRecord: (idOrIndex: string | number, patch: Partial<ArchiveRecordInput>) => {
        const event = storeRef.current.updateArchiveRecord(idOrIndex, patch);
        if (event && event.kind === 'update') {
          if (event.layoutChanged) {
            sceneRef.current?.reloadData(selectedIndexRef.current);
          } else {
            sceneRef.current?.refreshRecord(event.updatedIndex, {
              coverChanged: false,
              statsChanged: event.statsChanged,
            });
          }
          setStoreRevision((revision) => revision + 1);
          dispatchDataChange('update');
        }
        return event;
      },
      setCoverResolver: (resolver: ArchiveCoverResolver | null) => {
        storeRef.current.setCoverResolver(resolver);
        cardPhotoOverridesRef.current.clear();
        setCardPhotoOverrideSeq((sequence) => sequence + 1);
        sceneRef.current?.reloadData(selectedIndexRef.current);
        setStoreRevision((revision) => revision + 1);
      },
      getData: storeRef.current.getArchiveDatasetSnapshot,
      setModelVotes: (payload: ModelVotePayload | null) => {
        const normalized = payload ? normalizeModelVotes(payload) : [];
        setRuntimeVotesOverride(payload);
        window.dispatchEvent(
          new CustomEvent('rhine:model-votes-change', {
            detail: normalized,
          }),
        );
        return normalized;
      },
      getModelVotes: () => modelVotes,
      setModelVotesOpen: (open: boolean) => modelVotesRef.current?.setOpen(Boolean(open)),
      sortByModel: (idOrName?: string | null) => {
        if (idOrName == null) return applyModelSort(null);
        const clean = String(idOrName).trim();
        if (!clean) return applyModelSort(null);
        const matched = modelVotes.find((item) => item.id === clean || item.name === clean);
        return applyModelSort(
          matched
            ? matched
            : {
                id: clean,
                name: clean,
              },
        );
      },
      stats: buildStats,
    };
    Object.assign(window, { rhine: rhineDebug });
    return () => {
      if ((window as unknown as { rhine?: unknown }).rhine === rhineDebug) {
        delete (window as unknown as { rhine?: unknown }).rhine;
      }
    };
  }, [
    applyModelSort,
    buildStats,
    cardPhotoOverridesRef,
    dispatchDataChange,
    exposeWindowDebugApi,
    loadRequestRef,
    modelVotes,
    modelVotesRef,
    openFile,
    rebuildColumnMemory,
    sceneRef,
    selectIndex,
    selectedIdRef,
    selectedIdStableRef,
    selectedIndexRef,
    setCardPhotoOverrideSeq,
    setHoveredIndex,
    setMode,
    setRuntimeVotesOverride,
    setSearchFilter,
    setSelectedIndex,
    setStoreRevision,
    storeRef,
  ]);
}
