import type { CSSProperties } from 'react';
import type { ArchiveCoverResolver, ArchiveRecord, ArchiveRecordInput } from '../../data';
import type { ModelVotePayload } from '../../model-votes-data';
import type { RenderQuality } from '../../render-quality';

export type ShowcaseMode = 'archive' | 'detail';

export interface ArchiveShowcaseProps {
  records: readonly ArchiveRecordInput[];
  columns?: readonly string[];
  categories?: readonly string[];
  modelVotes?: ModelVotePayload | null;
  coverResolver?: ArchiveCoverResolver | null;
  resolveAssetUrl?: (path: string) => string;
  mode?: ShowcaseMode;
  defaultMode?: ShowcaseMode;
  onModeChange?: (mode: ShowcaseMode) => void;
  selectedId?: string;
  defaultSelectedIndex?: number;
  onSelectRecord?: (record: ArchiveRecord, index: number) => void;
  detailOpen?: boolean;
  onDetailOpenChange?: (open: boolean) => void;
  activeModelSortId?: string | null;
  onModelSortChange?: (modelId: string | null) => void;
  skipStartupGate?: boolean;
  skipInitialStartupReveal?: boolean;
  reducedMotion?: boolean;
  quality?: Partial<RenderQuality>;
  superPerformance?: boolean;
  className?: string;
  style?: CSSProperties;
  onReady?: () => void;
  onError?: (error: unknown) => void;
  onCopyPrompt?: (text: string, record: ArchiveRecord) => Promise<boolean> | boolean | void;
  exposeWindowDebugApi?: boolean;
  startupPortalTarget?: HTMLElement | null;
}

export interface ArchiveShowcaseHandle {
  setMode: (mode: ShowcaseMode) => void;
  selectIndex: (index: number) => void;
  setDetailOpen: (open: boolean) => void;
  replayIntro: () => void;
  sortByModel: (idOrName?: string | null) => {
    activeId: string | null;
    matchCount: number;
    changed: boolean;
  };
  setModelVotesOpen: (open: boolean) => void;
  openSearch: () => void;
  closeSearch: () => void;
  getStats: () => Record<string, unknown>;
}
