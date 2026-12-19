import { MIST_RETURN_DURATION_MS } from './archive/mist-etch-dissolve';
import { ArchivePaperColumns } from './archive/components/archive-showcase/ArchivePaperColumns';
import {
  prefersReducedMotion,
  useSystemReducedMotion,
} from './archive/components/archive-showcase/use-reduced-motion';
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
import { MistDissolveSurface, type MistDissolveBlockSpec } from './archive/mist-dissolve-surface';
import startupStyles from './archive/components/archive-showcase/ArchiveStartupOverlay.module.css';
import { Button } from './button';
import { EmptyState } from './empty-state';

export type { ArchiveDatasetInput, ArchiveRecord, ArchiveRecordInput } from './archive';

function createArchiveShowcaseLazy() {
  return lazy(async () => {
    const module = await import('./archive');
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
  const barRef = useRef<HTMLElement | null>(null);
  const skipRevealOnMountRef = useRef(skipReveal);
  const revealConsumedRef = useRef(false);
  const reducedMotionRef = useRef(reducedMotion);
  reducedMotionRef.current = reducedMotion;
  const onShownRef = useRef(onShown);
  onShownRef.current = onShown;

  useEffect(() => {
    onShownRef.current?.();
  }, []);

  useLayoutEffect(() => {
    const root = rootRef.current;
    const header = headerRef.current;
    if (!root || !header) return;
    if (revealConsumedRef.current) {
      root.dataset.dissolving = 'false';
      return;
    }
    revealConsumedRef.current = true;
    if (skipRevealOnMountRef.current || reducedMotion || prefersReducedMotion()) {
      root.dataset.dissolving = 'false';
      return;
    }

    const blocks: MistDissolveBlockSpec[] = [];
    if (barRef.current) {
      blocks.push({
        el: barRef.current,
        variant: 'text',
        cols: 10,
        rows: 2,
        delay: 0,
        span: 0.74,
      });
    }

    const surface = new MistDissolveSurface({
      svgHost: header,
      blocks,
      revealDuration: MIST_RETURN_DURATION_MS,
      mode: 'state',
    });
    root.dataset.dissolving = 'true';
    surface.reveal(true, () => {
      if (rootRef.current) rootRef.current.dataset.dissolving = 'false';
    });

    return () => {
      surface.dispose();
      // StrictMode 会模拟重挂后立即再执行一次 setup；仍允许动效时放行第二次真实显现。
      if (!reducedMotionRef.current) revealConsumedRef.current = false;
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
  const systemReducedMotion = useSystemReducedMotion();
  // 九列入场只在挂载时决定是否播放一次；系统偏好变化由 ArchivePaperColumns 清理并锁存。
  const [entranceAllowed, setEntranceAllowed] = useState(
    () => !(Boolean(props.reducedMotion) || prefersReducedMotion()),
  );
  useEffect(() => {
    if (props.reducedMotion) setEntranceAllowed(false);
  }, [props.reducedMotion]);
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

  const reducedMotion = Boolean(props.reducedMotion) || systemReducedMotion;
  const wrapperClassName = `relative overflow-hidden ${containerClassName || 'min-h-[480px]'}`;

  if (loading) {
    return (
      <div className={wrapperClassName}>
        {entranceAllowed && !props.reducedMotion && <ArchivePaperColumns entering />}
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
      {entranceAllowed && !props.reducedMotion && <ArchivePaperColumns entering />}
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
