import {
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type MutableRefObject,
} from 'react';
import {
  MIST_RETURN_DURATION_MS,
  MIST_SWITCH_DURATION_MS,
  applyMistEtchDissolve,
  bindEtchMask,
  clamp01,
  clearMistEtchStyles,
  easeMistReveal,
  easeOutQuad,
} from '../../mist-etch-dissolve';
import { useEtchMaskHandle } from './shared';

type AnimKind = 'none' | 'reveal' | 'morph' | 'hide';

const MAX_CANVAS_DIM = 1024;

interface MeasuredCanvasBox {
  cssW: number;
  cssH: number;
  pw: number;
  ph: number;
  borderRadiusPx: number;
}

interface UseArchiveCoverCanvasRuntimeOptions {
  disposedRef: MutableRefObject<boolean>;
}

function measureCanvasBox(el: HTMLElement): MeasuredCanvasBox | null {
  const rect = el.getBoundingClientRect();
  const cssW = rect.width > 0 ? rect.width : el.offsetWidth;
  const cssH = rect.height > 0 ? rect.height : el.offsetHeight;
  if (cssW <= 0 || cssH <= 0) return null;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  let pw = Math.max(1, Math.round(cssW * dpr));
  let ph = Math.max(1, Math.round(cssH * dpr));
  const peak = Math.max(pw, ph);
  if (peak > MAX_CANVAS_DIM) {
    const scale = MAX_CANVAS_DIM / peak;
    pw = Math.max(1, Math.round(pw * scale));
    ph = Math.max(1, Math.round(ph * scale));
  }
  const parsedRadius = parseFloat(getComputedStyle(el).borderTopLeftRadius);
  const radiusCss = Number.isFinite(parsedRadius) ? parsedRadius : 4;
  const localCssW = el.offsetWidth > 0 ? el.offsetWidth : cssW;
  return {
    cssW,
    cssH,
    pw,
    ph,
    borderRadiusPx: Math.max(0, (radiusCss / localCssW) * pw),
  };
}

export function useArchiveCoverCanvasRuntime({ disposedRef }: UseArchiveCoverCanvasRuntimeOptions) {
  const uid = useId().replace(/:/g, '');
  const rootRef = useRef<HTMLDivElement | null>(null);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const outFrameRef = useRef<HTMLDivElement | null>(null);
  const inFrameRef = useRef<HTMLDivElement | null>(null);
  const outCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const displayCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const shellMask = useEtchMaskHandle(`clean-cover-mist-${uid}`, 14, 9, 317);
  const outMask = useEtchMaskHandle(`clean-cover-out-mist-${uid}`, 14, 9, 389);
  const inMask = useEtchMaskHandle(`clean-cover-in-mist-${uid}`, 14, 9, 461);

  const activeImgRef = useRef<HTMLImageElement | null>(null);
  const outImgRef = useRef<HTMLImageElement | null>(null);
  const outSrcRef = useRef<string | null>(null);
  const pwRef = useRef(0);
  const phRef = useRef(0);
  const cssWRef = useRef(0);
  const radiusPxRef = useRef(4);

  const animKindRef = useRef<AnimKind>('none');
  const animStartRef = useRef(0);
  const animDurationRef = useRef(MIST_SWITCH_DURATION_MS);
  const outActiveRef = useRef(false);
  const outStartRef = useRef(0);
  const outDurationRef = useRef(Math.round(MIST_SWITCH_DURATION_MS * 0.62));
  const inStartRef = useRef(0);
  const inDelayRef = useRef(Math.round(MIST_SWITCH_DURATION_MS * 0.14));
  const inDurationRef = useRef(
    MIST_SWITCH_DURATION_MS - Math.round(MIST_SWITCH_DURATION_MS * 0.14),
  );
  const hasOutPixelsRef = useRef(false);
  const rafRef = useRef(0);

  const displayedSrcRef = useRef<string | null>(null);
  const hasImageRef = useRef(false);
  const hasCanvasPixelsRef = useRef(false);

  const [settledState, setSettledState] = useState<{
    visible: boolean;
    dissolving: boolean;
    src: string | null;
  }>({ visible: false, dissolving: false, src: null });

  const syncDomAttrs = useCallback(
    (attrs: {
      visible?: string;
      hiding?: string;
      instant?: string;
      dissolving?: string;
      src?: string;
    }) => {
      const root = rootRef.current;
      if (!root) return;
      if (attrs.visible !== undefined) root.dataset.visible = attrs.visible;
      if (attrs.hiding !== undefined) root.dataset.hiding = attrs.hiding;
      if (attrs.instant !== undefined) root.dataset.instant = attrs.instant;
      if (attrs.dissolving !== undefined) root.dataset.dissolving = attrs.dissolving;
      if (attrs.src !== undefined) root.dataset.src = attrs.src;
      setSettledState((prev) => {
        const nextVisible = root.dataset.visible === 'true';
        const nextDissolving = root.dataset.dissolving === 'true';
        const nextSrc = root.dataset.src || null;
        if (
          prev.visible === nextVisible &&
          prev.dissolving === nextDissolving &&
          prev.src === nextSrc
        ) {
          return prev;
        }
        return {
          visible: nextVisible,
          dissolving: nextDissolving,
          src: nextSrc,
        };
      });
    },
    [],
  );

  const cancelRaf = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
  }, []);

  const clearOutgoingFrame = useCallback(() => {
    outActiveRef.current = false;
    outImgRef.current = null;
    outSrcRef.current = null;
    hasOutPixelsRef.current = false;
    const outCtx = outCanvasRef.current?.getContext('2d');
    outCtx?.clearRect(0, 0, pwRef.current, phRef.current);
    clearMistEtchStyles(outFrameRef.current ?? undefined);
    if (outFrameRef.current) outFrameRef.current.hidden = true;
  }, []);

  const syncCanvasSize = useCallback((preserveOut = false): boolean => {
    const root = rootRef.current;
    const displayCanvas = displayCanvasRef.current;
    const outCanvas = outCanvasRef.current;
    if (!root || !displayCanvas || !outCanvas) return false;

    const measured = measureCanvasBox(root);
    if (!measured) return false;
    const { cssW, pw, ph, borderRadiusPx } = measured;
    cssWRef.current = cssW;
    radiusPxRef.current = borderRadiusPx;

    if (
      pw === pwRef.current &&
      ph === phRef.current &&
      displayCanvas.width === pw &&
      displayCanvas.height === ph &&
      outCanvas.width === pw &&
      outCanvas.height === ph
    ) {
      return true;
    }

    let savedOut: HTMLCanvasElement | null = null;
    if (preserveOut && hasOutPixelsRef.current && outCanvas.width > 0 && outCanvas.height > 0) {
      savedOut = document.createElement('canvas');
      savedOut.width = outCanvas.width;
      savedOut.height = outCanvas.height;
      savedOut.getContext('2d')?.drawImage(outCanvas, 0, 0);
    }

    pwRef.current = pw;
    phRef.current = ph;
    displayCanvas.width = pw;
    displayCanvas.height = ph;
    outCanvas.width = pw;
    outCanvas.height = ph;

    const outCtx = outCanvas.getContext('2d');
    if (savedOut && outCtx) {
      outCtx.clearRect(0, 0, pw, ph);
      outCtx.drawImage(savedOut, 0, 0, pw, ph);
    }
    return true;
  }, []);

  const renderImageToCanvas = useCallback(
    (ctx: CanvasRenderingContext2D | null | undefined, img: HTMLImageElement) => {
      const pw = pwRef.current;
      const ph = phRef.current;
      if (!ctx || pw <= 0 || ph <= 0) return;
      ctx.clearRect(0, 0, pw, ph);

      const iw = img.naturalWidth || pw;
      const ih = img.naturalHeight || ph;
      const coverScale = Math.max(pw / iw, ph / ih);
      const dw = iw * coverScale;
      const dh = ih * coverScale;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, (pw - dw) / 2, (ph - dh) / 2, dw, dh);

      const strokeW = Math.max(1, pw / Math.max(1, cssWRef.current || pw));
      const inset = strokeW * 0.5;
      ctx.save();
      ctx.strokeStyle = 'rgba(124, 110, 92, 0.24)';
      ctx.lineWidth = strokeW;
      const radius = Math.max(0, radiusPxRef.current - inset);
      if (typeof ctx.roundRect === 'function' && radius > 0) {
        ctx.beginPath();
        ctx.roundRect(inset, inset, pw - strokeW, ph - strokeW, radius);
        ctx.stroke();
      } else {
        ctx.strokeRect(inset, inset, pw - strokeW, ph - strokeW);
      }
      ctx.restore();
    },
    [],
  );

  const drawCurrentFrame = useCallback(
    (now: number) => {
      const displayCtx = displayCanvasRef.current?.getContext('2d');
      if (!displayCtx || pwRef.current <= 0 || phRef.current <= 0) return;

      if (animKindRef.current === 'reveal') {
        const raw = clamp01((now - animStartRef.current) / animDurationRef.current);
        const eased = easeMistReveal(raw);
        const localT = clamp01((eased - 0.08) / 0.86);
        applyMistEtchDissolve(
          shellRef.current ?? undefined,
          shellMask.getHandle(),
          localT,
          false,
          'cover',
        );
        return;
      }

      if (animKindRef.current === 'morph') {
        if (outActiveRef.current) {
          const rawOut = clamp01((now - outStartRef.current) / outDurationRef.current);
          applyMistEtchDissolve(
            outFrameRef.current ?? undefined,
            outMask.getHandle(),
            easeOutQuad(rawOut),
            true,
            'cover',
            'switch',
          );
          if (rawOut >= 1) {
            clearOutgoingFrame();
          }
        }
        const elapsedIn = now - inStartRef.current - inDelayRef.current;
        const rawIn = elapsedIn <= 0 ? 0 : clamp01(elapsedIn / inDurationRef.current);
        applyMistEtchDissolve(
          inFrameRef.current ?? undefined,
          inMask.getHandle(),
          easeMistReveal(rawIn),
          false,
          'cover',
          'switch',
        );
        return;
      }

      if (animKindRef.current === 'hide') {
        const raw = clamp01((now - animStartRef.current) / animDurationRef.current);
        const eased = easeOutQuad(raw);
        const localT = clamp01((eased - 0.08) / 0.84);
        applyMistEtchDissolve(
          shellRef.current ?? undefined,
          shellMask.getHandle(),
          localT,
          true,
          'cover',
        );
      }
    },
    [clearOutgoingFrame, inMask, outMask, shellMask],
  );

  const stepRef = useRef<(now: number) => void>(() => {});
  const scheduleRaf = useCallback(() => {
    if (!rafRef.current) {
      rafRef.current = requestAnimationFrame((now) => stepRef.current(now));
    }
  }, []);

  stepRef.current = (now: number) => {
    rafRef.current = 0;
    if (disposedRef.current || animKindRef.current === 'none') return;

    if (animKindRef.current === 'morph') {
      drawCurrentFrame(now);
      const rawIn = clamp01(
        (now - inStartRef.current - inDelayRef.current) / inDurationRef.current,
      );
      if (outActiveRef.current || rawIn < 1) {
        scheduleRaf();
        return;
      }
      animKindRef.current = 'none';
      clearOutgoingFrame();
      clearMistEtchStyles(inFrameRef.current ?? undefined);
      syncDomAttrs({ dissolving: 'false' });
      return;
    }

    const raw = clamp01((now - animStartRef.current) / animDurationRef.current);
    if (raw < 1) {
      drawCurrentFrame(now);
      scheduleRaf();
      return;
    }

    const finishedKind = animKindRef.current;
    animKindRef.current = 'none';
    clearMistEtchStyles(shellRef.current ?? undefined);
    clearOutgoingFrame();
    clearMistEtchStyles(inFrameRef.current ?? undefined);

    if (finishedKind === 'hide') {
      displayCanvasRef.current?.getContext('2d')?.clearRect(0, 0, pwRef.current, phRef.current);
      hasCanvasPixelsRef.current = false;
      syncDomAttrs({ dissolving: 'false', hiding: 'false', visible: 'false' });
    } else {
      syncDomAttrs({ dissolving: 'false' });
    }
  };

  const settleInstantShow = useCallback(
    (img: HTMLImageElement, nextSrc: string, instant: boolean) => {
      cancelRaf();
      animKindRef.current = 'none';
      clearOutgoingFrame();
      clearMistEtchStyles(inFrameRef.current ?? undefined);
      clearMistEtchStyles(shellRef.current ?? undefined);
      activeImgRef.current = img;
      displayedSrcRef.current = nextSrc;
      hasImageRef.current = true;
      const displayCtx = displayCanvasRef.current?.getContext('2d');
      if (syncCanvasSize() && displayCtx) {
        renderImageToCanvas(displayCtx, img);
        hasCanvasPixelsRef.current = true;
      }
      syncDomAttrs({
        instant: instant ? 'true' : 'false',
        hiding: 'false',
        dissolving: 'false',
        src: nextSrc,
        visible: 'true',
      });
    },
    [cancelRaf, clearOutgoingFrame, renderImageToCanvas, syncCanvasSize, syncDomAttrs],
  );

  const settleInstantHide = useCallback(
    (preserveInstant: boolean) => {
      cancelRaf();
      animKindRef.current = 'none';
      clearOutgoingFrame();
      clearMistEtchStyles(inFrameRef.current ?? undefined);
      clearMistEtchStyles(shellRef.current ?? undefined);
      displayCanvasRef.current?.getContext('2d')?.clearRect(0, 0, pwRef.current, phRef.current);
      hasCanvasPixelsRef.current = false;
      syncDomAttrs({
        ...(preserveInstant ? { instant: 'true' } : {}),
        hiding: 'false',
        dissolving: 'false',
        visible: 'false',
      });
    },
    [cancelRaf, clearOutgoingFrame, syncDomAttrs],
  );

  const presentLoaded = useCallback(
    (img: HTMLImageElement, nextSrc: string, useAnim: boolean) => {
      if (disposedRef.current) return;

      const useDissolve = useAnim && !document.hidden;
      if (!useDissolve) {
        settleInstantShow(img, nextSrc, !useAnim);
        return;
      }

      const now = performance.now();
      const displayCtx = displayCanvasRef.current?.getContext('2d');

      if (animKindRef.current === 'reveal') {
        const revealRaw = clamp01((now - animStartRef.current) / animDurationRef.current);
        if (revealRaw < 0.35) {
          if (!syncCanvasSize()) {
            settleInstantShow(img, nextSrc, false);
            return;
          }
          activeImgRef.current = img;
          displayedSrcRef.current = nextSrc;
          hasImageRef.current = true;
          renderImageToCanvas(displayCtx, img);
          hasCanvasPixelsRef.current = true;
          syncDomAttrs({ src: nextSrc });
          return;
        }
        clearMistEtchStyles(shellRef.current ?? undefined);
      }

      const wasVisible =
        hasImageRef.current &&
        rootRef.current?.dataset.visible === 'true' &&
        hasCanvasPixelsRef.current &&
        animKindRef.current !== 'hide';

      if (wasVisible) {
        clearMistEtchStyles(shellRef.current ?? undefined);
        const inProgress =
          animKindRef.current === 'morph'
            ? clamp01((now - inStartRef.current - inDelayRef.current) / inDurationRef.current)
            : 1;
        const keepExistingOut =
          animKindRef.current === 'morph' &&
          outActiveRef.current &&
          hasOutPixelsRef.current &&
          inProgress < 0.42;

        if (!syncCanvasSize(keepExistingOut)) {
          settleInstantShow(img, nextSrc, false);
          return;
        }

        const outCtx = outCanvasRef.current?.getContext('2d');
        if (
          !keepExistingOut &&
          outCtx &&
          displayCanvasRef.current &&
          displayCanvasRef.current.width > 0 &&
          displayCanvasRef.current.height > 0 &&
          pwRef.current > 0 &&
          phRef.current > 0
        ) {
          outCtx.clearRect(0, 0, pwRef.current, phRef.current);
          outCtx.drawImage(displayCanvasRef.current, 0, 0);
          outImgRef.current = activeImgRef.current;
          outSrcRef.current = displayedSrcRef.current;
          hasOutPixelsRef.current = true;
          if (outFrameRef.current) outFrameRef.current.hidden = false;
          outDurationRef.current = Math.round(MIST_SWITCH_DURATION_MS * 0.62);
          outStartRef.current = now;
          outActiveRef.current = true;
          bindEtchMask(outFrameRef.current ?? undefined, outMask.getHandle());
        }

        activeImgRef.current = img;
        displayedSrcRef.current = nextSrc;
        hasImageRef.current = true;
        renderImageToCanvas(displayCtx, img);
        hasCanvasPixelsRef.current = true;

        inDelayRef.current = keepExistingOut ? 0 : Math.round(MIST_SWITCH_DURATION_MS * 0.14);
        inDurationRef.current = MIST_SWITCH_DURATION_MS - inDelayRef.current;
        inStartRef.current = now;
        bindEtchMask(inFrameRef.current ?? undefined, inMask.getHandle());

        animKindRef.current = 'morph';
        animStartRef.current = now;
        animDurationRef.current = Math.max(
          outActiveRef.current ? outStartRef.current + outDurationRef.current - now : 0,
          inDelayRef.current + inDurationRef.current,
        );
      } else {
        clearOutgoingFrame();
        clearMistEtchStyles(inFrameRef.current ?? undefined);
        clearMistEtchStyles(shellRef.current ?? undefined);
        if (!syncCanvasSize()) {
          settleInstantShow(img, nextSrc, false);
          return;
        }
        animKindRef.current = 'reveal';
        animDurationRef.current = MIST_RETURN_DURATION_MS;
        animStartRef.current = now;
        activeImgRef.current = img;
        displayedSrcRef.current = nextSrc;
        hasImageRef.current = true;
        renderImageToCanvas(displayCtx, img);
        hasCanvasPixelsRef.current = true;
        bindEtchMask(shellRef.current ?? undefined, shellMask.getHandle());
      }

      syncDomAttrs({
        instant: 'false',
        hiding: 'false',
        dissolving: 'true',
        src: nextSrc,
        visible: 'true',
      });

      drawCurrentFrame(now);
      scheduleRaf();
    },
    [
      clearOutgoingFrame,
      disposedRef,
      drawCurrentFrame,
      inMask,
      outMask,
      renderImageToCanvas,
      scheduleRaf,
      settleInstantShow,
      shellMask,
      syncCanvasSize,
      syncDomAttrs,
    ],
  );

  const finishAnimation = useCallback(() => {
    if (disposedRef.current) return;
    clearOutgoingFrame();
    clearMistEtchStyles(inFrameRef.current ?? undefined);
    clearMistEtchStyles(shellRef.current ?? undefined);
    if (animKindRef.current === 'none') return;

    const kind = animKindRef.current;
    cancelRaf();
    animKindRef.current = 'none';

    if (kind === 'hide') {
      displayCanvasRef.current?.getContext('2d')?.clearRect(0, 0, pwRef.current, phRef.current);
      hasCanvasPixelsRef.current = false;
      syncDomAttrs({
        dissolving: 'false',
        instant: 'false',
        hiding: 'false',
        visible: 'false',
      });
      return;
    }

    const displayCtx = displayCanvasRef.current?.getContext('2d');
    if (activeImgRef.current && displayCtx && pwRef.current > 0 && phRef.current > 0) {
      renderImageToCanvas(displayCtx, activeImgRef.current);
      hasCanvasPixelsRef.current = true;
    }
    syncDomAttrs({ dissolving: 'false', instant: 'false', hiding: 'false' });
  }, [cancelRaf, clearOutgoingFrame, disposedRef, renderImageToCanvas, syncDomAttrs]);

  const resize = useCallback(() => {
    if (disposedRef.current) return;
    const prevPw = pwRef.current;
    const prevPh = phRef.current;
    const isAnimating = animKindRef.current !== 'none';
    const preserveOut = animKindRef.current === 'morph' && outActiveRef.current;
    if (!syncCanvasSize(preserveOut)) return;
    if (pwRef.current === prevPw && phRef.current === prevPh) return;

    const displayCtx = displayCanvasRef.current?.getContext('2d');
    const outCtx = outCanvasRef.current?.getContext('2d');

    if (isAnimating) {
      if (activeImgRef.current && displayCtx) {
        renderImageToCanvas(displayCtx, activeImgRef.current);
        hasCanvasPixelsRef.current = true;
      }
      if (outActiveRef.current && outImgRef.current && outCtx) {
        renderImageToCanvas(outCtx, outImgRef.current);
        hasOutPixelsRef.current = true;
      }
      drawCurrentFrame(performance.now());
      return;
    }

    if (
      hasImageRef.current &&
      activeImgRef.current &&
      rootRef.current?.dataset.visible === 'true' &&
      displayCtx
    ) {
      renderImageToCanvas(displayCtx, activeImgRef.current);
      hasCanvasPixelsRef.current = true;
    }
  }, [disposedRef, drawCurrentFrame, renderImageToCanvas, syncCanvasSize]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    if (root.dataset.visible === undefined) root.dataset.visible = 'false';
    if (root.dataset.hiding === undefined) root.dataset.hiding = 'false';
    if (root.dataset.instant === undefined) root.dataset.instant = 'false';
    if (root.dataset.dissolving === undefined) root.dataset.dissolving = 'false';
    if (root.dataset.src === undefined) root.dataset.src = '';
  }, []);

  return {
    rootRef,
    shellRef,
    outFrameRef,
    inFrameRef,
    outCanvasRef,
    displayCanvasRef,
    shellMask,
    outMask,
    inMask,
    activeImgRef,
    outImgRef,
    outSrcRef,
    pwRef,
    phRef,
    animKindRef,
    animStartRef,
    animDurationRef,
    outActiveRef,
    outStartRef,
    outDurationRef,
    inStartRef,
    inDelayRef,
    inDurationRef,
    hasOutPixelsRef,
    displayedSrcRef,
    hasImageRef,
    hasCanvasPixelsRef,
    settledState,
    syncDomAttrs,
    syncCanvasSize,
    cancelRaf,
    clearOutgoingFrame,
    drawCurrentFrame,
    scheduleRaf,
    settleInstantShow,
    settleInstantHide,
    presentLoaded,
    finishAnimation,
    resize,
  };
}

export type ArchiveCoverCanvasRuntime = ReturnType<typeof useArchiveCoverCanvasRuntime>;
