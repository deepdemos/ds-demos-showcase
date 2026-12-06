import { useCallback, useEffect, useRef, type MutableRefObject } from 'react';
import type { ModelProvider } from '../../model-provider';

interface UseArchiveTitleProviderImagesOptions {
  inIconRef: MutableRefObject<HTMLImageElement | null>;
  outIconRef: MutableRefObject<HTMLImageElement | null>;
  activeProviderRef: MutableRefObject<ModelProvider | undefined>;
  resolveProviderUrlRef: MutableRefObject<(provider: ModelProvider) => string>;
  syncLoadedIconMist: () => void;
}

export function useArchiveTitleProviderImages({
  inIconRef,
  outIconRef,
  activeProviderRef,
  resolveProviderUrlRef,
  syncLoadedIconMist,
}: UseArchiveTitleProviderImagesOptions) {
  const readyProvidersRef = useRef(new Set<ModelProvider>());
  const prewarmedRef = useRef<HTMLImageElement[]>([]);
  const activeIconTokenRef = useRef(0);

  const applyActiveProvider = useCallback(
    (nextProvider: ModelProvider | undefined) => {
      const icon = inIconRef.current;
      if (!icon) return;
      const token = ++activeIconTokenRef.current;
      icon.dataset.token = String(token);

      if (!nextProvider) {
        icon.onload = null;
        icon.onerror = null;
        icon.hidden = true;
        icon.removeAttribute('src');
        return;
      }

      const url = resolveProviderUrlRef.current(nextProvider);
      if (readyProvidersRef.current.has(nextProvider)) {
        icon.onload = null;
        icon.onerror = null;
        icon.src = url;
        icon.hidden = false;
        return;
      }

      icon.hidden = true;
      icon.onload = () => {
        if (
          icon.dataset.token !== String(activeIconTokenRef.current) ||
          activeProviderRef.current !== nextProvider
        ) {
          return;
        }
        icon.onload = null;
        icon.onerror = null;
        readyProvidersRef.current.add(nextProvider);
        icon.hidden = false;
        syncLoadedIconMist();
      };
      icon.onerror = () => {
        if (icon.dataset.token !== String(activeIconTokenRef.current)) return;
        icon.onload = null;
        icon.onerror = null;
        icon.hidden = true;
        icon.removeAttribute('src');
      };
      icon.src = url;
      if (icon.complete && icon.naturalWidth > 0) {
        icon.onload = null;
        icon.onerror = null;
        readyProvidersRef.current.add(nextProvider);
        icon.hidden = false;
      }
    },
    [activeProviderRef, inIconRef, resolveProviderUrlRef, syncLoadedIconMist],
  );

  const applyOutgoingProvider = useCallback(
    (prevProvider: ModelProvider | undefined, visible: boolean) => {
      const icon = outIconRef.current;
      if (!icon) return;
      if (!prevProvider || !visible) {
        icon.hidden = true;
        icon.removeAttribute('src');
        return;
      }
      icon.src = resolveProviderUrlRef.current(prevProvider);
      icon.hidden = false;
    },
    [outIconRef, resolveProviderUrlRef],
  );

  const prewarmProviders = useCallback(
    (providers: Iterable<ModelProvider>) => {
      if (prewarmedRef.current.length) return;
      for (const provider of providers) {
        if (readyProvidersRef.current.has(provider)) continue;
        const img = new Image();
        prewarmedRef.current.push(img);
        img.onload = () => {
          readyProvidersRef.current.add(provider);
          const icon = inIconRef.current;
          if (
            activeProviderRef.current === provider &&
            icon &&
            icon.hidden &&
            icon.getAttribute('src')
          ) {
            icon.onload = null;
            icon.onerror = null;
            icon.hidden = false;
            syncLoadedIconMist();
          }
        };
        img.src = resolveProviderUrlRef.current(provider);
        void img.decode?.().catch(() => {});
      }
    },
    [activeProviderRef, inIconRef, resolveProviderUrlRef, syncLoadedIconMist],
  );

  useEffect(() => {
    const readyProviders = readyProvidersRef.current;
    const prewarmed = prewarmedRef.current;
    const icon = inIconRef.current;
    return () => {
      if (icon) {
        icon.onload = null;
        icon.onerror = null;
      }
      for (const img of prewarmed) {
        img.onload = null;
        img.onerror = null;
      }
      prewarmed.length = 0;
      readyProviders.clear();
    };
  }, [inIconRef]);

  return {
    applyActiveProvider,
    applyOutgoingProvider,
    prewarmProviders,
  };
}
