import type { ModelProvider } from './model-provider.ts';
import type { ModelVotePayload } from './model-votes-data.ts';

export interface ArchiveModelSortTarget {
  id: string;
  name: string;
  provider?: ModelProvider;
}

export interface ArchiveCardStats {
  /** Missing sample means the score is still loading or unavailable. */
  sample?: string;
  /** Missing count means unknown; a real zero remains zero. */
  downloads?: number;
  /** Missing count means unknown; a real zero remains zero. */
  comments?: number;
}

export interface ArchiveRecord {
  id: string;
  title: string;
  en: string;
  department: string;
  category: string;
  date: string;
  lead: string;
  clearance: string;
  abstract: string;
  prompt?: string;
  findings: string[];
  source: string;
  cover?: string;
  stats?: ArchiveCardStats;
}

export interface ArchiveRecordInput {
  id?: string;
  title: string;
  en?: string;
  department?: string;
  category?: string;
  date?: string;
  lead?: string;
  clearance?: string;
  abstract?: string;
  prompt?: string | null;
  findings?: string[];
  source?: string;
  cover?: string | null;
  stats?: ArchiveCardStats | null;
}

export type ArchiveCoverResolver = (
  cover: string,
  record: ArchiveRecord,
  index: number,
) => string | null;

export interface ArchiveDatasetInput {
  records: ArchiveRecordInput[];
  columns?: string[];
  categories?: string[];
  coverResolver?: ArchiveCoverResolver | null;
  /** Reserved for a future bookmark UI: namespaces persisted record IDs. */
  bookmarkScope?: string;
  modelVotes?: ModelVotePayload;
}

export interface ArchiveDataAdapter {
  load(
    signal?: AbortSignal,
  ):
    | Promise<ArchiveDatasetInput | ArchiveRecordInput[]>
    | ArchiveDatasetInput
    | ArchiveRecordInput[];
}

export interface ArchiveDatasetSnapshot {
  version: number;
  records: ArchiveRecord[];
  columns: string[];
  categories: string[];
}

export type ArchiveDataChangeEvent = { version: number; datasetVersion: number } & (
  | { kind: 'replace' | 'cover-resolver' | 'reorder' }
  | {
      kind: 'update';
      updatedIndex: number;
      previousRecord: ArchiveRecord;
      /** Reserved for bookmark migration when a record is renumbered. */
      previousStableId: boolean;
      layoutChanged: boolean;
      statsChanged: boolean;
    }
);

export type ArchiveDataListener = (event: ArchiveDataChangeEvent) => void;

/** Read-only view consumed by rendering and loop modules (decoupled from singletons). */
export interface ArchiveDataSource {
  readonly records: readonly ArchiveRecord[];
  readonly categories: readonly string[];
  readonly archiveColumns: readonly string[];
  columnFiles(lane: number): readonly number[];
  fileLocation(index: number): { lane: number; row: number; slot: number };
  fileAtSlot(slot: number): number;
  resolveRecordCover(record: ArchiveRecord | undefined, index: number): string | null;
  resolveRecordPrompt(record: ArchiveRecord | undefined): string;
}

export interface ArchiveStore extends ArchiveDataSource {
  readonly records: ArchiveRecord[];
  readonly categories: string[];
  readonly archiveColumns: string[];
  setArchiveDataset(input: ArchiveDatasetInput | ArchiveRecordInput[]): ArchiveDatasetSnapshot;
  getActiveModelSortId(): string | null;
  sortArchiveByModel(target: ArchiveModelSortTarget | null): {
    activeId: string | null;
    matchCount: number;
    changed: boolean;
  };
  updateArchiveRecord(
    idOrIndex: string | number,
    patch: Partial<ArchiveRecordInput>,
  ): ArchiveDataChangeEvent | null;
  setCoverResolver(resolver: ArchiveCoverResolver | null): void;
  getArchiveDataVersion(): number;
  getArchiveDatasetVersion(): number;
  getArchiveBookmarkScope(): string | null;
  hasStableArchiveId(id: string): boolean;
  getArchiveDatasetSnapshot(): ArchiveDatasetSnapshot;
  subscribeArchiveData(listener: ArchiveDataListener): () => void;
}
