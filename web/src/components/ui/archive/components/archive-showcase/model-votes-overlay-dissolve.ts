import { useCallback, useMemo, useRef, type MutableRefObject } from 'react';
import {
  applyMistEtchDissolve,
  bindEtchMask,
  clamp01,
  clearMistEtchStyles,
  easeMistReveal,
  easeOutQuad,
  type EtchMaskHandle,
} from '../../mist-etch-dissolve';
import type { ModelVoteEntry } from '../../model-votes-data';
import {
  BLOCK_FADE_FRACTION,
  ICON_LEAD_FRACTION,
  INTRO_DISSOLVE_DURATION_MS,
  MAX_VISIBLE_MODELS,
  shuffleBlockDelays,
  type DissolveMode,
  type ModelVotesPhase,
} from './model-votes-overlay-model';

interface DeclarativeMaskHandle {
  getHandle: () => EtchMaskHandle | undefined;
}

interface UseModelVotesDissolveOptions {
  disposedRef: MutableRefObject<boolean>;
  entriesRef: MutableRefObject<readonly ModelVoteEntry[]>;
  phaseRef: MutableRefObject<ModelVotesPhase>;
  rootRef: MutableRefObject<HTMLElement | null>;
  barMetaRef: MutableRefObject<HTMLSpanElement | null>;
  infoRefs: MutableRefObject<(HTMLDivElement | null)[]>;
  flyerInnerRefs: MutableRefObject<(HTMLSpanElement | null)[]>;
  headerMask: DeclarativeMaskHandle;
  iconMasks: readonly DeclarativeMaskHandle[];
  infoMasks: readonly DeclarativeMaskHandle[];
}

export function useModelVotesDissolve({
  disposedRef,
  entriesRef,
  phaseRef,
  rootRef,
  barMetaRef,
  infoRefs,
  flyerInnerRefs,
  headerMask,
  iconMasks,
  infoMasks,
}: UseModelVotesDissolveOptions) {
  const rafRef = useRef(0);
  const maskActiveRef = useRef(false);
  const lastFirstBlockRef = useRef(-1);
  const dissolveModeRef = useRef<DissolveMode>('none');
  const dissolveDurationRef = useRef(INTRO_DISSOLVE_DURATION_MS);
  const dissolveOnCompleteRef = useRef<(() => void) | null>(null);
  const dissolveStartRef = useRef(0);
  const blockDelaysRef = useRef(new Float32Array(MAX_VISIBLE_MODELS));

  const clearDissolveTargets = useCallback(() => {
    clearMistEtchStyles(barMetaRef.current ?? undefined);
    for (const info of infoRefs.current) {
      clearMistEtchStyles(info ?? undefined);
    }
    for (const inner of flyerInnerRefs.current) {
      clearMistEtchStyles(inner ?? undefined);
    }
  }, [barMetaRef, flyerInnerRefs, infoRefs]);

  const stopDissolve = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    maskActiveRef.current = false;
    dissolveModeRef.current = 'none';
    dissolveOnCompleteRef.current = null;
    if (rootRef.current) {
      rootRef.current.dataset.dissolving = 'false';
      rootRef.current.dataset.hiding = 'false';
    }
    clearDissolveTargets();
  }, [clearDissolveTargets, rootRef]);

  const applyDissolveProgress = useCallback(
    (progress: number) => {
      const hiding = dissolveModeRef.current === 'hide';
      const headerStart = hiding ? 1 - BLOCK_FADE_FRACTION : 0;
      const headerT = clamp01((progress - headerStart) / BLOCK_FADE_FRACTION);
      applyMistEtchDissolve(
        barMetaRef.current ?? undefined,
        headerMask.getHandle(),
        headerT,
        hiding,
        'text',
      );

      const activeCount = Math.min(MAX_VISIBLE_MODELS, entriesRef.current.length);
      const includeInfo = phaseRef.current === 'expanded';
      for (let index = 0; index < activeCount; index++) {
        const delay = blockDelaysRef.current[index];
        const iconDelay = hiding ? delay : Math.max(0, delay - ICON_LEAD_FRACTION);
        const localIconT = clamp01((progress - iconDelay) / BLOCK_FADE_FRACTION);
        applyMistEtchDissolve(
          flyerInnerRefs.current[index] ?? undefined,
          iconMasks[index].getHandle(),
          localIconT,
          hiding,
          'icon',
        );

        const infoElement = infoRefs.current[index];
        if (includeInfo && infoElement) {
          const infoDelay = hiding ? Math.max(0, delay - 0.03) : delay;
          const localInfoT = clamp01((progress - infoDelay) / BLOCK_FADE_FRACTION);
          applyMistEtchDissolve(
            infoElement,
            infoMasks[index].getHandle(),
            localInfoT,
            hiding,
            'text',
          );
        }
      }
    },
    [barMetaRef, entriesRef, flyerInnerRefs, headerMask, iconMasks, infoMasks, infoRefs, phaseRef],
  );

  const stepRef = useRef<(now: number) => void>(() => {});
  const stepDissolve = useCallback(
    (now: number) => {
      rafRef.current = 0;
      if (disposedRef.current || !maskActiveRef.current) return;

      const raw = clamp01((now - dissolveStartRef.current) / dissolveDurationRef.current);
      const eased = dissolveModeRef.current === 'hide' ? easeOutQuad(raw) : easeMistReveal(raw);
      applyDissolveProgress(eased);
      if (raw < 1) {
        rafRef.current = requestAnimationFrame(stepRef.current);
        return;
      }
      const onComplete = dissolveOnCompleteRef.current;
      stopDissolve();
      onComplete?.();
    },
    [applyDissolveProgress, disposedRef, stopDissolve],
  );
  stepRef.current = stepDissolve;

  const startDissolve = useCallback(
    (mode: Exclude<DissolveMode, 'none'>, durationMs: number, onComplete?: () => void) => {
      stopDissolve();
      if (typeof document !== 'undefined' && document.hidden) {
        onComplete?.();
        return;
      }
      dissolveModeRef.current = mode;
      dissolveDurationRef.current = Math.max(1, durationMs);
      dissolveOnCompleteRef.current = onComplete ?? null;
      if (rootRef.current) {
        rootRef.current.dataset.dissolving = 'true';
        rootRef.current.dataset.hiding = mode === 'hide' ? 'true' : 'false';
      }

      const activeCount = Math.min(MAX_VISIBLE_MODELS, Math.max(1, entriesRef.current.length));
      const { delays, firstIndex } = shuffleBlockDelays(activeCount, lastFirstBlockRef.current);
      lastFirstBlockRef.current = firstIndex;
      for (let index = 0; index < activeCount; index++) {
        blockDelaysRef.current[index] = delays[index];
      }

      const hiding = mode === 'hide';
      bindEtchMask(barMetaRef.current ?? undefined, headerMask.getHandle(), hiding);
      const includeInfo = phaseRef.current === 'expanded';
      for (let index = 0; index < activeCount; index++) {
        bindEtchMask(
          flyerInnerRefs.current[index] ?? undefined,
          iconMasks[index].getHandle(),
          hiding,
        );
        if (includeInfo) {
          bindEtchMask(infoRefs.current[index] ?? undefined, infoMasks[index].getHandle(), hiding);
        }
      }

      applyDissolveProgress(0);
      maskActiveRef.current = true;
      dissolveStartRef.current = performance.now();
      rafRef.current = requestAnimationFrame(stepRef.current);
    },
    [
      applyDissolveProgress,
      barMetaRef,
      entriesRef,
      flyerInnerRefs,
      headerMask,
      iconMasks,
      infoMasks,
      infoRefs,
      phaseRef,
      rootRef,
      stopDissolve,
    ],
  );

  return useMemo(
    () => ({
      maskActiveRef,
      dissolveModeRef,
      startDissolve,
      stopDissolve,
    }),
    [startDissolve, stopDissolve],
  );
}
