import { Component, lazy, Suspense, useCallback, useState, type ReactNode } from 'react';
import type { ArchiveShowcaseProps as UpstreamArchiveShowcaseProps } from './archive';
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

function ArchiveLoadingFallback({ reducedMotion = false }: { reducedMotion?: boolean }) {
  const classes = [startupStyles.loading, reducedMotion ? startupStyles.reduceMotion : '']
    .filter(Boolean)
    .join(' ');
  return (
    <div className={classes} role="status" aria-label="正在加载档案场景" data-entry="loading">
      <div
        className={`loading-mark ${startupStyles.loadingMark}`}
        role="img"
        aria-label="DeepDemos — AI Demo Archive"
      >
        <span className={`loading-wordmark ${startupStyles.loadingWordmark}`}>DEEPDEMOS</span>
        <span className={`loading-subtitle ${startupStyles.loadingSubtitle}`}>AI DEMO ARCHIVE</span>
      </div>
      <span className={startupStyles.loadingLabel}>CONNECTING TO DEEPDEMOS</span>
      <i className={startupStyles.loadingBar} aria-hidden="true" />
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

  const retry = useCallback(() => {
    setLazyArchiveShowcase(() => createArchiveShowcaseLazy());
    setRuntimeFailed(false);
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
        <ArchiveLoadingFallback reducedMotion={reducedMotion} />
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
        <Suspense fallback={<ArchiveLoadingFallback reducedMotion={reducedMotion} />}>
          <LazyArchiveShowcase {...props} records={records} onError={handleSceneError} />
        </Suspense>
      </ArchiveErrorBoundary>
    </div>
  );
}
