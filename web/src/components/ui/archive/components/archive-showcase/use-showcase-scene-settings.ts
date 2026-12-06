import { useEffect, type MutableRefObject } from 'react';
import type { MotionKey, MotionPreferences } from '../../motion-preferences';
import type { RenderQuality } from '../../render-quality';
import type { ArchiveScene } from '../../scene';
import type { ArchiveCoverPreviewHandle } from './ArchiveCoverPreview';
import type { ArchiveTitleOverlayHandle } from './ArchiveTitleOverlay';
import type { MobileControlsHandle } from './MobileControls';
import type { MobileDetailSheetHandle } from './MobileDetailSheet';
import type { ModelVotesOverlayHandle } from './ModelVotesOverlay';
import type { SearchModalHandle } from './SearchModal';

interface SceneSettingsOptions {
  sceneRef: MutableRefObject<ArchiveScene | null>;
  titleOverlayRef: MutableRefObject<ArchiveTitleOverlayHandle | null>;
  coverPreviewRef: MutableRefObject<ArchiveCoverPreviewHandle | null>;
  modelVotesRef: MutableRefObject<ModelVotesOverlayHandle | null>;
  searchModalRef: MutableRefObject<SearchModalHandle | null>;
  mobileControlsRef: MutableRefObject<MobileControlsHandle | null>;
  mobileSheetRef: MutableRefObject<MobileDetailSheetHandle | null>;
  motionPrefs: MotionPreferences;
  motionActive: (key: MotionKey) => boolean;
  superPerformance: boolean;
  effectiveQuality: RenderQuality;
}

export function useShowcaseSceneSettings({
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
}: SceneSettingsOptions) {
  useEffect(() => {
    if (!motionActive('rollingText')) {
      titleOverlayRef.current?.finish();
    }
    if (!motionActive('surfaceTransitions')) {
      titleOverlayRef.current?.finish();
      coverPreviewRef.current?.finish();
      modelVotesRef.current?.finish();
      searchModalRef.current?.finish();
      mobileControlsRef.current?.finish();
      mobileSheetRef.current?.finish();
    }
    sceneRef.current?.setMotion(motionPrefs);
    sceneRef.current?.setSuperPerformance(superPerformance);
    sceneRef.current?.setQuality(effectiveQuality);
  }, [
    coverPreviewRef,
    effectiveQuality,
    mobileControlsRef,
    mobileSheetRef,
    modelVotesRef,
    motionActive,
    motionPrefs,
    sceneRef,
    searchModalRef,
    superPerformance,
    titleOverlayRef,
  ]);
}
