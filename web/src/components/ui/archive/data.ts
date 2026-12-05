import { createArchiveStore, defaultArchiveDataset } from './data-store.ts';
import type { ArchiveRecord } from './data-types.ts';

export type {
  ArchiveCardStats,
  ArchiveCoverResolver,
  ArchiveDataAdapter,
  ArchiveDataChangeEvent,
  ArchiveDatasetInput,
  ArchiveDatasetSnapshot,
  ArchiveDataSource,
  ArchiveModelSortTarget,
  ArchiveRecord,
  ArchiveRecordInput,
  ArchiveStore,
} from './data-types.ts';
export { normalizeArchiveDataset } from './data-normalize.ts';
export { createArchiveStore, resolveRecordPrompt } from './data-store.ts';
export {
  formatArchiveCardStats,
  resolveArchiveCardStats,
  type ArchiveCardStatsDisplay,
} from './data-stats.ts';

// The repository ships an empty store. Data is supplied by the host at runtime.
export const defaultArchiveStore = createArchiveStore(defaultArchiveDataset, {
  builtin: true,
});

export const records: ArchiveRecord[] = defaultArchiveStore.records;
export const categories: string[] = defaultArchiveStore.categories;
export const archiveColumns: string[] = defaultArchiveStore.archiveColumns;

export const setArchiveDataset = defaultArchiveStore.setArchiveDataset;
export const getActiveModelSortId = defaultArchiveStore.getActiveModelSortId;
export const sortArchiveByModel = defaultArchiveStore.sortArchiveByModel;
export const updateArchiveRecord = defaultArchiveStore.updateArchiveRecord;
export const setCoverResolver = defaultArchiveStore.setCoverResolver;
export const resolveRecordCover = defaultArchiveStore.resolveRecordCover;
export const getArchiveDataVersion = defaultArchiveStore.getArchiveDataVersion;
export const getArchiveDatasetVersion = defaultArchiveStore.getArchiveDatasetVersion;
export const getArchiveBookmarkScope = defaultArchiveStore.getArchiveBookmarkScope;
export const hasStableArchiveId = defaultArchiveStore.hasStableArchiveId;
export const getArchiveDatasetSnapshot = defaultArchiveStore.getArchiveDatasetSnapshot;
export const subscribeArchiveData = defaultArchiveStore.subscribeArchiveData;
export const columnFiles = defaultArchiveStore.columnFiles;
export const fileLocation = defaultArchiveStore.fileLocation;
export const fileAtSlot = defaultArchiveStore.fileAtSlot;
