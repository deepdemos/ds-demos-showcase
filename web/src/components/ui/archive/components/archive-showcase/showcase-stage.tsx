import type { CSSProperties, MutableRefObject } from 'react';
import type { ArchiveStore } from '../../data';
import type { ModelProvider } from '../../model-provider';
import type { ModelVoteEntry } from '../../model-votes-data';
import { ArchiveCoverPreview, type ArchiveCoverPreviewHandle } from './ArchiveCoverPreview';
import { ArchiveStartupOverlay, type StartupPhase } from './ArchiveStartupOverlay';
import { ArchiveTitleOverlay, type ArchiveTitleOverlayHandle } from './ArchiveTitleOverlay';
import { ArchiveToast, type ArchiveToastHandle } from './ArchiveToast';
import { DetailAccessRegion, type DetailAccessRegionHandle } from './DetailAccessRegion';
import { MobileControls, type MobileControlsHandle } from './MobileControls';
import {
  MobileDetailSheet,
  type MobileDetailSheetHandle,
  type MobileSheetState,
} from './MobileDetailSheet';
import { ModelVotesOverlay, type ModelVotesOverlayHandle } from './ModelVotesOverlay';
import { SearchModal, type SearchModalHandle } from './SearchModal';
import type { ShowcaseMode } from './types';

interface ShowcaseStageProps {
  viewportRef: MutableRefObject<HTMLDivElement | null>;
  stageRef: MutableRefObject<HTMLDivElement | null>;
  sceneContainerRef: MutableRefObject<HTMLDivElement | null>;
  atmosphereRef: MutableRefObject<HTMLDivElement | null>;
  titleOverlayRef: MutableRefObject<ArchiveTitleOverlayHandle | null>;
  coverPreviewRef: MutableRefObject<ArchiveCoverPreviewHandle | null>;
  modelVotesRef: MutableRefObject<ModelVotesOverlayHandle | null>;
  mobileControlsRef: MutableRefObject<MobileControlsHandle | null>;
  mobileSheetRef: MutableRefObject<MobileDetailSheetHandle | null>;
  detailAccessRef: MutableRefObject<DetailAccessRegionHandle | null>;
  searchModalRef: MutableRefObject<SearchModalHandle | null>;
  toastRef: MutableRefObject<ArchiveToastHandle | null>;
  viewportClassName: string;
  stageClassName?: string;
  style?: CSSProperties;
  activeMode: ShowcaseMode;
  introActive: boolean;
  displayTitle: string;
  displayProvider?: ModelProvider;
  displayRecord?: ArchiveStore['records'][number];
  currentSelectedRecord?: ArchiveStore['records'][number];
  promptText: string;
  resolvedCoverUrl: string | null;
  coverVisible: boolean;
  modelVotes: readonly ModelVoteEntry[];
  activeSortId: string | null;
  mobileSheetState: MobileSheetState;
  detailCardOpen: boolean;
  detailAccessVisible: boolean;
  dockVisible: boolean;
  backVisible: boolean;
  coarsePointer: boolean;
  orientation: 'portrait' | 'landscape';
  modalOpen: boolean;
  modalClosing: boolean;
  modalSiblingsInert: boolean;
  searchRecords: readonly ArchiveStore['records'][number][];
  searchCategories: readonly string[];
  searchQuery: string;
  searchFilter: string;
  startupPhase: StartupPhase;
  startupOverlayVisible: boolean;
  startupFading: boolean;
  startupError: unknown;
  hideStartupControls: boolean;
  startupRevealOnMount: boolean;
  effectiveReduced: boolean;
  startupPortalTarget?: HTMLElement | null;
  reducedSurfaceTransitions: boolean;
  animatedTitles: boolean;
  animatedCover: boolean;
  touchCoverInteractive: boolean;
  onResolveProviderUrl: (provider: ModelProvider) => string;
  onResolveAssetUrl: (path: string) => string;
  onTouchOpen: () => void;
  onReturnFocusToScene: () => void;
  onShouldAnimate: () => boolean;
  onSelectModel: (entry: ModelVoteEntry) => void;
  onOpenSearch: () => void;
  onBackToArchive: () => void;
  onToggleDetail: () => void;
  onCopyDetailPrompt: () => void;
  onDetailFocusIn: () => void;
  onToggleMobileSheet: () => void;
  onMobileSheetDomChange: (state: string) => void;
  onSearchQueryChange: (query: string) => void;
  onSearchFilterChange: (filter: string) => void;
  onSelectSearchRecord: (record: ArchiveStore['records'][number]) => void;
  onResetSearch: () => void;
  onCloseSearch: () => void;
  onCompleteStartup: () => void;
  onStartupFadeComplete: () => void;
}

export function ShowcaseStage({
  viewportRef,
  stageRef,
  sceneContainerRef,
  atmosphereRef,
  titleOverlayRef,
  coverPreviewRef,
  modelVotesRef,
  mobileControlsRef,
  mobileSheetRef,
  detailAccessRef,
  searchModalRef,
  toastRef,
  viewportClassName,
  stageClassName,
  style,
  activeMode,
  introActive,
  displayTitle,
  displayProvider,
  displayRecord,
  currentSelectedRecord,
  promptText,
  resolvedCoverUrl,
  coverVisible,
  modelVotes,
  activeSortId,
  mobileSheetState,
  detailCardOpen,
  detailAccessVisible,
  dockVisible,
  backVisible,
  coarsePointer,
  orientation,
  modalOpen,
  modalClosing,
  modalSiblingsInert,
  searchRecords,
  searchCategories,
  searchQuery,
  searchFilter,
  startupPhase,
  startupOverlayVisible,
  startupFading,
  startupError,
  hideStartupControls,
  startupRevealOnMount,
  effectiveReduced,
  startupPortalTarget,
  reducedSurfaceTransitions,
  animatedTitles,
  animatedCover,
  touchCoverInteractive,
  onResolveProviderUrl,
  onResolveAssetUrl,
  onTouchOpen,
  onReturnFocusToScene,
  onShouldAnimate,
  onSelectModel,
  onOpenSearch,
  onBackToArchive,
  onToggleDetail,
  onCopyDetailPrompt,
  onDetailFocusIn,
  onToggleMobileSheet,
  onMobileSheetDomChange,
  onSearchQueryChange,
  onSearchFilterChange,
  onSelectSearchRecord,
  onResetSearch,
  onCloseSearch,
  onCompleteStartup,
  onStartupFadeComplete,
}: ShowcaseStageProps) {
  return (
    <div id="viewport" ref={viewportRef} className={viewportClassName} style={style}>
      <div
        id="stage"
        ref={stageRef}
        className={stageClassName}
        data-mode={activeMode}
        data-intro={String(introActive)}
      >
        <div id="three-scene" ref={sceneContainerRef} className="three-scene" tabIndex={-1} />
        <div ref={atmosphereRef} className="archive-atmosphere" />
        {orientation === 'portrait' || activeMode !== 'archive' ? (
          <ArchiveTitleOverlay
            ref={titleOverlayRef}
            title={displayTitle}
            provider={displayProvider}
            animated={animatedTitles}
            archiveVisible={activeMode === 'archive'}
            surfaceAnimated={!reducedSurfaceTransitions}
            liveTitle={displayRecord?.title ?? ''}
            resolveProviderUrl={onResolveProviderUrl}
          />
        ) : (
          <div
            id="clean-title-live"
            className="clean-title-live"
            aria-live="polite"
            aria-atomic="true"
          >
            {displayRecord?.title}
          </div>
        )}
        {orientation === 'portrait' && (
          <ArchiveCoverPreview
            ref={coverPreviewRef}
            src={resolvedCoverUrl}
            visible={coverVisible}
            animated={animatedCover}
            touchInteractive={touchCoverInteractive}
            modalOpen={modalOpen}
            onTouchOpen={onTouchOpen}
            onReturnFocusToScene={onReturnFocusToScene}
          />
        )}
        <ModelVotesOverlay
          ref={modelVotesRef}
          entries={modelVotes}
          activeSortId={activeSortId}
          resolveProviderUrl={onResolveProviderUrl}
          shouldAnimate={onShouldAnimate}
          onSelectModel={onSelectModel}
        />
        <MobileControls
          ref={mobileControlsRef}
          dockVisible={dockVisible}
          backVisible={backVisible}
          animated={!reducedSurfaceTransitions}
          coarse={coarsePointer}
          modalOpen={modalOpen}
          modalSiblingsInert={modalSiblingsInert}
          onOpenSearch={onOpenSearch}
          onBackToArchive={onBackToArchive}
          onReturnFocusToScene={onReturnFocusToScene}
        />
        <DetailAccessRegion
          ref={detailAccessRef}
          visible={detailAccessVisible}
          open={detailCardOpen}
          record={currentSelectedRecord}
          promptText={promptText}
          onToggle={onToggleDetail}
          onCopyPrompt={onCopyDetailPrompt}
          onFocusIn={onDetailFocusIn}
        />
        <MobileDetailSheet
          ref={mobileSheetRef}
          sheetState={mobileSheetState}
          record={currentSelectedRecord}
          promptText={promptText}
          animated={!reducedSurfaceTransitions}
          coarse={coarsePointer}
          isPortrait={orientation === 'portrait'}
          modalOpen={modalOpen}
          modalSiblingsInert={modalSiblingsInert}
          resolveAssetUrl={onResolveAssetUrl}
          onToggleSheet={onToggleMobileSheet}
          onCopyPrompt={onCopyDetailPrompt}
          onReturnFocusToScene={onReturnFocusToScene}
          onSheetStateDomChange={onMobileSheetDomChange}
        />
        <div id="modal-root">
          <SearchModal
            ref={searchModalRef}
            open={modalOpen}
            closing={modalClosing}
            records={searchRecords}
            categories={searchCategories}
            query={searchQuery}
            filter={searchFilter}
            reduced={reducedSurfaceTransitions}
            onQueryChange={onSearchQueryChange}
            onFilterChange={onSearchFilterChange}
            onSelectRecord={onSelectSearchRecord}
            onReset={onResetSearch}
            onClose={onCloseSearch}
          />
        </div>
        <ArchiveToast ref={toastRef} shouldAnimate={onShouldAnimate} />
      </div>
      <ArchiveStartupOverlay
        phase={startupPhase}
        visible={startupOverlayVisible}
        fading={startupFading}
        hideControls={hideStartupControls}
        reducedMotion={effectiveReduced || reducedSurfaceTransitions}
        revealOnMount={startupRevealOnMount}
        error={startupError}
        onEnter={onCompleteStartup}
        onFadeComplete={onStartupFadeComplete}
        portalTarget={startupPortalTarget}
      />
    </div>
  );
}
