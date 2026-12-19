import { useEffect, useMemo, type MutableRefObject } from 'react';
import type { ArchiveRecord, ArchiveRecordInput, ArchiveStore } from '../../data';
import { modelProvider, type ModelProvider } from '../../model-provider';
import type { MotionKey } from '../../motion-preferences';
import { isDirectCoverUrl } from '../../url';
import type { MobileSheetState } from './MobileDetailSheet';
import type { ShowcaseMode } from './types';
import baseStyles from './ArchiveShowcase.module.css';
import modelVotesStyles from './showcase-model-votes.module.css';
import panelStyles from './showcase-panels.module.css';
import responsiveStyles from './showcase-responsive.module.css';

interface ShowcasePresentationOptions {
  rawRecords: readonly ArchiveRecordInput[];
  className?: string;
  activeMode: ShowcaseMode;
  started: boolean;
  introActive: boolean;
  hoveredIndex: number | null;
  selectedIndex: number;
  coarsePointer: boolean;
  orientation: 'portrait' | 'landscape';
  detailCardOpen: boolean;
  modalOpen: boolean;
  storeRevision: number;
  storeRef: MutableRefObject<ArchiveStore>;
  stageRef: MutableRefObject<HTMLDivElement | null>;
  sceneContainerRef: MutableRefObject<HTMLDivElement | null>;
  atmosphereRef: MutableRefObject<HTMLDivElement | null>;
  cardPhotoOverridesRef: MutableRefObject<Map<number, string | null>>;
  resolveAssetUrl: (path: string) => string;
  motionActive: (key: MotionKey) => boolean;
  effectiveReduced: boolean;
}

export function useShowcasePresentation({
  rawRecords,
  className,
  activeMode,
  started,
  introActive,
  hoveredIndex,
  selectedIndex,
  coarsePointer,
  orientation,
  detailCardOpen,
  modalOpen,
  storeRevision,
  storeRef,
  stageRef,
  sceneContainerRef,
  atmosphereRef,
  cardPhotoOverridesRef,
  resolveAssetUrl,
  motionActive,
  effectiveReduced,
}: ShowcasePresentationOptions) {
  const store = storeRef.current;
  const currentRecords = useMemo(
    () => [...storeRef.current.records],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [storeRevision],
  );
  const currentCategories = useMemo(
    () => [...storeRef.current.categories],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [storeRevision],
  );
  const activeIndex =
    orientation === 'portrait' && activeMode === 'archive' && hoveredIndex !== null
      ? hoveredIndex
      : selectedIndex;
  const currentSelectedRecord: ArchiveRecord | undefined = store.records[selectedIndex];
  const displayRecord: ArchiveRecord | undefined = store.records[activeIndex];
  const displayTitle =
    !started || (activeMode === 'archive' && introActive) ? '' : (displayRecord?.title ?? '');
  const displayProvider: ModelProvider | undefined =
    !started || (activeMode === 'archive' && introActive)
      ? undefined
      : modelProvider(displayRecord?.en ?? '');
  const coverVisible = started && activeMode === 'archive' && !introActive;

  let resolvedCoverUrl: string | null = null;
  if (coverVisible) {
    const raw = cardPhotoOverridesRef.current.has(activeIndex)
      ? (cardPhotoOverridesRef.current.get(activeIndex) ?? null)
      : store.resolveRecordCover(displayRecord, activeIndex);
    if (raw) {
      resolvedCoverUrl = isDirectCoverUrl(raw) ? raw : resolveAssetUrl(raw);
    }
  }

  const promptText = store.resolveRecordPrompt(currentSelectedRecord);
  const mobileSheetState: MobileSheetState =
    activeMode !== 'detail' ||
    !coarsePointer ||
    orientation !== 'portrait' ||
    !currentSelectedRecord
      ? 'off'
      : detailCardOpen
        ? 'open'
        : 'bar';
  const hideDetailAccessForSheet = mobileSheetState !== 'off';
  const dockVisible = started && activeMode === 'archive' && coarsePointer && !introActive;
  const backVisible = started && activeMode === 'detail' && coarsePointer;
  const stageInert = !started && rawRecords.length > 0;
  const modalSiblingsInert = modalOpen;

  useEffect(() => {
    if (stageRef.current) stageRef.current.inert = stageInert;
  }, [stageInert, stageRef]);

  useEffect(() => {
    if (sceneContainerRef.current) {
      sceneContainerRef.current.inert = modalSiblingsInert;
    }
    if (atmosphereRef.current) {
      atmosphereRef.current.inert = modalSiblingsInert;
    }
  }, [atmosphereRef, modalSiblingsInert, sceneContainerRef]);

  const viewportClassName = [
    baseStyles.showcaseViewport,
    modelVotesStyles.showcaseViewport,
    panelStyles.showcaseViewport,
    responsiveStyles.showcaseViewport,
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');
  const stageClassName = [
    effectiveReduced ? 'reduce-motion' : '',
    !motionActive('surfaceTransitions') ? 'reduce-surfaces' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return {
    backVisible,
    coverVisible,
    currentCategories,
    currentRecords,
    currentSelectedRecord,
    detailAccessVisible:
      started &&
      activeMode === 'detail' &&
      Boolean(currentSelectedRecord) &&
      !hideDetailAccessForSheet,
    displayProvider,
    displayRecord,
    displayTitle,
    dockVisible,
    mobileSheetState,
    modalSiblingsInert,
    promptText,
    reducedSurfaceTransitions: !motionActive('surfaceTransitions'),
    resolvedCoverUrl,
    stageClassName: stageClassName || undefined,
    viewportClassName,
  };
}
