import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import {
  MIST_HIDE_DURATION_MS,
  MIST_RETURN_DURATION_MS,
  bindEtchMask,
  clamp01,
  clearMistEtchStyles,
} from '../../mist-etch-dissolve';
import { ARCHIVE_COVER_LOADING, useArchiveCoverImageLoader } from './archive-cover-loader';
import type { ArchiveCoverPreviewHandle, ArchiveCoverPreviewProps } from './archive-cover-model';
import { useArchiveCoverCanvasRuntime } from './archive-cover-runtime';
import { ArchiveCoverView } from './archive-cover-view';

export type { ArchiveCoverPreviewHandle, ArchiveCoverPreviewProps } from './archive-cover-model';

export const ArchiveCoverPreview = forwardRef<ArchiveCoverPreviewHandle, ArchiveCoverPreviewProps>(
  function ArchiveCoverPreview(
    { src, visible, animated, touchInteractive, modalOpen, onTouchOpen, onReturnFocusToScene },
    ref,
  ) {
    const disposedRef = useRef(false);
    const runtime = useArchiveCoverCanvasRuntime({ disposedRef });
    const loader = useArchiveCoverImageLoader({ disposedRef, runtime });

    const {
      rootRef,
      shellRef,
      inFrameRef,
      outCanvasRef,
      displayCanvasRef,
      shellMask,
      activeImgRef,
      outImgRef,
      outSrcRef,
      pwRef,
      phRef,
      animKindRef,
      animStartRef,
      animDurationRef,
      hasOutPixelsRef,
      displayedSrcRef,
      hasImageRef,
      hasCanvasPixelsRef,
      settledState,
      syncDomAttrs,
      cancelRaf,
      clearOutgoingFrame,
      drawCurrentFrame,
      scheduleRaf,
      settleInstantShow,
      settleInstantHide,
      finishAnimation,
      resize,
    } = runtime;
    const {
      imageCacheRef,
      loadTokenRef,
      desiredVisibleRef,
      desiredSrcRef,
      loadingSrcRef,
      lastDispatchAtRef,
      burstFirstQueuedAtRef,
      coalesceTimerRef,
      pendingSrcRef,
      pendingAnimatedRef,
      clearLoader,
      clearCoalesce,
      dispatchShow,
      flushPending,
    } = loader;

    useEffect(() => {
      disposedRef.current = false;
      const imageCache = imageCacheRef.current;
      const displayCanvas = displayCanvasRef.current;
      const outCanvas = outCanvasRef.current;
      const inFrame = inFrameRef.current ?? undefined;
      const shell = shellRef.current ?? undefined;
      return () => {
        disposedRef.current = true;
        loadTokenRef.current += 1;
        loadingSrcRef.current = null;
        desiredVisibleRef.current = false;
        desiredSrcRef.current = null;
        displayedSrcRef.current = null;
        hasImageRef.current = false;
        hasCanvasPixelsRef.current = false;
        hasOutPixelsRef.current = false;
        pwRef.current = 0;
        phRef.current = 0;
        clearCoalesce();
        clearLoader();
        cancelRaf();
        clearOutgoingFrame();
        clearMistEtchStyles(inFrame);
        clearMistEtchStyles(shell);
        animKindRef.current = 'none';
        activeImgRef.current = null;
        imageCache.clear();
        if (displayCanvas) {
          displayCanvas.width = 0;
          displayCanvas.height = 0;
        }
        if (outCanvas) {
          outCanvas.width = 0;
          outCanvas.height = 0;
        }
      };
    }, [
      activeImgRef,
      animKindRef,
      cancelRaf,
      clearCoalesce,
      clearLoader,
      clearOutgoingFrame,
      desiredSrcRef,
      desiredVisibleRef,
      displayCanvasRef,
      displayedSrcRef,
      hasCanvasPixelsRef,
      hasImageRef,
      hasOutPixelsRef,
      imageCacheRef,
      inFrameRef,
      loadTokenRef,
      loadingSrcRef,
      outCanvasRef,
      pwRef,
      phRef,
      shellRef,
    ]);

    useEffect(() => {
      if (disposedRef.current) return;

      if (!visible || !src) {
        clearCoalesce();
        clearLoader();
        loadTokenRef.current++;
        loadingSrcRef.current = null;
        desiredVisibleRef.current = false;
        desiredSrcRef.current = null;

        if (
          !hasImageRef.current ||
          rootRef.current?.dataset.visible === 'false' ||
          !hasCanvasPixelsRef.current
        ) {
          settleInstantHide(!animated);
          return;
        }

        if (animKindRef.current === 'hide') {
          if (!animated || document.hidden) {
            settleInstantHide(!animated);
          }
          return;
        }

        if (!animated || document.hidden || !hasCanvasPixelsRef.current) {
          settleInstantHide(!animated);
          return;
        }

        const now = performance.now();
        if (animKindRef.current === 'morph') {
          const inProgress = clamp01(
            (now - runtime.inStartRef.current - runtime.inDelayRef.current) /
              runtime.inDurationRef.current,
          );
          const displayCtx = displayCanvasRef.current?.getContext('2d');
          if (
            inProgress < 0.45 &&
            hasOutPixelsRef.current &&
            displayCtx &&
            outCanvasRef.current &&
            outCanvasRef.current.width > 0 &&
            outCanvasRef.current.height > 0 &&
            pwRef.current > 0 &&
            phRef.current > 0
          ) {
            displayCtx.clearRect(0, 0, pwRef.current, phRef.current);
            displayCtx.drawImage(outCanvasRef.current, 0, 0);
            if (outImgRef.current) activeImgRef.current = outImgRef.current;
            displayedSrcRef.current = outSrcRef.current;
            syncDomAttrs({ src: outSrcRef.current ?? '' });
          }
          clearOutgoingFrame();
          clearMistEtchStyles(inFrameRef.current ?? undefined);
        }

        cancelRaf();
        animKindRef.current = 'hide';
        animDurationRef.current = MIST_HIDE_DURATION_MS;
        animStartRef.current = now;
        bindEtchMask(shellRef.current ?? undefined, shellMask.getHandle());
        syncDomAttrs({
          instant: 'false',
          hiding: 'true',
          dissolving: 'true',
          visible: 'true',
        });
        drawCurrentFrame(now);
        scheduleRaf();
        return;
      }

      desiredVisibleRef.current = true;
      desiredSrcRef.current = src;

      if (!animated || document.hidden) {
        clearCoalesce();
        if (hasImageRef.current && displayedSrcRef.current === src && activeImgRef.current) {
          loadTokenRef.current++;
          clearLoader();
          loadingSrcRef.current = null;
          settleInstantShow(activeImgRef.current, src, true);
          return;
        }
        dispatchShow(src, false);
        return;
      }

      if (
        animKindRef.current === 'hide' &&
        hasImageRef.current &&
        displayedSrcRef.current === src &&
        activeImgRef.current &&
        hasCanvasPixelsRef.current
      ) {
        const now = performance.now();
        const hideRaw = clamp01((now - animStartRef.current) / animDurationRef.current);
        const resumeRaw = clamp01(1 - hideRaw);
        cancelRaf();
        clearCoalesce();
        clearLoader();
        loadTokenRef.current++;
        loadingSrcRef.current = null;
        clearOutgoingFrame();
        clearMistEtchStyles(inFrameRef.current ?? undefined);
        animKindRef.current = 'reveal';
        animDurationRef.current = MIST_RETURN_DURATION_MS;
        animStartRef.current = now - resumeRaw * animDurationRef.current;
        syncDomAttrs({
          instant: 'false',
          hiding: 'false',
          dissolving: 'true',
          visible: 'true',
        });
        bindEtchMask(shellRef.current ?? undefined, shellMask.getHandle());
        drawCurrentFrame(now);
        scheduleRaf();
        return;
      }

      if (
        hasImageRef.current &&
        displayedSrcRef.current === src &&
        animKindRef.current !== 'hide' &&
        rootRef.current?.dataset.visible === 'true'
      ) {
        clearCoalesce();
        loadTokenRef.current++;
        clearLoader();
        loadingSrcRef.current = null;
        syncDomAttrs({ hiding: 'false', visible: 'true' });
        return;
      }

      if (pendingSrcRef.current === src) return;

      if (loadingSrcRef.current === src && animKindRef.current !== 'hide') {
        clearCoalesce();
        return;
      }

      const now = performance.now();
      const inBurst =
        animKindRef.current === 'reveal' ||
        animKindRef.current === 'morph' ||
        now - lastDispatchAtRef.current < ARCHIVE_COVER_LOADING.burstWindowMs;

      if (!inBurst) {
        clearCoalesce();
        dispatchShow(src, true);
        return;
      }

      pendingSrcRef.current = src;
      pendingAnimatedRef.current = true;
      if (!burstFirstQueuedAtRef.current) {
        burstFirstQueuedAtRef.current = now;
      }

      if (now - burstFirstQueuedAtRef.current >= ARCHIVE_COVER_LOADING.sweepMaxWaitMs) {
        if (coalesceTimerRef.current) {
          window.clearTimeout(coalesceTimerRef.current);
          coalesceTimerRef.current = 0;
        }
        flushPending();
        return;
      }

      if (coalesceTimerRef.current) {
        window.clearTimeout(coalesceTimerRef.current);
      }
      coalesceTimerRef.current = window.setTimeout(
        flushPending,
        ARCHIVE_COVER_LOADING.sweepDebounceMs,
      );
    }, [
      src,
      visible,
      animated,
      activeImgRef,
      animDurationRef,
      animKindRef,
      animStartRef,
      burstFirstQueuedAtRef,
      cancelRaf,
      clearCoalesce,
      clearLoader,
      clearOutgoingFrame,
      coalesceTimerRef,
      desiredSrcRef,
      desiredVisibleRef,
      dispatchShow,
      displayCanvasRef,
      displayedSrcRef,
      drawCurrentFrame,
      flushPending,
      hasCanvasPixelsRef,
      hasImageRef,
      hasOutPixelsRef,
      inFrameRef,
      lastDispatchAtRef,
      loadTokenRef,
      loadingSrcRef,
      outCanvasRef,
      outImgRef,
      outSrcRef,
      pendingAnimatedRef,
      pendingSrcRef,
      phRef,
      pwRef,
      rootRef,
      runtime.inDelayRef,
      runtime.inDurationRef,
      runtime.inStartRef,
      scheduleRaf,
      settleInstantHide,
      settleInstantShow,
      shellMask,
      shellRef,
      syncDomAttrs,
    ]);

    useImperativeHandle(
      ref,
      () => ({
        finish: finishAnimation,
        resize,
      }),
      [finishAnimation, resize],
    );

    const canOpen =
      touchInteractive &&
      settledState.visible &&
      !settledState.dissolving &&
      settledState.src !== null &&
      settledState.src === src;

    useEffect(() => {
      if (!canOpen && document.activeElement === rootRef.current) {
        onReturnFocusToScene?.();
      }
    }, [canOpen, onReturnFocusToScene, rootRef]);

    return (
      <ArchiveCoverView
        src={src}
        modalOpen={modalOpen}
        touchInteractive={touchInteractive}
        canOpen={canOpen}
        onTouchOpen={onTouchOpen}
        runtime={runtime}
      />
    );
  },
);
