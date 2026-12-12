import { Link, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { EmptyState, ErrorState, Pagination, Select, Skeleton } from '@/components/ui';
import { Page } from '@/components/layout/page';
import { listAdminProposals, type ListAdminProposalsStatus, type ProposalList } from '@/api';
import styles from './workspace-pages.module.css';

const PAGE_SIZE = 20;
const STATUS_OPTIONS: Array<{ value: ListAdminProposalsStatus | 'all'; label: string }> = [
  { value: 'pending', label: '待处理' },
  { value: 'approved', label: '已通过' },
  { value: 'rejected', label: '已驳回' },
  { value: 'withdrawn', label: '已撤回' },
  { value: 'superseded', label: '已被取代' },
  { value: 'all', label: '全部' },
];

const STATUS_LABEL: Record<string, string> = {
  pending: '待处理',
  approved: '已通过',
  rejected: '已驳回',
  withdrawn: '已撤回',
  superseded: '已被取代',
};

/** 标签 → 徽章色调，按「下一步谁来动」定色；查表取色，不写字段比较。 */
type BadgeTone = 'success' | 'warn' | 'danger' | 'neutral';

const STATUS_TONE: Record<string, BadgeTone> = {
  待处理: 'warn',
  已通过: 'success',
  已驳回: 'danger',
  已撤回: 'neutral',
  已被取代: 'neutral',
};

const BADGE_CLASS: Record<BadgeTone, string> = {
  success: `${styles.badge} ${styles.badgeSuccess}`,
  warn: `${styles.badge} ${styles.badgeWarn}`,
  danger: `${styles.badge} ${styles.badgeDanger}`,
  neutral: `${styles.badge} ${styles.badgeNeutral}`,
};

export function ProposalsPage() {
  const [params, setParams] = useSearchParams();
  const status = (params.get('status') ?? 'pending') as ListAdminProposalsStatus | 'all';
  const page = Math.max(1, Number(params.get('page')) || 1);

  const query = useQuery({
    queryKey: ['admin-proposals', status, page],
    queryFn: async (): Promise<ProposalList> => {
      const response = await listAdminProposals({
        status: status === 'all' ? undefined : status,
        page,
        pageSize: PAGE_SIZE,
      });
      if (response.status !== 200) throw new Error('提案列表加载失败（' + response.status + '）');
      return response.data;
    },
  });

  function goToPage(nextPage: number) {
    const next = new URLSearchParams(params);
    if (nextPage <= 1) next.delete('page');
    else next.set('page', String(nextPage));
    setParams(next, { replace: true });
  }

  return (
    <Page
      title="提案"
      description="来自用户的实体提案；点标题查看 payload 并裁决。"
      actions={
        <Link className={styles.textLink} to="/admin/inbox">
          回收件箱
        </Link>
      }
    >
      <div className={`${styles.panel} ${styles.toolbar} mt-6`}>
        <label
          htmlFor="proposal-status"
          className="shrink-0 whitespace-nowrap text-sm text-[var(--ink-2)]"
        >
          状态
        </label>
        <Select
          id="proposal-status"
          value={status}
          options={STATUS_OPTIONS.map((option) => ({ ...option }))}
          fullWidth={false}
          onChange={(next) => {
            const params = new URLSearchParams();
            if (next !== 'pending') params.set('status', next);
            setParams(params, { replace: true });
          }}
        />
      </div>

      {query.isPending ? (
        <div className="mt-4">
          <Skeleton lines={5} />
        </div>
      ) : null}

      {query.isError ? (
        <div className="mt-4">
          <ErrorState
            title="提案列表加载失败"
            description={query.error instanceof Error ? query.error.message : '请稍后重试。'}
            onRetry={() => void query.refetch()}
            retrying={query.isFetching}
          />
        </div>
      ) : null}

      {query.data && query.data.items.length === 0 ? (
        <div className="mt-4">
          <EmptyState title="没有提案" description="换一个状态看看，或者等新的提案进来。" />
        </div>
      ) : null}

      {query.data && query.data.items.length > 0 ? (
        <>
          <ul className={`${styles.rowList} mt-4`}>
            {query.data.items.map((proposal) => {
              const label = STATUS_LABEL[proposal.status] ?? proposal.status;
              const tone = STATUS_TONE[label] ?? 'neutral';
              return (
                <li key={proposal.id} className={styles.row}>
                  <div className="min-w-0 flex-1">
                    <Link
                      className={`${styles.rowTitle} hover:underline`}
                      to={'/admin/proposals/' + proposal.id}
                    >
                      {proposal.title || '提案 #' + proposal.id}
                    </Link>
                    <p className={`${styles.mono} ${styles.muted} mt-1`}>
                      #{proposal.id} · {proposal.kind} · {proposal.source}
                    </p>
                    {proposal.sourceDemo ? (
                      <p className="m-0 mt-1 text-xs text-[var(--ink-3)]">
                        来源作品：
                        <Link
                          className={styles.textLink}
                          to={`/demos/${encodeURIComponent(proposal.sourceDemo.slug)}`}
                        >
                          {proposal.sourceDemo.title || proposal.sourceDemo.slug}
                        </Link>
                      </p>
                    ) : null}
                  </div>
                  <span data-tone={tone} className={BADGE_CLASS[tone]}>
                    {label}
                  </span>
                  <span className={`${styles.mono} ${styles.muted}`}>
                    {new Date(proposal.createdAt).toLocaleDateString('zh-CN')}
                  </span>
                </li>
              );
            })}
          </ul>
          <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <span className={`${styles.mono} ${styles.muted}`}>共 {query.data.total} 条提案</span>
            <Pagination
              page={query.data.page}
              pageCount={Math.max(1, Math.ceil(query.data.total / query.data.pageSize))}
              onPageChange={goToPage}
              disabled={query.isFetching}
            />
          </div>
        </>
      ) : null}
    </Page>
  );
}
