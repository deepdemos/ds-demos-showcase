import { forwardRef, useCallback, useMemo, useRef } from 'react';
import { assetUrl as defaultAssetUrl } from '../../asset-url';
import { modelProviderAssetPath } from '../../model-provider';
import { normalizeModelVotes, type ModelVoteEntry } from '../../model-votes-data';
import { motionPresetFor } from '../../motion-preferences';
import {
  normalizeQuality,
  superPerformanceQuality,
  type RenderQuality,
} from '../../render-quality';
import { ShowcaseStage } from './showcase-stage';
import type { ArchiveShowcaseHandle, ArchiveShowcaseProps } from './types';
import { useShowcaseDatasetSync } from './use-showcase-dataset-sync';
import { useShowcaseDebugApi } from './use-showcase-debug-api';
import { useShowcaseImperativeHandle } from './use-showcase-imperative-handle';
import { useShowcaseInput } from './use-showcase-input';
import { useShowcaseLifecycle } from './use-showcase-lifecycle';
import { useShowcaseMode } from './use-showcase-mode';
import { useShowcaseNavigation } from './use-showcase-navigation';
import { useShowcasePresentation } from './use-showcase-presentation';
import { useShowcaseRuntime } from './use-showcase-runtime';
import { useShowcaseSceneSettings } from './use-showcase-scene-settings';
import { useShowcaseState } from './use-showcase-state';
import { useShowcaseViewport } from './use-showcase-viewport';

export const ArchiveShowcase = forwardRef<ArchiveShowcaseHandle, ArchiveShowcaseProps>(
  function ArchiveShowcase(props, ref) {
    const {
      records: rawRecords,
      columns,
      categories: rawCategories,
      modelVotes: rawModelVotes,
      coverResolver,
      resolveAssetUrl = defaultAssetUrl,
      mode: controlledMode,
      defaultMode = 'archive',
      onModeChange,
      selectedId: controlledSelectedId,
      defaultSelectedIndex = 0,
      onSelectRecord,
      detailOpen: controlledDetailOpen,
      onDetailOpenChange,
      activeModelSortId: controlledSortId,
      onModelSortChange,
      skipStartupGate = true,
      skipInitialStartupReveal = false,
      reducedMotion: reducedMotionProp,
      quality: qualityProp,
      superPerformance = false,
      className,
      style,
      onReady,
      onError,
      onCopyPrompt,
      exposeWindowDebugApi = false,
      startupPortalTarget,
    } = props;

    const {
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
    } = useShowcaseState({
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
    });
    const effectiveVotesPayload =
      runtimeVotesOverride !== undefined ? runtimeVotesOverride : rawModelVotes;
    const modelVotes = useMemo<ModelVoteEntry[]>(() => {
      if (!effectiveVotesPayload) return [];
      try {
        return normalizeModelVotes(effectiveVotesPayload);
      } catch (error) {
        console.warn('[model-votes] 模型票数数据无效，保持空榜单。', error);
        return [];
      }
    }, [effectiveVotesPayload]);

    const effectiveQuality = useMemo<RenderQuality>(
      () => (superPerformance ? superPerformanceQuality : normalizeQuality(qualityProp, true)),
      [qualityProp, superPerformance],
    );
    const autoQualityRef = useRef(false);
    autoQualityRef.current = qualityProp == null && !superPerformance;
    const effectiveQualityRef = useRef(effectiveQuality);
    effectiveQualityRef.current = effectiveQuality;
    const superPerformanceRef = useRef(superPerformance);
    superPerformanceRef.current = superPerformance;

    const {
      coarsePointer,
      effectiveReduced,
      motionActive,
      motionIsReduced,
      motionPrefs,
      motionPrefsRef,
      orientation,
    } = useShowcaseViewport({
      reducedMotionProp,
      viewportRef,
      stageRef,
      sceneRef,
      coverPreviewRef,
      modelVotesRef,
    });

    const dispatchDataChange = useCallback(
      (kind: 'replace' | 'update' | 'reorder' = 'replace') => {
        window.dispatchEvent(
          new CustomEvent('rhine:data-change', {
            detail: {
              kind,
              ...storeRef.current.getArchiveDatasetSnapshot(),
            },
          }),
        );
      },
      [storeRef],
    );

    const scheduleTimeout = useShowcaseLifecycle({
      runtimeTimersRef,
      focusRafRef,
      loadRequestRef,
    });

    const { rebuildColumnMemory, setMode } = useShowcaseMode({
      activeMode,
      storeRef,
      sceneRef,
      sceneContainerRef,
      stageRef,
      titleOverlayRef,
      modelVotesRef,
      controlledModeRef,
      activeModeRef,
      startedRef,
      modalOpenRef,
      pendingDetailFocusRef,
      columnMemoryRef,
      onModeChangeRef,
      setHoveredIndex,
      setUncontrolledMode,
      motionActive,
    });

    const navigation = useShowcaseNavigation({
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
      setters: {
        setHoveredIndex,
        setModalClosing,
        setModalOpen,
        setSearchFilter,
        setSearchQuery,
        setSelectedIndex,
        setStoreRevision,
      },
      motionActive,
      dispatchDataChange,
      rebuildColumnMemory,
      scheduleTimeout,
      setMode,
    });

    const datasetSync = useShowcaseDatasetSync({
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
      setters: {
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
      },
    });
    const { prewarmDatasetProviders } = datasetSync;

    useShowcaseSceneSettings({
      sceneRef,
      titleOverlayRef,
      coverPreviewRef,
      modelVotesRef,
      searchModalRef,
      mobileControlsRef,
      mobileSheetRef,
      motionPrefs,
      motionActive,
      superPerformance,
      effectiveQuality,
    });

    const { completeStartup, finishStartupFade } = useShowcaseRuntime({
      hasRecords: rawRecords.length > 0,
      startupPortalTarget,
      stageRef,
      viewportRef,
      sceneContainerRef,
      sceneRef,
      storeRef,
      modelVotesRef,
      mobileSheetRef,
      activeModeRef,
      selectedIndexRef,
      startedRef,
      readyRef,
      modalOpenRef,
      skipStartupGateRef,
      controlledDetailOpenRef,
      pendingDetailFocusRef,
      suppressDetailCallbackRef,
      fpsRef,
      autoQualityRef,
      effectiveQualityRef,
      superPerformanceRef,
      motionPrefsRef,
      resolveAssetUrlRef,
      onReadyRef,
      onErrorRef,
      onDetailOpenChangeRef,
      onCopyPromptRef,
      setters: {
        setDetailCardOpen,
        setHoveredIndex,
        setIntroActive,
        setReady,
        setStarted,
        setStartupError,
        setStartupFading,
        setStartupOverlayVisible,
        setStartupPhase,
      },
      motionActive,
      notify: navigation.notify,
      prewarmDatasetProviders,
      returnFocusToScene: navigation.returnFocusToScene,
      scheduleTimeout,
      selectIndex: navigation.selectIndex,
      stepColumn: navigation.stepColumn,
      stepFile: navigation.stepFile,
      openFile: navigation.openFile,
    });

    useShowcaseInput({
      viewportRef,
      stageRef,
      sceneRef,
      mobileSheetRef,
      detailAccessRef,
      storeRef,
      selectedIndexRef,
      activeModeRef,
      startedRef,
      readyRef,
      modalOpenRef,
      modalClosingRef,
      controlledDetailOpenRef,
      onDetailOpenChangeRef,
      closeModal: navigation.closeModal,
      notify: navigation.notify,
      openFile: navigation.openFile,
      openModal: navigation.openModal,
      setMode,
      stepColumn: navigation.stepColumn,
      stepFile: navigation.stepFile,
    });

    const buildStats = useCallback(
      () => ({
        ...sceneRef.current?.getStats(),
        fps: Math.round(fpsRef.current),
        mode: activeModeRef.current,
        ready: readyRef.current,
        startup: startedRef.current ? 'started' : startupPhaseRef.current,
        motion: {
          reduced: motionIsReduced(),
          preset: motionPresetFor(motionPrefsRef.current),
        },
        selected: storeRef.current.records[selectedIndexRef.current]?.id ?? '',
        modelVotes: modelVotesRef.current?.stats() ?? {
          phase: 'hidden',
          expanded: false,
          count: 0,
          activeSort: null,
        },
      }),
      [
        activeModeRef,
        fpsRef,
        modelVotesRef,
        motionIsReduced,
        motionPrefsRef,
        readyRef,
        sceneRef,
        selectedIndexRef,
        startedRef,
        startupPhaseRef,
        storeRef,
      ],
    );

    useShowcaseImperativeHandle({
      ref,
      sceneRef,
      modelVotes,
      navigation,
      setMode,
      buildStats,
    });

    useShowcaseDebugApi({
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
      setters: {
        setCardPhotoOverrideSeq,
        setHoveredIndex,
        setRuntimeVotesOverride,
        setSearchFilter,
        setSelectedIndex,
        setStoreRevision,
      },
      applyModelSort: navigation.applyModelSort,
      buildStats,
      dispatchDataChange,
      openFile: navigation.openFile,
      rebuildColumnMemory,
      selectIndex: navigation.selectIndex,
      setMode,
    });

    const presentation = useShowcasePresentation({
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
    });
    void cardPhotoOverrideSeq;
    const store = storeRef.current;

    return (
      <ShowcaseStage
        viewportRef={viewportRef}
        stageRef={stageRef}
        sceneContainerRef={sceneContainerRef}
        atmosphereRef={atmosphereRef}
        titleOverlayRef={titleOverlayRef}
        coverPreviewRef={coverPreviewRef}
        modelVotesRef={modelVotesRef}
        mobileControlsRef={mobileControlsRef}
        mobileSheetRef={mobileSheetRef}
        detailAccessRef={detailAccessRef}
        searchModalRef={searchModalRef}
        toastRef={toastRef}
        viewportClassName={presentation.viewportClassName}
        stageClassName={presentation.stageClassName}
        style={style}
        activeMode={activeMode}
        introActive={introActive}
        displayTitle={presentation.displayTitle}
        displayProvider={presentation.displayProvider}
        displayRecord={presentation.displayRecord}
        currentSelectedRecord={presentation.currentSelectedRecord}
        promptText={presentation.promptText}
        resolvedCoverUrl={presentation.resolvedCoverUrl}
        coverVisible={presentation.coverVisible}
        modelVotes={modelVotes}
        activeSortId={
          controlledSortId !== undefined ? controlledSortId : store.getActiveModelSortId()
        }
        mobileSheetState={presentation.mobileSheetState}
        detailCardOpen={detailCardOpen}
        detailAccessVisible={presentation.detailAccessVisible}
        dockVisible={presentation.dockVisible}
        backVisible={presentation.backVisible}
        coarsePointer={coarsePointer}
        orientation={orientation}
        modalOpen={modalOpen}
        modalClosing={modalClosing}
        modalSiblingsInert={presentation.modalSiblingsInert}
        searchRecords={presentation.currentRecords}
        searchCategories={presentation.currentCategories}
        searchQuery={searchQuery}
        searchFilter={searchFilter}
        startupPhase={startupPhase}
        startupOverlayVisible={startupOverlayVisible}
        startupFading={startupFading}
        startupError={startupError}
        hideStartupControls={skipStartupGate || activeMode !== 'archive'}
        startupRevealOnMount={!skipInitialStartupReveal}
        effectiveReduced={effectiveReduced}
        startupPortalTarget={startupPortalTarget}
        reducedSurfaceTransitions={presentation.reducedSurfaceTransitions}
        animatedTitles={motionActive('rollingText') && activeMode === 'archive'}
        animatedCover={motionActive('surfaceTransitions') && activeMode === 'archive'}
        touchCoverInteractive={started && activeMode === 'archive' && coarsePointer && !introActive}
        onResolveProviderUrl={(provider) => resolveAssetUrl(modelProviderAssetPath(provider))}
        onResolveAssetUrl={resolveAssetUrl}
        onTouchOpen={() => {
          if (hoveredIndex !== null && hoveredIndex !== selectedIndex) {
            navigation.selectIndex(hoveredIndex, {
              axis: 'lane',
              direction: 0,
            });
          }
          navigation.openFile();
        }}
        onReturnFocusToScene={navigation.returnFocusToScene}
        onShouldAnimate={() => motionActive('surfaceTransitions')}
        onSelectModel={(entry) => {
          if (activeMode !== 'archive' || modalOpen) return;
          if (controlledSortId !== undefined) {
            const next = entry.id === controlledSortId ? null : entry.id;
            onModelSortChangeRef.current?.(next);
            return;
          }
          const result = navigation.applyModelSort({
            id: entry.id,
            name: entry.name,
            provider: entry.provider,
          });
          if (result.matchCount > 0 || result.changed) {
            modelVotesRef.current?.setOpen(false);
          }
        }}
        onOpenSearch={navigation.openModal}
        onBackToArchive={() => setMode('archive')}
        onToggleDetail={() => {
          if (controlledDetailOpen !== undefined) {
            onDetailOpenChangeRef.current?.(!detailCardOpen);
            return;
          }
          if (sceneRef.current) {
            sceneRef.current.setDetailCardOpen(!sceneRef.current.isDetailCardOpen);
          }
        }}
        onCopyDetailPrompt={() => void sceneRef.current?.copyDetailPrompt()}
        onDetailFocusIn={() => {
          pendingDetailFocusRef.current = false;
        }}
        onToggleMobileSheet={() => {
          if (controlledDetailOpen !== undefined) {
            onDetailOpenChangeRef.current?.(!detailCardOpen);
            return;
          }
          if (sceneRef.current) {
            sceneRef.current.setDetailCardOpen(!sceneRef.current.isDetailCardOpen);
          }
        }}
        onMobileSheetDomChange={(sheetState) => {
          if (stageRef.current) {
            stageRef.current.dataset.detailSheet = sheetState;
          }
          sceneRef.current?.resize();
        }}
        onSearchQueryChange={setSearchQuery}
        onSearchFilterChange={setSearchFilter}
        onSelectSearchRecord={(record) => {
          navigation.closeModal(() => {
            const index = storeRef.current.records.indexOf(record);
            if (index < 0) return;
            navigation.selectIndex(index);
            navigation.openFile();
          });
        }}
        onResetSearch={() => {
          setSearchQuery('');
          setSearchFilter(storeRef.current.categories[0] ?? '全部作品');
        }}
        onCloseSearch={() => navigation.closeModal()}
        onCompleteStartup={completeStartup}
        onStartupFadeComplete={finishStartupFade}
      />
    );
  },
);
