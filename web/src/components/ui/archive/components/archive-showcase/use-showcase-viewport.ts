import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import type { ArchiveScene } from '../../scene';
import {
  createMotionPreferences,
  motionEnabled,
  type MotionKey,
  type MotionPreferences,
} from '../../motion-preferences';
import { viewportLayout } from '../../viewport-layout';
import type { ArchiveCoverPreviewHandle } from './ArchiveCoverPreview';
import type { ModelVotesOverlayHandle } from './ModelVotesOverlay';

function readSystemReducedMotion(): boolean {
  return typeof matchMedia === 'function'
    ? matchMedia('(prefers-reduced-motion: reduce)').matches
    : false;
}

export function readPointerCoarse(): boolean {
  return typeof matchMedia === 'function' ? matchMedia('(pointer: coarse)').matches : false;
}

interface ShowcaseViewportOptions {
  reducedMotionProp?: boolean;
  viewportRef: MutableRefObject<HTMLDivElement | null>;
  stageRef: MutableRefObject<HTMLDivElement | null>;
  sceneRef: MutableRefObject<ArchiveScene | null>;
  coverPreviewRef: MutableRefObject<ArchiveCoverPreviewHandle | null>;
  modelVotesRef: MutableRefObject<ModelVotesOverlayHandle | null>;
}

export function useShowcaseViewport({
  reducedMotionProp,
  viewportRef,
  stageRef,
  sceneRef,
  coverPreviewRef,
  modelVotesRef,
}: ShowcaseViewportOptions) {
  const [systemReduced, setSystemReduced] = useState(readSystemReducedMotion);
  const effectiveReduced = reducedMotionProp !== undefined ? reducedMotionProp : systemReduced;
  const motionPrefs = useMemo<MotionPreferences>(
    () => createMotionPreferences(undefined, effectiveReduced),
    [effectiveReduced],
  );
  const motionPrefsRef = useRef(motionPrefs);
  motionPrefsRef.current = motionPrefs;

  const [coarsePointer, setCoarsePointer] = useState(readPointerCoarse);
  const [orientation, setOrientation] = useState<'portrait' | 'landscape'>('landscape');
  const previousLayoutKeyRef = useRef('');

  const motionActive = useCallback(
    (key: MotionKey) => motionEnabled(motionPrefsRef.current, key),
    [],
  );
  const motionIsReduced = useCallback(
    () => Object.values(motionPrefsRef.current).every((enabled) => !enabled),
    [],
  );

  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const query = matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (event: MediaQueryListEvent) => setSystemReduced(event.matches);
    query.addEventListener?.('change', onChange);
    return () => query.removeEventListener?.('change', onChange);
  }, []);

  const fit = useCallback(() => {
    const viewport = viewportRef.current;
    const stage = stageRef.current;
    if (!viewport || !stage) return;
    const coarse = readPointerCoarse();
    setCoarsePointer(coarse);
    const viewportWidth = viewport.clientWidth || window.innerWidth || 1920;
    const viewportHeight = viewport.clientHeight || window.innerHeight || 1080;
    const {
      width,
      height,
      scale,
      kind,
      orientation: nextOrientation,
    } = viewportLayout(viewportWidth, viewportHeight, coarse);
    setOrientation(nextOrientation);
    stage.style.width = `${width}px`;
    stage.style.height = `${height}px`;
    stage.style.transform = `translate(-50%, -50%) scale(${scale})`;
    stage.dataset.layout = kind;
    stage.dataset.orientation = nextOrientation;
    stage.dataset.touch = String(coarse);
    stage.style.setProperty('--stage-scale', String(scale));
    const visualViewport = window.visualViewport;
    const rect = viewport.getBoundingClientRect();
    const stageTop = rect.top + (viewportHeight - height * scale) / 2;
    stage.style.setProperty(
      '--modal-top',
      `${Math.max(0, (visualViewport?.offsetTop ?? 0) - stageTop) / scale}px`,
    );
    stage.style.setProperty(
      '--modal-height',
      `${Math.min(height, (visualViewport?.height ?? viewportHeight) / scale)}px`,
    );
    viewport.style.setProperty('--scale', String(scale));

    const layoutKey = JSON.stringify([
      width,
      height,
      scale,
      kind,
      nextOrientation,
      devicePixelRatio,
    ]);
    if (layoutKey !== previousLayoutKeyRef.current) {
      previousLayoutKeyRef.current = layoutKey;
      sceneRef.current?.resize();
    }
    coverPreviewRef.current?.resize();
    modelVotesRef.current?.resize();
  }, [coverPreviewRef, modelVotesRef, sceneRef, stageRef, viewportRef]);

  useEffect(() => {
    fit();
    const viewport = viewportRef.current;
    const resizeObserver =
      typeof ResizeObserver === 'function' && viewport ? new ResizeObserver(() => fit()) : null;
    if (resizeObserver && viewport) resizeObserver.observe(viewport);
    window.addEventListener('resize', fit);
    window.visualViewport?.addEventListener('resize', fit);
    window.visualViewport?.addEventListener('scroll', fit);
    const coarseQuery = typeof matchMedia === 'function' ? matchMedia('(pointer: coarse)') : null;
    coarseQuery?.addEventListener?.('change', fit);
    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener('resize', fit);
      window.visualViewport?.removeEventListener('resize', fit);
      window.visualViewport?.removeEventListener('scroll', fit);
      coarseQuery?.removeEventListener?.('change', fit);
    };
  }, [fit, viewportRef]);

  return {
    coarsePointer,
    effectiveReduced,
    fit,
    motionActive,
    motionIsReduced,
    motionPrefs,
    motionPrefsRef,
    orientation,
  };
}
