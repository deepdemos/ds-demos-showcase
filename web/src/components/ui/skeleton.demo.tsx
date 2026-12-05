import { Skeleton } from './skeleton';

export function SkeletonDefaultDemo() {
  return <Skeleton variant="lines" />;
}

export function SkeletonCardDemo() {
  return <Skeleton variant="lines" lines={5} lineHeight="h-6" />;
}

export function SkeletonArchiveDemo() {
  return (
    <div className="grid gap-6">
      <Skeleton lines={6} label="正在取作品" />
      <Skeleton lines={3} />
    </div>
  );
}
