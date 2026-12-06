import { useCallback, useEffect, useId, useLayoutEffect, useRef } from 'react';
import {
  MIST_HIDE_DURATION_MS,
  MIST_RETURN_DURATION_MS,
  MIST_SWITCH_DURATION_MS,
  applyMistEtchDissolve,
  bindEtchMask,
  clamp01,
  clearMistEtchStyles,
  easeMistReveal,
  easeOutQuad,
} from '../../mist-etch-dissolve';
import type { ModelProvider } from '../../model-provider';
import { useEtchMaskHandle } from './shared';
import type { ArchiveTitleOverlayProps } from './archive-title-overlay-model';
import { useArchiveTitleProviderImages } from './archive-title-overlay-provider';

export function useArchiveTitleOverlayController({
  title,
  provider,
  animated,
  archiveVisible,
  surfaceAnimated,
  resolveProviderUrl,
}: ArchiveTitleOverlayProps) {
  const uid = useId().replace(/:/g, '');
  const rootRef = useRef<HTMLDivElement | null>(null);
  const outLayerRef = useRef<HTMLSpanElement | null>(null);
  const outIconRef = useRef<HTMLImageElement | null>(null);
  const outTextRef = useRef<HTMLSpanElement | null>(null);
  const inIconRef = useRef<HTMLImageElement | null>(null);
  const inTextRef = useRef<HTMLSpanElement | null>(null);

  const outIconMask = useEtchMaskHandle(`clean-title-out-icon-mist-${uid}`, 5, 5, 173);
  const outTextMask = useEtchMaskHandle(`clean-title-out-text-mist-${uid}`, 10, 4, 293);
  const iconMask = useEtchMaskHandle(`clean-title-icon-mist-${uid}`, 5, 5, 149);
  const textMask = useEtchMaskHandle(`clean-title-text-mist-${uid}`, 10, 4, 263);

  const activeTitleRef = useRef('');
  const activeProviderRef = useRef<ModelProvider | undefined>(undefined);
  const outgoingTitleRef = useRef('');
  const outgoingProviderRef = useRef<ModelProvider | undefined>(undefined);
  const rafRef = useRef(0);
  const outActiveRef = useRef(false);
  const inActiveRef = useRef(false);
  const outStartRef = useRef(0);
  const outDurationRef = useRef(Math.round(MIST_SWITCH_DURATION_MS * 0.62));
  const inStartRef = useRef(0);
  const inDelayRef = useRef(Math.round(MIST_SWITCH_DURATION_MS * 0.14));
  const inDurationRef = useRef(
    MIST_SWITCH_DURATION_MS - Math.round(MIST_SWITCH_DURATION_MS * 0.14),
  );
  const archiveVisibleRef = useRef(true);
  const visibilityModeRef = useRef<'none' | 'reveal' | 'hide'>('none');
  const visibilityRafRef = useRef(0);
  const visibilityStartRef = useRef(0);
  const visibilityDurationRef = useRef(MIST_HIDE_DURATION_MS);
  const resolveProviderUrlRef = useRef(resolveProviderUrl);
  resolveProviderUrlRef.current = resolveProviderUrl;

  const applyVisibilityProgress = useCallback(
    (eased: number) => {
      const inIcon = inIconRef.current ?? undefined;
      const inText = inTextRef.current ?? undefined;
      const hiding = visibilityModeRef.current === 'hide';
      const hasIcon = Boolean(inIcon && !inIcon.hidden && activeProviderRef.current);

      if (hiding) {
        const textT = hasIcon ? clamp01(eased / 0.74) : clamp01(eased / 0.88);
        applyMistEtchDissolve(inText, textMask.getHandle(), textT, true, 'text');
        if (hasIcon) {
          const iconT = clamp01((eased - 0.14) / 0.74);
          applyMistEtchDissolve(inIcon, iconMask.getHandle(), iconT, true, 'icon');
        }
        return;
      }

      if (hasIcon) {
        const iconT = clamp01(eased / 0.76);
        applyMistEtchDissolve(inIcon, iconMask.getHandle(), iconT, false, 'icon');
      }
      const textT = hasIcon ? clamp01((eased - 0.12) / 0.82) : clamp01(eased / 0.9);
      applyMistEtchDissolve(inText, textMask.getHandle(), textT, false, 'text');
    },
    [iconMask, textMask],
  );

  const applySwitchOut = useCallback(
    (eased: number) => {
      const outIcon = outIconRef.current ?? undefined;
      const outText = outTextRef.current ?? undefined;
      const hasOutIcon = Boolean(outIcon && !outIcon.hidden && outgoingProviderRef.current);
      const textT = hasOutIcon ? clamp01(eased / 0.85) : clamp01(eased);
      applyMistEtchDissolve(outText, outTextMask.getHandle(), textT, true, 'text', 'switch');
      if (hasOutIcon) {
        const iconT = clamp01((eased - 0.12) / 0.88);
        applyMistEtchDissolve(outIcon, outIconMask.getHandle(), iconT, true, 'icon', 'switch');
      }
    },
    [outIconMask, outTextMask],
  );

  const applySwitchIn = useCallback(
    (eased: number) => {
      const inIcon = inIconRef.current ?? undefined;
      const inText = inTextRef.current ?? undefined;
      const hasInIcon = Boolean(inIcon && !inIcon.hidden && activeProviderRef.current);
      if (hasInIcon) {
        const iconT = clamp01(eased / 0.84);
        applyMistEtchDissolve(inIcon, iconMask.getHandle(), iconT, false, 'icon', 'switch');
      }
      const textT = hasInIcon ? clamp01((eased - 0.1) / 0.9) : clamp01(eased);
      applyMistEtchDissolve(inText, textMask.getHandle(), textT, false, 'text', 'switch');
    },
    [iconMask, textMask],
  );

  const syncLoadedIconMist = useCallback(() => {
    const inIcon = inIconRef.current ?? undefined;
    if (visibilityModeRef.current === 'reveal' || visibilityModeRef.current === 'hide') {
      bindEtchMask(inIcon, iconMask.getHandle());
      const raw = clamp01(
        (performance.now() - visibilityStartRef.current) / visibilityDurationRef.current,
      );
      const eased = visibilityModeRef.current === 'hide' ? easeOutQuad(raw) : easeMistReveal(raw);
      applyVisibilityProgress(eased);
      return;
    }
    if (inActiveRef.current) {
      bindEtchMask(inIcon, iconMask.getHandle());
      const elapsed = performance.now() - inStartRef.current - inDelayRef.current;
      const rawIn = elapsed <= 0 ? 0 : clamp01(elapsed / inDurationRef.current);
      applySwitchIn(easeMistReveal(rawIn));
    }
  }, [applySwitchIn, applyVisibilityProgress, iconMask]);

  const { applyActiveProvider, applyOutgoingProvider, prewarmProviders } =
    useArchiveTitleProviderImages({
      inIconRef,
      outIconRef,
      activeProviderRef,
      resolveProviderUrlRef,
      syncLoadedIconMist,
    });

  const clearOutgoing = useCallback(() => {
    outActiveRef.current = false;
    outgoingTitleRef.current = '';
    outgoingProviderRef.current = undefined;
    clearMistEtchStyles(outIconRef.current ?? undefined);
    clearMistEtchStyles(outTextRef.current ?? undefined);
    if (outLayerRef.current) outLayerRef.current.hidden = true;
    if (outTextRef.current) outTextRef.current.textContent = '';
    if (outIconRef.current) {
      outIconRef.current.hidden = true;
      outIconRef.current.removeAttribute('src');
    }
  }, []);

  const stopAnimation = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    inActiveRef.current = false;
    clearMistEtchStyles(inIconRef.current ?? undefined);
    clearMistEtchStyles(inTextRef.current ?? undefined);
    clearOutgoing();
    if (visibilityModeRef.current === 'none' && rootRef.current) {
      rootRef.current.dataset.dissolving = 'false';
    }
  }, [clearOutgoing]);

  const stopVisibilityDissolve = useCallback(() => {
    if (visibilityRafRef.current) {
      cancelAnimationFrame(visibilityRafRef.current);
      visibilityRafRef.current = 0;
    }
    visibilityModeRef.current = 'none';
    if (rootRef.current) {
      rootRef.current.dataset.dissolving = 'false';
      rootRef.current.dataset.visibility = archiveVisibleRef.current ? 'visible' : 'hidden';
    }
    clearMistEtchStyles(inIconRef.current ?? undefined);
    clearMistEtchStyles(inTextRef.current ?? undefined);
  }, []);

  const step = useCallback(
    (now: number) => {
      rafRef.current = 0;
      if (outActiveRef.current) {
        const rawOut = clamp01((now - outStartRef.current) / outDurationRef.current);
        applySwitchOut(easeOutQuad(rawOut));
        if (rawOut >= 1) {
          clearOutgoing();
        }
      }
      if (inActiveRef.current) {
        const elapsed = now - inStartRef.current - inDelayRef.current;
        const rawIn = elapsed <= 0 ? 0 : clamp01(elapsed / inDurationRef.current);
        applySwitchIn(easeMistReveal(rawIn));
        if (rawIn >= 1) {
          inActiveRef.current = false;
          clearMistEtchStyles(inIconRef.current ?? undefined);
          clearMistEtchStyles(inTextRef.current ?? undefined);
        }
      }
      if (outActiveRef.current || inActiveRef.current) {
        rafRef.current = requestAnimationFrame(step);
      } else {
        stopAnimation();
      }
    },
    [applySwitchIn, applySwitchOut, clearOutgoing, stopAnimation],
  );

  const stepVisibility = useCallback(
    (now: number) => {
      visibilityRafRef.current = 0;
      if (visibilityModeRef.current === 'none') return;
      const raw = clamp01((now - visibilityStartRef.current) / visibilityDurationRef.current);
      const eased = visibilityModeRef.current === 'hide' ? easeOutQuad(raw) : easeMistReveal(raw);
      applyVisibilityProgress(eased);
      if (raw < 1) {
        visibilityRafRef.current = requestAnimationFrame(stepVisibility);
        return;
      }
      stopVisibilityDissolve();
    },
    [applyVisibilityProgress, stopVisibilityDissolve],
  );

  const startVisibilityReveal = useCallback(
    (hasIcon: boolean) => {
      stopAnimation();
      stopVisibilityDissolve();
      visibilityModeRef.current = 'reveal';
      visibilityDurationRef.current = MIST_RETURN_DURATION_MS;
      if (rootRef.current) {
        rootRef.current.dataset.visibility = 'revealing';
        rootRef.current.dataset.dissolving = 'true';
      }
      bindEtchMask(inTextRef.current ?? undefined, textMask.getHandle());
      if (hasIcon) {
        bindEtchMask(inIconRef.current ?? undefined, iconMask.getHandle());
      }
      applyVisibilityProgress(0);
      visibilityStartRef.current = performance.now();
      visibilityRafRef.current = requestAnimationFrame(stepVisibility);
    },
    [
      applyVisibilityProgress,
      iconMask,
      stepVisibility,
      stopAnimation,
      stopVisibilityDissolve,
      textMask,
    ],
  );

  const finish = useCallback(() => {
    stopAnimation();
    stopVisibilityDissolve();
  }, [stopAnimation, stopVisibilityDissolve]);

  useEffect(() => {
    if (archiveVisible === archiveVisibleRef.current) return;
    archiveVisibleRef.current = archiveVisible;
    stopAnimation();
    stopVisibilityDissolve();

    const hasIcon = Boolean(
      inIconRef.current && !inIconRef.current.hidden && activeProviderRef.current,
    );
    const hasContent = Boolean(activeTitleRef.current) || hasIcon;

    if (!archiveVisible) {
      if (!surfaceAnimated || document.hidden || !hasContent) {
        if (rootRef.current) {
          rootRef.current.dataset.visibility = 'hidden';
          rootRef.current.dataset.dissolving = 'false';
        }
        return;
      }
      visibilityModeRef.current = 'hide';
      visibilityDurationRef.current = MIST_HIDE_DURATION_MS;
      if (rootRef.current) {
        rootRef.current.dataset.visibility = 'hiding';
        rootRef.current.dataset.dissolving = 'true';
      }
      bindEtchMask(inTextRef.current ?? undefined, textMask.getHandle());
      if (hasIcon) {
        bindEtchMask(inIconRef.current ?? undefined, iconMask.getHandle());
      }
      applyVisibilityProgress(0);
      visibilityStartRef.current = performance.now();
      visibilityRafRef.current = requestAnimationFrame(stepVisibility);
      return;
    }

    if (!surfaceAnimated || document.hidden || !hasContent) {
      if (rootRef.current) {
        rootRef.current.dataset.visibility = 'visible';
        rootRef.current.dataset.dissolving = 'false';
      }
      return;
    }
    startVisibilityReveal(hasIcon);
  }, [
    archiveVisible,
    surfaceAnimated,
    applyVisibilityProgress,
    iconMask,
    startVisibilityReveal,
    stepVisibility,
    stopAnimation,
    stopVisibilityDissolve,
    textMask,
  ]);

  useEffect(() => {
    if (title === activeTitleRef.current && provider === activeProviderRef.current) {
      if (!animated && (outActiveRef.current || inActiveRef.current)) {
        stopAnimation();
      }
      return;
    }
    if (!archiveVisibleRef.current && visibilityModeRef.current === 'hide') {
      return;
    }

    const prevTitle = activeTitleRef.current;
    const prevProvider = activeProviderRef.current;
    const prevIconVisible = Boolean(inIconRef.current && !inIconRef.current.hidden && prevProvider);

    activeTitleRef.current = title;
    activeProviderRef.current = provider;

    if (!archiveVisibleRef.current) {
      if (inTextRef.current) inTextRef.current.textContent = title;
      applyActiveProvider(provider);
      return;
    }

    if (visibilityModeRef.current === 'reveal') {
      if (!animated || document.hidden || (!title && !provider)) {
        stopVisibilityDissolve();
      } else {
        const revealRaw = clamp01(
          (performance.now() - visibilityStartRef.current) / visibilityDurationRef.current,
        );
        if (revealRaw < 0.35) {
          if (inTextRef.current) inTextRef.current.textContent = title;
          applyActiveProvider(provider);
          if (inIconRef.current && !inIconRef.current.hidden && Boolean(provider)) {
            bindEtchMask(inIconRef.current, iconMask.getHandle());
          } else {
            clearMistEtchStyles(inIconRef.current ?? undefined);
          }
          applyVisibilityProgress(easeMistReveal(revealRaw));
          return;
        }
        stopVisibilityDissolve();
      }
    }

    if (!animated || document.hidden) {
      stopAnimation();
      if (inTextRef.current) inTextRef.current.textContent = title;
      applyActiveProvider(provider);
      return;
    }

    if (!prevTitle && !prevIconVisible && !outActiveRef.current && !inActiveRef.current) {
      if (inTextRef.current) inTextRef.current.textContent = title;
      applyActiveProvider(provider);
      if (Boolean(title) || Boolean(provider)) {
        startVisibilityReveal(Boolean(inIconRef.current && !inIconRef.current.hidden && provider));
      } else {
        stopAnimation();
      }
      return;
    }

    const now = performance.now();
    const currentInProgress = inActiveRef.current
      ? clamp01((now - inStartRef.current - inDelayRef.current) / inDurationRef.current)
      : 1;
    const returningToOutgoing =
      outActiveRef.current &&
      title === outgoingTitleRef.current &&
      provider === outgoingProviderRef.current &&
      currentInProgress < 0.42;

    if (returningToOutgoing) {
      const outProgress = clamp01((now - outStartRef.current) / outDurationRef.current);
      clearOutgoing();
      if (inTextRef.current) inTextRef.current.textContent = title;
      applyActiveProvider(provider);
      if (outProgress <= 0.14) {
        stopAnimation();
        return;
      }
      const resumeRaw = clamp01(1 - outProgress);
      const hasInIcon = Boolean(inIconRef.current && !inIconRef.current.hidden && provider);
      inDelayRef.current = 0;
      inDurationRef.current = Math.round(MIST_SWITCH_DURATION_MS * 0.72);
      inStartRef.current = now - resumeRaw * inDurationRef.current;
      inActiveRef.current = true;
      if (rootRef.current) rootRef.current.dataset.dissolving = 'true';
      bindEtchMask(inTextRef.current ?? undefined, textMask.getHandle());
      if (hasInIcon) {
        bindEtchMask(inIconRef.current ?? undefined, iconMask.getHandle());
      } else {
        clearMistEtchStyles(inIconRef.current ?? undefined);
      }
      applySwitchIn(easeMistReveal(resumeRaw));
      if (!rafRef.current) {
        rafRef.current = requestAnimationFrame(step);
      }
      return;
    }

    const suppressUnmaterializedPrev =
      !outActiveRef.current && inActiveRef.current && currentInProgress < 0.25;
    const hasPrev = !suppressUnmaterializedPrev && (Boolean(prevTitle) || prevIconVisible);
    const hasNext = Boolean(title) || Boolean(provider);

    const keepExistingOutgoing =
      outActiveRef.current &&
      currentInProgress < 0.42 &&
      (Boolean(outgoingTitleRef.current) || Boolean(outgoingProviderRef.current));

    if (!keepExistingOutgoing) {
      if (hasPrev) {
        outgoingTitleRef.current = prevTitle;
        outgoingProviderRef.current = prevProvider;
        if (outTextRef.current) outTextRef.current.textContent = prevTitle;
        applyOutgoingProvider(prevProvider, prevIconVisible);
        if (outLayerRef.current) outLayerRef.current.hidden = false;
        outDurationRef.current = Math.round(MIST_SWITCH_DURATION_MS * 0.62);
        outStartRef.current = now;
        outActiveRef.current = true;
        bindEtchMask(outTextRef.current ?? undefined, outTextMask.getHandle());
        if (prevIconVisible) {
          bindEtchMask(outIconRef.current ?? undefined, outIconMask.getHandle());
        } else {
          clearMistEtchStyles(outIconRef.current ?? undefined);
        }
        applySwitchOut(0);
      } else {
        clearOutgoing();
      }
    }

    if (inTextRef.current) inTextRef.current.textContent = title;
    applyActiveProvider(provider);

    if (hasNext) {
      const stagger =
        !keepExistingOutgoing && hasPrev ? Math.round(MIST_SWITCH_DURATION_MS * 0.14) : 0;
      inDelayRef.current = stagger;
      inDurationRef.current = MIST_SWITCH_DURATION_MS - stagger;
      inStartRef.current = now;
      inActiveRef.current = true;
      bindEtchMask(inTextRef.current ?? undefined, textMask.getHandle());
      if (inIconRef.current && !inIconRef.current.hidden && provider) {
        bindEtchMask(inIconRef.current, iconMask.getHandle());
      } else {
        clearMistEtchStyles(inIconRef.current ?? undefined);
      }
      applySwitchIn(0);
    } else {
      inActiveRef.current = false;
      clearMistEtchStyles(inIconRef.current ?? undefined);
      clearMistEtchStyles(inTextRef.current ?? undefined);
    }

    if (outActiveRef.current || inActiveRef.current) {
      if (rootRef.current) rootRef.current.dataset.dissolving = 'true';
      if (!rafRef.current) {
        rafRef.current = requestAnimationFrame(step);
      }
    } else {
      stopAnimation();
    }
  }, [
    title,
    provider,
    animated,
    applyActiveProvider,
    applyOutgoingProvider,
    applySwitchIn,
    applySwitchOut,
    applyVisibilityProgress,
    clearOutgoing,
    iconMask,
    outIconMask,
    outTextMask,
    startVisibilityReveal,
    step,
    stopAnimation,
    stopVisibilityDissolve,
    textMask,
  ]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    if (root.dataset.visibility === undefined) {
      root.dataset.visibility = 'visible';
    }
    if (root.dataset.dissolving === undefined) {
      root.dataset.dissolving = 'false';
    }
  }, []);

  useEffect(() => {
    const outIcon = outIconRef.current ?? undefined;
    const outText = outTextRef.current ?? undefined;
    const inIcon = inIconRef.current ?? undefined;
    const inText = inTextRef.current ?? undefined;
    const root = rootRef.current;
    return () => {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
      if (visibilityRafRef.current) {
        cancelAnimationFrame(visibilityRafRef.current);
        visibilityRafRef.current = 0;
      }
      if (inIcon) {
        inIcon.onload = null;
        inIcon.onerror = null;
      }
      clearMistEtchStyles(outIcon);
      clearMistEtchStyles(outText);
      clearMistEtchStyles(inIcon);
      clearMistEtchStyles(inText);
      activeTitleRef.current = '';
      activeProviderRef.current = undefined;
      visibilityModeRef.current = 'reveal';
      inActiveRef.current = false;
      outActiveRef.current = false;
      if (root) {
        root.dataset.dissolving = 'false';
      }
    };
  }, []);

  return {
    rootRef,
    outLayerRef,
    outIconRef,
    outTextRef,
    inIconRef,
    inTextRef,
    outIconMask,
    outTextMask,
    iconMask,
    textMask,
    finish,
    prewarmProviders,
  };
}

export type ArchiveTitleOverlayController = ReturnType<typeof useArchiveTitleOverlayController>;
