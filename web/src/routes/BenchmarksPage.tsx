import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui';
import { ArchiveSheet } from '@/components/archive-sheet';
import { Page } from '@/components/layout/page';
import { listBenchmarks, type BenchmarkSummary } from '@/api';
import { categoryName } from '@/content/benchmark-sources';
import { tierLabel, type DisplayTier } from '@/content/benchmark-tier';
import styles from './models-benchmarks.module.css';

/**
 * 第三方基准目录（模型域 §5.6）。
 *
 * 只做分榜陈列：这里回答「有哪些榜」，不回答「谁比谁强」。跨榜归一化与综合分是后续层，
 * 所以页面上不出现任何「总分」或「即将上线」的占位。
 */

/** 陈列档位 → 徽章色调：进站陈列的档位用 info，其余中性。只查表，不写字段比较。 */
const TIER_BADGE: Record<DisplayTier, string> = {
  table: styles.badgeInfo,
  cite: styles.badgeNeutral,
  link: styles.badgeNeutral,
  none: styles.badgeNeutral,
};

function formatDay(value: string | null | undefined): string {
  if (!value) return '—';
  return new Date(value).toLocaleDateString('zh-CN');
}

export function BenchmarksPage() {
  const query = useQuery({
    queryKey: ['benchmarks'],
    queryFn: async (): Promise<BenchmarkSummary[]> => {
      const response = await listBenchmarks();
      if (response.status !== 200) throw new Error('基准目录加载失败（' + response.status + '）');
      return response.data.items;
    },
  });

  return (
    <Page
      title="第三方基准"
      description={'站内已收录的第三方基准。每张榜单独陈列：只给原始分与名次，不跨榜比较。'}
      actions={
        <>
          <Link to="/benchmarks/leaderboards" className={styles.textLink}>
            排行榜
          </Link>
          <Link to="/benchmarks/overview" className={styles.textLink}>
            总览
          </Link>
          <Link to="/benchmarks/sources" className={styles.textLink}>
            基准来源
          </Link>
          <Link to="/benchmarks/propose" className="text-sm underline">
            提出新基准
          </Link>
        </>
      }
    >
      <ArchiveSheet
        ear="基准目录"
        aside={query.data ? `${query.data.length} 张榜` : undefined}
        className="mt-6"
      >
        {query.isPending ? (
          <Skeleton lines={5} />
        ) : query.isError ? (
          <ErrorState
            title="基准目录加载失败"
            description={query.error instanceof Error ? query.error.message : '请稍后重试'}
            onRetry={() => void query.refetch()}
            retrying={query.isFetching}
          />
        ) : query.data.length === 0 ? (
          <EmptyState
            title="还没有接入任何基准榜"
            description="站方导入数据后，这里会按名字列出每一张榜。"
          />
        ) : (
          <div className="overflow-x-auto">
            <table className={styles.table + ' min-w-[40rem]'}>
              <thead>
                <tr>
                  <th scope="col">榜单</th>
                  <th scope="col">发布方</th>
                  <th scope="col">方向</th>
                  <th scope="col">最新版本</th>
                  <th scope="col">陈列档位</th>
                </tr>
              </thead>
              <tbody>
                {query.data.map((item) => (
                  <tr key={item.slug}>
                    <td>
                      <Link to={'/benchmarks/' + item.slug} className={styles.cellLink}>
                        {item.name}
                      </Link>
                    </td>
                    <td>{item.publisher || '—'}</td>
                    <td>{categoryName(item.category)}</td>
                    <td className={styles.mono}>{formatDay(item.latestAsOf)}</td>
                    <td>
                      <span className={styles.badge + ' ' + TIER_BADGE[item.displayTier]}>
                        {tierLabel[item.displayTier]}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </ArchiveSheet>
    </Page>
  );
}
