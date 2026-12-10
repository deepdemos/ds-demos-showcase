import { useCallback, useEffect, useRef, type MutableRefObject } from 'react';
import { isHttpUrl } from '../../url';
import type { ArchiveCoverCanvasRuntime } from './archive-cover-runtime';

const SWEEP_DEBOUNCE_MS = 85;
const SWEEP_MAX_WAIT_MS = 220;
const BURST_WINDOW_MS = 140;
const MAX_IMAGE_CACHE = 16;

export const ARCHIVE_COVER_LOADING = {
  sweepDebounceMs: SWEEP_DEBOUNCE_MS,
  sweepMaxWaitMs: SWEEP_MAX_WAIT_MS,
  burstWindowMs: BURST_WINDOW_MS,
} as const;

interface UseArchiveCoverImageLoaderOptions {
  disposedRef: MutableRefObject<boolean>;
  runtime: ArchiveCoverCanvasRuntime;
}

export function useArchiveCoverImageLoader({
  disposedRef,
  runtime,
}: UseArchiveCoverImageLoaderOptions) {
  const {
    activeImgRef,
    displayedSrcRef,
    hasImageRef,
    presentLoaded,
    settleInstantHide,
    syncDomAttrs,
  } = runtime;
  const imageCacheRef = useRef(new Map<string, HTMLImageElement>());
  const activeLoaderRef = useRef<HTMLImageElement | null>(null);
  const loadTokenRef = useRef(0);
  const desiredVisibleRef = useRef(false);
  const desiredSrcRef = useRef<string | null>(null);
  const loadingSrcRef = useRef<string | null>(null);
  const lastDispatchAtRef = useRef(-Infinity);
  const burstFirstQueuedAtRef = useRef(0);
  const coalesceTimerRef = useRef(0);
  const pendingSrcRef = useRef<string | null>(null);
  const pendingAnimatedRef = useRef(false);

  const clearLoader = useCallback(() => {
    if (!activeLoaderRef.current) return;
    activeLoaderRef.current.onload = null;
    activeLoaderRef.current.onerror = null;
    activeLoaderRef.current = null;
  }, []);

  const clearCoalesce = useCallback(() => {
    if (coalesceTimerRef.current) {
      window.clearTimeout(coalesceTimerRef.current);
      coalesceTimerRef.current = 0;
    }
    pendingSrcRef.current = null;
    pendingAnimatedRef.current = false;
    burstFirstQueuedAtRef.current = 0;
  }, []);

  const rememberCachedImage = useCallback((nextSrc: string, img: HTMLImageElement) => {
    if (/^blob:/i.test(nextSrc)) return;
    const cache = imageCacheRef.current;
    if (cache.has(nextSrc)) {
      cache.delete(nextSrc);
    } else if (cache.size >= MAX_IMAGE_CACHE) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(nextSrc, img);
  }, []);

  const dispatchShow = useCallback(
    (nextSrc: string, useAnim: boolean) => {
      lastDispatchAtRef.current = performance.now();
      loadingSrcRef.current = null;

      const cached = imageCacheRef.current.get(nextSrc);
      if (cached && cached.complete && cached.naturalWidth > 0) {
        rememberCachedImage(nextSrc, cached);
        loadTokenRef.current++;
        clearLoader();
        presentLoaded(cached, nextSrc, useAnim);
        return;
      }

      const token = ++loadTokenRef.current;
      loadingSrcRef.current = nextSrc;
      clearLoader();

      const img = new Image();
      activeLoaderRef.current = img;
      img.decoding = 'async';
      img.referrerPolicy = isHttpUrl(nextSrc) ? 'no-referrer' : '';

      let settled = false;
      const onReady = () => {
        if (settled) return;
        settled = true;
        if (activeLoaderRef.current === img) clearLoader();
        void img
          .decode()
          .catch(() => {})
          .then(() => {
            if (loadingSrcRef.current === nextSrc) loadingSrcRef.current = null;
            if (
              disposedRef.current ||
              token !== loadTokenRef.current ||
              !desiredVisibleRef.current ||
              desiredSrcRef.current !== nextSrc
            ) {
              return;
            }
            rememberCachedImage(nextSrc, img);
            presentLoaded(img, nextSrc, useAnim);
          });
      };

      img.onload = onReady;
      img.onerror = () => {
        if (settled) return;
        settled = true;
        if (activeLoaderRef.current === img) clearLoader();
        img.removeAttribute('src');
        if (loadingSrcRef.current === nextSrc) loadingSrcRef.current = null;
        if (
          disposedRef.current ||
          token !== loadTokenRef.current ||
          !desiredVisibleRef.current ||
          desiredSrcRef.current !== nextSrc
        ) {
          return;
        }
        activeImgRef.current = null;
        displayedSrcRef.current = null;
        hasImageRef.current = false;
        syncDomAttrs({ src: '' });
        settleInstantHide(!useAnim);
      };

      img.src = nextSrc;
      if (img.complete && img.naturalWidth > 0) {
        queueMicrotask(onReady);
      }
    },
    [
      activeImgRef,
      clearLoader,
      disposedRef,
      displayedSrcRef,
      hasImageRef,
      presentLoaded,
      rememberCachedImage,
      settleInstantHide,
      syncDomAttrs,
    ],
  );

  const flushPending = useCallback(() => {
    coalesceTimerRef.current = 0;
    if (
      disposedRef.current ||
      !desiredVisibleRef.current ||
      !pendingSrcRef.current ||
      pendingSrcRef.current !== desiredSrcRef.current
    ) {
      clearCoalesce();
      return;
    }
    const nextSrc = pendingSrcRef.current;
    const useAnim = pendingAnimatedRef.current;
    pendingSrcRef.current = null;
    pendingAnimatedRef.current = false;
    burstFirstQueuedAtRef.current = 0;
    dispatchShow(nextSrc, useAnim);
  }, [clearCoalesce, disposedRef, dispatchShow]);

  useEffect(() => {
    const imageCache = imageCacheRef.current;
    return () => {
      loadTokenRef.current += 1;
      loadingSrcRef.current = null;
      desiredVisibleRef.current = false;
      desiredSrcRef.current = null;
      clearCoalesce();
      clearLoader();
      imageCache.clear();
    };
  }, [clearCoalesce, clearLoader]);

  return {
    imageCacheRef,
    activeLoaderRef,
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
  };
}
