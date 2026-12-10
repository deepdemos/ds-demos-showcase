import { useQuery } from '@tanstack/react-query';

import { ArchiveSheet } from '@/components/archive-sheet';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui';
import { listDemoTimeline } from '@/api';
import styles from '@/routes/detail-pages.module.css';

const KIND_LABELS: Record<string, string> = {
  create: '创建',
  approve: '审核通过',
  reject: '审核驳回',
  publish: '发布',
  edit: '编辑',
  rollback: '回滚到旧版本',
  archive: '下架',
  restore: '重新上架',
  slug_change: '地址变更',
  merge: '合并',
};

function formatAt(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) {
    return iso;
  }
  return at.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function DemoTimeline({ slug }: { slug: string }) {
  const timeline = useQuery({
    queryKey: ['demo-timeline', slug],
    queryFn: async () => {
      const response = await listDemoTimeline(slug);
      if (response.status !== 200) {
        throw new Error(`读取作品动态失败（HTTP ${response.status}）`);
      }
      return response.data;
    },
    staleTime: 30 * 1000,
  });

  return (
    <ArchiveSheet ear="作品动态">
      <p className="m-0 text-xs text-[var(--ink-4)]">
        只有你能看到这份记录：谁在什么时候通过了它、发布了它、改过它。
      </p>

      {timeline.isPending ? (
        <div className="mt-3">
          <Skeleton variant="lines" lines={3} />
        </div>
      ) : null}

      {timeline.isError ? (
        <div className="mt-3">
          <ErrorState
            title="没能读到作品动态"
            description={(timeline.error as Error).message}
            onRetry={() => {
              void timeline.refetch();
            }}
            retrying={timeline.isFetching}
          />
        </div>
      ) : null}

      {timeline.data && timeline.data.items.length === 0 ? (
        <div className="mt-3">
          <EmptyState
            title="还没有动作"
            description="通过审核、发布、改稿这些动作发生之后，这里会留下记录。"
          />
        </div>
      ) : null}

      {timeline.data && timeline.data.items.length > 0 ? (
        <ol className={'m-0 mt-3 ' + styles.timelineList}>
          {timeline.data.items.map((item, index) => (
            <li key={`${item.kind}-${item.at}-${index}`} className={styles.timelineRow}>
              <span className={styles.timelineTime}>{formatAt(item.at)}</span>
              <span className="font-medium">{KIND_LABELS[item.kind] ?? item.kind}</span>
              {item.message ? <span className="text-[var(--ink-3)]">{item.message}</span> : null}
              {item.actorName ? (
                <span className="text-[var(--ink-4)]">· {item.actorName}</span>
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}
    </ArchiveSheet>
  );
}
