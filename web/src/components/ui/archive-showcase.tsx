import {
  Component,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { ArchiveShowcaseProps as UpstreamArchiveShowcaseProps } from './archive';
import {
  abortSpeculativeCassette,
  canAutoLoadExploreMedia,
  warmCassette,
} from './archive/cassette-preload';
import { MistDissolveSurface, type MistDissolveBlockSpec } from './archive/mist-dissolve-surface';
import startupStyles from './archive/components/archive-showcase/ArchiveStartupOverlay.module.css';
import { Button } from './button';
import { EmptyState } from './empty-state';

export type { ArchiveDatasetInput, ArchiveRecord, ArchiveRecordInput } from './archive';
export { abortSpeculativeCassette, canAutoLoadExploreMedia };

const FALLBACK_REVEAL_DURATION_MS = 460;
const importArchive = () => import('./archive');
let archiveModulePromise: ReturnType<typeof importArchive> | undefined;

export type ArchivePreloadPriority = 'low' | 'high';
export type ArchivePreloadOptions = { speculative?: boolean };
export type ArchivePreloadResult = { moduleLoaded: boolean; cassetteLoaded: boolean };

function loadArchive() {
  // 共享同一次动态导入（含样式分块请求）；失败时清空，后续预加载或场景重试可以重新导入。
  archiveModulePromise ??= importArchive().catch((error: unknown) => {
    archiveModulePromise = undefined;
    throw error;
  });
  return archiveModulePromise;
}

/** 预加载探索场景模块与默认模型字节；失败只返回结果，不缓存失败状态也不抛出未处理拒绝。 */
export async function preloadArchiveShowcase(
  priority: ArchivePreloadPriority = 'low',
  options: ArchivePreloadOptions = {},
): Promise<ArchivePreloadResult> {
  const [moduleResult, cassetteResult] = await Promise.allSettled([
    Promise.resolve().then(loadArchive),
    Promise.resolve().then(() => warmCassette(priority, options)),
  ]);
  return {
    moduleLoaded: moduleResult.status === 'fulfilled',
    cassetteLoaded: cassetteResult.status === 'fulfilled' && cassetteResult.value !== undefined,
  };
}

function createArchiveShowcaseLazy() {
  return lazy(async () => {
    const module = await loadArchive();
    return { default: module.ArchiveShowcase };
  });
}

export type ArchiveShowcaseProps = Omit<UpstreamArchiveShowcaseProps, 'onError'> & {
  loading?: boolean;
  containerClassName?: string;
  emptyTitle?: string;
  emptyDescription?: string;
  onError?: (error: unknown) => void;
};

interface ArchiveErrorBoundaryProps {
  children: ReactNode;
  fallback: ReactNode;
  onError: (error: unknown) => void;
}

class ArchiveErrorBoundary extends Component<ArchiveErrorBoundaryProps, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    this.props.onError(error);
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function ArchiveLoadingFallback({
  reducedMotion = false,
  skipReveal = false,
  onShown,
}: {
  reducedMotion?: boolean;
  skipReveal?: boolean;
  onShown?: () => void;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const headerRef = useRef<HTMLDivElement | null>(null);
  const markRef = useRef<HTMLDivElement | null>(null);
  const labelRef = useRef<HTMLSpanElement | null>(null);
  const barRef = useRef<HTMLElement | null>(null);
  const skipRevealOnMountRef = useRef(skipReveal);
  const onShownRef = useRef(onShown);
  onShownRef.current = onShown;

  useEffect(() => {
    onShownRef.current?.();
  }, []);

  useLayoutEffect(() => {
    const root = rootRef.current;
    const header = headerRef.current;
    if (
      !root ||
      !header ||
      skipRevealOnMountRef.current ||
      reducedMotion ||
      prefersReducedMotion()
    ) {
      if (root) root.dataset.dissolving = 'false';
      return;
    }

    const blocks: MistDissolveBlockSpec[] = [];
    if (markRef.current) {
      blocks.push({
        el: markRef.current,
        variant: 'text',
        cols: 12,
        rows: 4,
        delay: 0,
        span: 0.78,
      });
    }
    if (labelRef.current) {
      blocks.push({
        el: labelRef.current,
        variant: 'text',
        cols: 10,
        rows: 3,
        delay: 0.1,
        span: 0.78,
      });
    }
    if (barRef.current) {
      blocks.push({
        el: barRef.current,
        variant: 'text',
        cols: 10,
        rows: 2,
        delay: 0.18,
        span: 0.74,
      });
    }

    const surface = new MistDissolveSurface({
      svgHost: header,
      blocks,
      revealDuration: FALLBACK_REVEAL_DURATION_MS,
      mode: 'state',
    });
    root.dataset.dissolving = 'true';
    surface.reveal(true, () => {
      if (rootRef.current) rootRef.current.dataset.dissolving = 'false';
    });

    return () => {
      surface.dispose();
    };
  }, [reducedMotion]);

  const classes = [startupStyles.loading, reducedMotion ? startupStyles.reduceMotion : '']
    .filter(Boolean)
    .join(' ');
  return (
    <div
      ref={rootRef}
      className={classes}
      role="status"
      aria-label="正在加载档案场景"
      data-entry="loading"
    >
      <div className={startupStyles.loadingBackdrop} aria-hidden="true" />
      <div ref={headerRef} className={`loading-header ${startupStyles.loadingHeader}`}>
        <div
          ref={markRef}
          className={`loading-mark ${startupStyles.loadingMark}`}
          role="img"
          aria-label="DeepDemos — AI Demo Archive"
        >
          <span className={`loading-wordmark ${startupStyles.loadingWordmark}`}>DEEPDEMOS</span>
          <span className={`loading-subtitle ${startupStyles.loadingSubtitle}`}>
            AI DEMO ARCHIVE
          </span>
        </div>
        <span ref={labelRef} className={startupStyles.loadingLabel}>
          CONNECTING TO DEEPDEMOS
        </span>
        <i ref={barRef} className={startupStyles.loadingBar} aria-hidden="true" />
      </div>
    </div>
  );
}

function ArchiveRuntimeFallback({ onRetry }: { onRetry: () => void }) {
  return (
    <div
      className="flex min-h-[480px] flex-col items-center justify-center bg-[#f3eee5] px-6 text-center text-[#171410]"
      role="alert"
    >
      <p className="m-0 text-base font-semibold text-[#171410]">档案场景不可用</p>
      <p className="m-0 mt-2 max-w-md text-sm text-[#5c5246]">
        场景资源加载失败或当前浏览器不支持 WebGL。可以重试，或前往作品库。
      </p>
      <div className="mt-4 flex items-center gap-4 text-sm">
        <Button onClick={onRetry}>重试</Button>
        <a className="text-[#5c5246] underline underline-offset-4" href="/demos">
          返回作品库
        </a>
      </div>
    </div>
  );
}

export function ArchiveShowcase({
  records,
  loading = false,
  containerClassName = '',
  emptyTitle = '暂无作品',
  emptyDescription = '公开作品加载后会出现在这里。',
  onError,
  ...props
}: ArchiveShowcaseProps) {
  const [LazyArchiveShowcase, setLazyArchiveShowcase] = useState(createArchiveShowcaseLazy);
  const [runtimeFailed, setRuntimeFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [fallbackShown, setFallbackShown] = useState(false);

  const markFallbackShown = useCallback(() => {
    setFallbackShown(true);
  }, []);

  const retry = useCallback(() => {
    setLazyArchiveShowcase(() => createArchiveShowcaseLazy());
    setRuntimeFailed(false);
    setFallbackShown(false);
    setAttempt((value) => value + 1);
  }, []);

  const handleSceneError = useCallback(
    (error: unknown) => {
      setRuntimeFailed(true);
      onError?.(error);
    },
    [onError],
  );

  if (runtimeFailed) {
    return <ArchiveRuntimeFallback onRetry={retry} />;
  }

  if (!loading && records.length === 0) {
    return <EmptyState title={emptyTitle} description={emptyDescription} />;
  }

  const reducedMotion = Boolean(props.reducedMotion);
  const wrapperClassName = `relative overflow-hidden ${containerClassName || 'min-h-[480px]'}`;

  if (loading) {
    return (
      <div className={wrapperClassName}>
        <ArchiveLoadingFallback
          reducedMotion={reducedMotion}
          skipReveal={fallbackShown}
          onShown={markFallbackShown}
        />
      </div>
    );
  }

  return (
    <div className={wrapperClassName}>
      <ArchiveErrorBoundary
        key={attempt}
        fallback={<ArchiveRuntimeFallback onRetry={retry} />}
        onError={handleSceneError}
      >
        <Suspense
          fallback={
            <ArchiveLoadingFallback
              reducedMotion={reducedMotion}
              skipReveal={fallbackShown}
              onShown={markFallbackShown}
            />
          }
        >
          <LazyArchiveShowcase
            {...props}
            records={records}
            skipInitialStartupReveal={props.skipInitialStartupReveal ?? fallbackShown}
            onError={handleSceneError}
          />
        </Suspense>
      </ArchiveErrorBoundary>
    </div>
  );
}
