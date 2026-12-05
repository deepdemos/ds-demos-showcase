import content from './content/archives.json' with { type: 'json' };
import { sanitizeCoverUrl } from './url.ts';
import {
  ALL_CATEGORY_LABEL,
  cleanText,
  normalizeArchiveDataset,
  normalizeRecord,
} from './data-normalize.ts';
import {
  buildModelSortMatcher,
  buildSortedLanePlan,
  modelMatchTier,
  type SortScoredItem,
} from './data-sort.ts';
import type {
  ArchiveCoverResolver,
  ArchiveDataChangeEvent,
  ArchiveDataListener,
  ArchiveDatasetInput,
  ArchiveDatasetSnapshot,
  ArchiveModelSortTarget,
  ArchiveRecord,
  ArchiveRecordInput,
  ArchiveStore,
} from './data-types.ts';

export const defaultArchiveDataset: ArchiveDatasetInput = {
  columns: [...content.columns],
  categories: [...content.categories],
  records: content.records as ArchiveRecordInput[],
};

export function resolveRecordPrompt(record: ArchiveRecord | undefined): string {
  return record?.prompt?.trim() ?? '';
}

/**
 * Create an isolated archive data store instance.
 * Useful for multi-instance rendering, isolated unit tests, or custom host wiring.
 */
export function createArchiveStore(
  initialDataset: ArchiveDatasetInput | ArchiveRecordInput[] = defaultArchiveDataset,
  options: { builtin?: boolean } = {},
): ArchiveStore {
  const records: ArchiveRecord[] = [];
  const categories: string[] = [];
  const archiveColumns: string[] = [];

  let dataVersion = 0;
  let datasetVersion = 0;
  let slotStride = 32;
  let laneFilesCache: number[][] = [];
  let locationCache: Array<{ lane: number; row: number; slot: number }> = [];
  let baseRecordsOrder: ArchiveRecord[] = [];
  let baseColumnsOrder: string[] = [];
  let sortedLaneGroups: number[][] | null = null;
  let activeModelSortId: string | null = null;
  let globalCoverResolver: ArchiveCoverResolver | null = null;
  let datasetCoverResolver: ArchiveCoverResolver | null | undefined;
  /** Reserved bookmark namespace: `"builtin"`, `"external:<scope>"` or `null`. */
  let bookmarkScope: string | null = null;
  let stableRecordIds = new Set<string>();
  const listeners = new Set<ArchiveDataListener>();

  function syncCategoriesFromRecords() {
    const present = new Set<string>();
    for (const record of records) {
      present.add(record.category);
    }
    const ordered: string[] = [];
    for (const cat of categories.slice(1)) {
      if (present.has(cat) && !ordered.includes(cat)) ordered.push(cat);
    }
    for (const col of baseColumnsOrder) {
      if (present.has(col) && !ordered.includes(col)) ordered.push(col);
    }
    for (const record of records) {
      if (!ordered.includes(record.category)) ordered.push(record.category);
    }
    categories.splice(0, categories.length, ALL_CATEGORY_LABEL, ...ordered);
  }

  function rebuildIndexCaches() {
    if (sortedLaneGroups !== null) {
      syncCategoriesFromRecords();
      laneFilesCache = sortedLaneGroups.map((files) => [...files]);
    } else {
      const laneBuckets = new Map<string, number[]>();
      for (const col of archiveColumns) {
        laneBuckets.set(col, []);
      }
      records.forEach((record, index) => {
        let bucket = laneBuckets.get(record.category);
        if (!bucket) {
          bucket = [];
          laneBuckets.set(record.category, bucket);
          archiveColumns.push(record.category);
        }
        bucket.push(index);
      });
      const nonEmptyColumns = archiveColumns.filter(
        (col) => (laneBuckets.get(col)?.length ?? 0) > 0,
      );
      archiveColumns.splice(0, archiveColumns.length, ...nonEmptyColumns);
      const activeSet = new Set(archiveColumns);
      const nonEmptyCategories = categories.slice(1).filter((cat) => activeSet.has(cat));
      for (const col of archiveColumns) {
        if (!nonEmptyCategories.includes(col)) nonEmptyCategories.push(col);
      }
      categories.splice(0, categories.length, ALL_CATEGORY_LABEL, ...nonEmptyCategories);

      laneFilesCache = archiveColumns.map((col) => laneBuckets.get(col) ?? []);
    }
    const maxLaneLength = laneFilesCache.reduce((max, files) => Math.max(max, files.length), 0);
    slotStride = Math.max(32, 12 + maxLaneLength);
    locationCache = new Array(records.length);
    laneFilesCache.forEach((files, lane) => {
      files.forEach((recordIndex, pos) => {
        const row = 12 + pos;
        locationCache[recordIndex] = { lane, row, slot: lane * slotStride + row };
      });
    });
  }

  function emitDataChange(event: ArchiveDataChangeEvent) {
    for (const listener of [...listeners]) {
      if (event.version !== dataVersion) break;
      try {
        listener(event);
      } catch (error) {
        console.error('[archive] 数据变更监听器执行失败。', error);
      }
    }
  }

  function getArchiveDatasetSnapshot(): ArchiveDatasetSnapshot {
    const trueCategories = categories.slice(1);
    let snapshotColumns: string[];
    if (sortedLaneGroups !== null) {
      const present = new Set(trueCategories);
      snapshotColumns = baseColumnsOrder.filter((col) => present.has(col));
      for (const cat of trueCategories) {
        if (!snapshotColumns.includes(cat)) snapshotColumns.push(cat);
      }
    } else {
      snapshotColumns = [...archiveColumns];
    }
    return {
      version: dataVersion,
      records: records.map((record) => ({
        ...record,
        findings: [...record.findings],
        stats: record.stats ? { ...record.stats } : undefined,
      })),
      columns: snapshotColumns,
      categories: trueCategories,
    };
  }

  function setArchiveDataset(
    input: ArchiveDatasetInput | ArchiveRecordInput[],
  ): ArchiveDatasetSnapshot {
    const normalized = normalizeArchiveDataset(input);
    sortedLaneGroups = null;
    records.splice(0, records.length, ...normalized.records);
    archiveColumns.splice(0, archiveColumns.length, ...normalized.columns);
    categories.splice(0, categories.length, ALL_CATEGORY_LABEL, ...normalized.categories);
    datasetCoverResolver = normalized.coverResolver;
    bookmarkScope = normalized.bookmarkScope ? `external:${normalized.bookmarkScope}` : null;
    stableRecordIds = normalized.stableIds;
    baseColumnsOrder = [];
    rebuildIndexCaches();
    baseRecordsOrder = [...records];
    baseColumnsOrder = [...archiveColumns];
    activeModelSortId = null;
    datasetVersion = ++dataVersion;
    emitDataChange({ kind: 'replace', version: dataVersion, datasetVersion });
    return getArchiveDatasetSnapshot();
  }

  function sortArchiveByModel(target: ArchiveModelSortTarget | null): {
    activeId: string | null;
    matchCount: number;
    changed: boolean;
  } {
    if (target === null) {
      if (activeModelSortId === null) {
        return { activeId: null, matchCount: 0, changed: false };
      }
      sortedLaneGroups = null;
      records.splice(0, records.length, ...baseRecordsOrder);
      archiveColumns.splice(0, archiveColumns.length, ...baseColumnsOrder);
      activeModelSortId = null;
      rebuildIndexCaches();
      dataVersion++;
      emitDataChange({ kind: 'reorder', version: dataVersion, datasetVersion });
      return { activeId: null, matchCount: records.length, changed: true };
    }

    if (baseRecordsOrder.length === 0) {
      return { activeId: activeModelSortId, matchCount: 0, changed: false };
    }

    const matcher = buildModelSortMatcher(target);
    const scored: SortScoredItem[] = baseRecordsOrder.map((record, index) => ({
      record,
      index,
      tier: modelMatchTier(record, matcher),
    }));
    const matchCount = scored.reduce((sum, item) => sum + (item.tier < 3 ? 1 : 0), 0);
    if (matchCount === 0) {
      return { activeId: activeModelSortId, matchCount: 0, changed: false };
    }

    scored.sort((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier;
      return a.index - b.index;
    });

    const { orderedRecords, laneGroups, columnLabels } = buildSortedLanePlan(
      scored,
      target.name,
      baseColumnsOrder.length,
    );

    sortedLaneGroups = laneGroups;
    records.splice(0, records.length, ...orderedRecords);
    archiveColumns.splice(0, archiveColumns.length, ...columnLabels);
    activeModelSortId = target.id;
    rebuildIndexCaches();
    dataVersion++;
    emitDataChange({ kind: 'reorder', version: dataVersion, datasetVersion });
    return { activeId: activeModelSortId, matchCount, changed: true };
  }

  function updateArchiveRecord(
    idOrIndex: string | number,
    patch: Partial<ArchiveRecordInput>,
  ): ArchiveDataChangeEvent | null {
    if (typeof idOrIndex === 'number' && !Number.isFinite(idOrIndex)) {
      return null;
    }
    const index =
      typeof idOrIndex === 'number'
        ? Math.trunc(idOrIndex)
        : records.findIndex((r) => r.id === idOrIndex);
    if (index < 0 || index >= records.length) return null;

    const current = records[index];
    const previousStableId = stableRecordIds.has(current.id);
    const mergedInput: ArchiveRecordInput = {
      ...current,
      ...patch,
      id: cleanText(patch.id, current.id),
      cover: patch.cover === null ? undefined : (patch.cover ?? current.cover),
      stats: patch.stats === null ? undefined : (patch.stats ?? current.stats),
    };
    const usedIds = new Set(records.filter((_, i) => i !== index).map((r) => r.id));
    const next = normalizeRecord(mergedInput, index, usedIds, current.category);
    const categoryChanged = next.category !== current.category;
    records[index] = next;
    const baseIdx = baseRecordsOrder.findIndex((item) => item.id === current.id);
    if (baseIdx >= 0) {
      baseRecordsOrder[baseIdx] = next;
    }
    if (next.id !== current.id) {
      stableRecordIds.delete(current.id);
      if (next.id === cleanText(patch.id)) stableRecordIds.add(next.id);
    }

    dataVersion++;
    const effectiveLayoutChanged = categoryChanged && sortedLaneGroups === null;
    if (categoryChanged) {
      if (sortedLaneGroups === null && !archiveColumns.includes(next.category)) {
        archiveColumns.push(next.category);
      }
      if (!baseColumnsOrder.includes(next.category)) {
        baseColumnsOrder.push(next.category);
      }
      const presentBaseCategories = new Set(baseRecordsOrder.map((item) => item.category));
      baseColumnsOrder = baseColumnsOrder.filter((col) => presentBaseCategories.has(col));
      if (!categories.includes(next.category)) {
        categories.push(next.category);
      }
      const nextCategories = categories.slice(1).filter((cat) => presentBaseCategories.has(cat));
      categories.splice(0, categories.length, ALL_CATEGORY_LABEL, ...nextCategories);
      rebuildIndexCaches();
    }

    const event: ArchiveDataChangeEvent = {
      kind: 'update',
      version: dataVersion,
      datasetVersion,
      updatedIndex: index,
      previousRecord: current,
      previousStableId,
      layoutChanged: effectiveLayoutChanged,
      statsChanged: Object.hasOwn(patch, 'stats'),
    };
    emitDataChange(event);
    return event;
  }

  function setCoverResolver(resolver: ArchiveCoverResolver | null) {
    globalCoverResolver = resolver;
    datasetCoverResolver = undefined;
    dataVersion++;
    emitDataChange({ kind: 'cover-resolver', version: dataVersion, datasetVersion });
  }

  function resolveRecordCover(record: ArchiveRecord | undefined, index: number): string | null {
    if (!record?.cover) return null;
    const activeCoverResolver =
      datasetCoverResolver === undefined ? globalCoverResolver : datasetCoverResolver;
    if (!activeCoverResolver) return record.cover;
    try {
      return sanitizeCoverUrl(activeCoverResolver(record.cover, record, index)) ?? null;
    } catch (error) {
      console.warn('[archive] coverResolver 执行失败，回退原始封面地址。', error);
      return record.cover;
    }
  }

  function columnFiles(lane: number) {
    return laneFilesCache[lane] ?? [];
  }

  function fileLocation(index: number) {
    return locationCache[index] ?? { lane: 0, row: 12, slot: 12 };
  }

  function fileAtSlot(slot: number) {
    const files = columnFiles(Math.floor(slot / slotStride));
    if (!files.length) return 0;
    return files[Math.max(0, Math.min(files.length - 1, (slot % slotStride) - 12))];
  }

  const isEmptyDataset =
    initialDataset != null &&
    typeof initialDataset === 'object' &&
    !Array.isArray(initialDataset) &&
    Array.isArray(initialDataset.records) &&
    initialDataset.records.length === 0;
  if (isEmptyDataset) {
    if (
      (Array.isArray(initialDataset.columns) && initialDataset.columns.length > 0) ||
      (Array.isArray(initialDataset.categories) && initialDataset.categories.length > 0)
    ) {
      throw new Error('空档案数据集不能声明非空分类或列配置。');
    }
    if (initialDataset.coverResolver !== undefined) {
      datasetCoverResolver = initialDataset.coverResolver;
    }
    rebuildIndexCaches();
  } else {
    setArchiveDataset(initialDataset);
  }
  if (options.builtin) {
    bookmarkScope = 'builtin';
    dataVersion = 0;
    datasetVersion = 0;
  }

  return {
    records,
    categories,
    archiveColumns,
    setArchiveDataset,
    getActiveModelSortId: () => activeModelSortId,
    sortArchiveByModel,
    updateArchiveRecord,
    setCoverResolver,
    resolveRecordCover,
    resolveRecordPrompt,
    getArchiveDataVersion: () => dataVersion,
    getArchiveDatasetVersion: () => datasetVersion,
    getArchiveBookmarkScope: () => bookmarkScope,
    hasStableArchiveId: (id: string) => stableRecordIds.has(id),
    getArchiveDatasetSnapshot,
    subscribeArchiveData: (listener: ArchiveDataListener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    columnFiles,
    fileLocation,
    fileAtSlot,
  };
}
