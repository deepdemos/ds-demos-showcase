import { useRef, useState, type MutableRefObject } from 'react';
import {
  createArchiveStore,
  type ArchiveRecord,
  type ArchiveRecordInput,
  type ArchiveStore,
} from '../../data';
import type { ModelVotePayload } from '../../model-votes-data';
import type { ArchiveScene } from '../../scene';
import type { ArchiveCoverPreviewHandle } from './ArchiveCoverPreview';
import type { StartupPhase } from './ArchiveStartupOverlay';
import type { ArchiveTitleOverlayHandle } from './ArchiveTitleOverlay';
import type { ArchiveToastHandle } from './ArchiveToast';
import type { DetailAccessRegionHandle } from './DetailAccessRegion';
import type { MobileControlsHandle } from './MobileControls';
import type { MobileDetailSheetHandle } from './MobileDetailSheet';
import type { ModelVotesOverlayHandle } from './ModelVotesOverlay';
import type { SearchModalHandle } from './SearchModal';
import type { ShowcaseMode } from './types';

interface ShowcaseStateOptions {
  rawRecords: readonly ArchiveRecordInput[];
  controlledMode?: ShowcaseMode;
  defaultMode: ShowcaseMode;
  controlledSelectedId?: string;
  defaultSelectedIndex: number;
  controlledDetailOpen?: boolean;
  skipStartupGate: boolean;
  exposeWindowDebugApi: boolean;
  resolveAssetUrl: (path: string) => string;
  onReady?: () => void;
  onError?: (error: unknown) => void;
  onModeChange?: (mode: ShowcaseMode) => void;
  onSelectRecord?: (record: ArchiveRecord, index: number) => void;
  onDetailOpenChange?: (open: boolean) => void;
  onModelSortChange?: (modelId: string | null) => void;
  onCopyPrompt?: (text: string, record: ArchiveRecord) => Promise<boolean> | boolean | void;
}

export function useShowcaseState({
  rawRecords,
  controlledMode,
  defaultMode,
  controlledSelectedId,
  defaultSelectedIndex,
  controlledDetailOpen,
  skipStartupGate,
  exposeWindowDebugApi,
  resolveAssetUrl,
  onReady,
  onError,
  onModeChange,
  onSelectRecord,
  onDetailOpenChange,
  onModelSortChange,
  onCopyPrompt,
}: ShowcaseStateOptions) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const sceneContainerRef = useRef<HTMLDivElement | null>(null);
  const atmosphereRef = useRef<HTMLDivElement | null>(null);
  const titleOverlayRef = useRef<ArchiveTitleOverlayHandle | null>(null);
  const coverPreviewRef = useRef<ArchiveCoverPreviewHandle | null>(null);
  const modelVotesRef = useRef<ModelVotesOverlayHandle | null>(null);
  const mobileControlsRef = useRef<MobileControlsHandle | null>(null);
  const mobileSheetRef = useRef<MobileDetailSheetHandle | null>(null);
  const detailAccessRef = useRef<DetailAccessRegionHandle | null>(null);
  const searchModalRef = useRef<SearchModalHandle | null>(null);
  const toastRef = useRef<ArchiveToastHandle | null>(null);

  const storeRef = useRef<ArchiveStore>(createArchiveStore());
  const sceneRef = useRef<ArchiveScene | null>(null);
  const [storeRevision, setStoreRevision] = useState(0);
  const [uncontrolledMode, setUncontrolledMode] = useState<ShowcaseMode>(defaultMode);
  const activeMode = controlledMode ?? uncontrolledMode;
  const [selectedIndex, setSelectedIndex] = useState(defaultSelectedIndex);
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [detailCardOpen, setDetailCardOpen] = useState(Boolean(controlledDetailOpen));
  const [introActive, setIntroActive] = useState(false);

  const [startupPhase, setStartupPhase] = useState<StartupPhase>(() =>
    rawRecords.length === 0 ? 'empty' : 'loading',
  );
  const [startupOverlayVisible, setStartupOverlayVisible] = useState(
    () => rawRecords.length === 0 || !skipStartupGate,
  );
  const [startupFading, setStartupFading] = useState(false);
  const [startupError, setStartupError] = useState<unknown>(undefined);
  const [started, setStarted] = useState(false);
  const [ready, setReady] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [modalClosing, setModalClosing] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchFilter, setSearchFilter] = useState('全部作品');
  const [cardPhotoOverrideSeq, setCardPhotoOverrideSeq] = useState(0);
  const [runtimeVotesOverride, setRuntimeVotesOverride] = useState<
    ModelVotePayload | null | undefined
  >(undefined);

  const cardPhotoOverridesRef = useRef(new Map<number, string | null>());
  const columnMemoryRef = useRef<number[]>([]);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const pendingDetailFocusRef = useRef(false);
  const selectedIdRef = useRef('');
  const selectedIdStableRef = useRef(false);
  const fpsRef = useRef(0);
  const activeModeRef = useRef(activeMode);
  activeModeRef.current = activeMode;
  const selectedIndexRef = useRef(selectedIndex);
  selectedIndexRef.current = selectedIndex;
  const startedRef = useRef(started);
  startedRef.current = started;
  const readyRef = useRef(ready);
  readyRef.current = ready;
  const modalOpenRef = useRef(modalOpen);
  modalOpenRef.current = modalOpen;
  const modalClosingRef = useRef(modalClosing);
  modalClosingRef.current = modalClosing;
  const skipStartupGateRef = useRef(skipStartupGate);
  skipStartupGateRef.current = skipStartupGate;
  const controlledModeRef = useRef(controlledMode);
  controlledModeRef.current = controlledMode;
  const controlledSelectedIdRef = useRef(controlledSelectedId) as MutableRefObject<
    string | undefined
  >;
  controlledSelectedIdRef.current = controlledSelectedId;
  const controlledDetailOpenRef = useRef(controlledDetailOpen) as MutableRefObject<
    boolean | undefined
  >;
  controlledDetailOpenRef.current = controlledDetailOpen;
  const startupPhaseRef = useRef<StartupPhase>(startupPhase);
  startupPhaseRef.current = startupPhase;
  const exposeWindowDebugApiRef = useRef(exposeWindowDebugApi);
  exposeWindowDebugApiRef.current = exposeWindowDebugApi;
  const runtimeTimersRef = useRef<Set<number>>(new Set());
  const focusRafRef = useRef(0);
  const loadRequestRef = useRef<AbortController | null>(null);
  const suppressDetailCallbackRef = useRef(false);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const onModeChangeRef = useRef(onModeChange);
  onModeChangeRef.current = onModeChange;
  const onSelectRecordRef = useRef(onSelectRecord);
  onSelectRecordRef.current = onSelectRecord;
  const onDetailOpenChangeRef = useRef(onDetailOpenChange);
  onDetailOpenChangeRef.current = onDetailOpenChange;
  const onModelSortChangeRef = useRef(onModelSortChange);
  onModelSortChangeRef.current = onModelSortChange;
  const onCopyPromptRef = useRef(onCopyPrompt);
  onCopyPromptRef.current = onCopyPrompt;
  const resolveAssetUrlRef = useRef(resolveAssetUrl);
  resolveAssetUrlRef.current = resolveAssetUrl;

  return {
    activeMode,
    activeModeRef,
    atmosphereRef,
    cardPhotoOverrideSeq,
    cardPhotoOverridesRef,
    columnMemoryRef,
    controlledDetailOpenRef,
    controlledModeRef,
    controlledSelectedIdRef,
    coverPreviewRef,
    detailAccessRef,
    detailCardOpen,
    exposeWindowDebugApiRef,
    focusRafRef,
    fpsRef,
    hoveredIndex,
    introActive,
    loadRequestRef,
    mobileControlsRef,
    mobileSheetRef,
    modalClosing,
    modalClosingRef,
    modalOpen,
    modalOpenRef,
    modelVotesRef,
    onCopyPromptRef,
    onDetailOpenChangeRef,
    onErrorRef,
    onModeChangeRef,
    onModelSortChangeRef,
    onReadyRef,
    onSelectRecordRef,
    pendingDetailFocusRef,
    previousFocusRef,
    ready,
    readyRef,
    resolveAssetUrlRef,
    runtimeTimersRef,
    runtimeVotesOverride,
    sceneContainerRef,
    sceneRef,
    searchFilter,
    searchModalRef,
    searchQuery,
    selectedIdRef,
    selectedIdStableRef,
    selectedIndex,
    selectedIndexRef,
    setCardPhotoOverrideSeq,
    setDetailCardOpen,
    setHoveredIndex,
    setIntroActive,
    setModalClosing,
    setModalOpen,
    setReady,
    setRuntimeVotesOverride,
    setSearchFilter,
    setSearchQuery,
    setSelectedIndex,
    setStarted,
    setStartupError,
    setStartupFading,
    setStartupOverlayVisible,
    setStartupPhase,
    setStoreRevision,
    setUncontrolledMode,
    skipStartupGateRef,
    stageRef,
    started,
    startedRef,
    startupError,
    startupFading,
    startupOverlayVisible,
    startupPhase,
    startupPhaseRef,
    storeRef,
    storeRevision,
    suppressDetailCallbackRef,
    titleOverlayRef,
    toastRef,
    viewportRef,
  };
}
