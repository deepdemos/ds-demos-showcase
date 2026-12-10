import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, Navigate } from 'react-router';
import { Button, Checkbox, ErrorState, Skeleton } from '@/components/ui';
import { Page } from '@/components/layout/page';
import { batchReviewAdminProposals, getAdminInbox, type ProposalBatchItem } from '@/api';
import { useAuth } from '@/features/auth/AuthContext';
import styles from './workspace-pages.module.css';
import admin from './admin-pages.module.css';

/**
 * 聚合收件箱（#433）。
 *
 * 三组待办 + 各自计数；提案可勾选后批量通过/驳回，逐条显示结果。
 * 作品审核仍走 /admin/reviews 的 demo 分派。
 */

function formatAt(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? '时间未知' : at.toLocaleString('zh-CN', { hour12: false });
}

export function AdminInboxPage() {
  const { me, isLoading } = useAuth();
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<number[]>([]);
  const [batchResults, setBatchResults] = useState<ProposalBatchItem[] | null>(null);
  const [batchError, setBatchError] = useState<string | null>(null);

  const inbox = useQuery({
    queryKey: ['admin', 'inbox'],
    queryFn: async () => {
      const response = await getAdminInbox({ limit: 20 });
      if (response.status === 403) throw new Error('没有审核权限');
      if (response.status !== 200) throw new Error('收件箱加载失败（' + response.status + '）');
      return response.data;
    },
    enabled: me !== null,
  });

  const batch = useMutation({
    mutationFn: async (decision: 'approve' | 'reject') => {
      const response = await batchReviewAdminProposals({ ids: selected, decision });
      if (response.status !== 200) {
        const message =
          typeof response.data === 'object' && response.data && 'message' in response.data
            ? String((response.data as { message?: unknown }).message)
            : '批量裁决失败（' + response.status + '）';
        throw new Error(message);
      }
      return response.data;
    },
    onSuccess: (data) => {
      setBatchError(null);
      setBatchResults(data.results);
      setSelected([]);
      void queryClient.invalidateQueries({ queryKey: ['admin', 'inbox'] });
    },
    onError: (err) => setBatchError(err instanceof Error ? err.message : '批量裁决失败'),
  });

  if (isLoading) return <Skeleton lines={4} />;
  if (me === null) return <Navigate to="/login?return_to=/admin/inbox" replace />;

  const data = inbox.data;

  // 计数为 0 时数字落次级墨色；计数必须留在 <a> 里——可访问名要因数字而与行内
  // 同名标题链接区分开（getByRole('link', { name: '待审作品' }) 是精确匹配）。
  const statNumClass = (count: number) =>
    count === 0 ? `${admin.statNum} ${admin.statNumZero}` : admin.statNum;

  return (
    <Page
      title="收件箱"
      description="待审作品、已通过待发布、待处理提案都在这里；计数不受下面列表条数限制。"
      actions={
        <Link className={styles.textLink} to="/admin/reviews">
          打开作品审核
        </Link>
      }
    >
      {inbox.isPending ? (
        <div className="mt-4">
          <Skeleton lines={4} />
        </div>
      ) : null}

      {inbox.isError ? (
        <div className="mt-4">
          <ErrorState
            title="收件箱加载失败"
            description={inbox.error instanceof Error ? inbox.error.message : '请稍后重试。'}
            onRetry={() => void inbox.refetch()}
            retrying={inbox.isFetching}
          />
        </div>
      ) : null}

      {data ? (
        <>
          <div className={`${admin.statCards} mt-4`}>
            <a href="#demo-pending" className={admin.statCard}>
              <p className={statNumClass(data.demoPendingCount)}>{data.demoPendingCount}</p>
              <p className={admin.statLabel}>待审作品</p>
            </a>
            <a href="#approved-unpublished" className={admin.statCard}>
              <p className={statNumClass(data.approvedUnpublishedCount)}>
                {data.approvedUnpublishedCount}
              </p>
              <p className={admin.statLabel}>已通过待发布</p>
            </a>
            <a href="#proposals" className={admin.statCard}>
              <p className={statNumClass(data.proposalPendingCount)}>{data.proposalPendingCount}</p>
              <p className={admin.statLabel}>待处理提案</p>
            </a>
          </div>

          <section id="demo-pending" className="mt-8">
            <h2 className="text-lg font-semibold text-[var(--ink-1)]">待审作品</h2>
            {data.demoPending.length === 0 ? (
              <p className="mt-2 text-sm text-[var(--ink-3)]">没有待审作品。</p>
            ) : (
              <ul className={`${styles.rowList} mt-2`}>
                {data.demoPending.map((item) => (
                  <li key={item.slug} className={styles.row}>
                    <div className="min-w-0 flex-1">
                      <Link
                        className={`${styles.rowTitle} block truncate hover:underline`}
                        to={'/demos/' + item.slug}
                      >
                        {item.title || item.slug}
                      </Link>
                      <p className={`${styles.mono} ${styles.muted} mt-1`}>
                        {item.authorName || '（未知作者）'} · {formatAt(item.submittedAt)}
                      </p>
                    </div>
                    <Link className={styles.textLink} to="/admin/reviews">
                      去审核
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section id="approved-unpublished" className="mt-8">
            <h2 className="text-lg font-semibold text-[var(--ink-1)]">已通过待发布</h2>
            {data.approvedUnpublished.length === 0 ? (
              <p className="mt-2 text-sm text-[var(--ink-3)]">没有等待发布的作品。</p>
            ) : (
              <ul className={`${styles.rowList} mt-2`}>
                {data.approvedUnpublished.map((item) => (
                  <li key={item.slug} className={styles.row}>
                    <div className="min-w-0 flex-1">
                      <Link
                        className={`${styles.rowTitle} block truncate hover:underline`}
                        to={'/demos/' + item.slug}
                      >
                        {item.title || item.slug}
                      </Link>
                      <p className={`${styles.mono} ${styles.muted} mt-1`}>
                        {item.authorName || '（未知作者）'} · {formatAt(item.submittedAt)}
                      </p>
                    </div>
                    <Link className={styles.textLink} to="/admin/reviews">
                      去发布
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section id="proposals" className="mt-8">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-semibold text-[var(--ink-1)]">待处理提案</h2>
              {data.proposals.length > 0 ? (
                <span className={`${styles.mono} ${styles.muted}`}>已选 {selected.length} 条</span>
              ) : null}
            </div>
            {selected.length > 0 ? (
              <div className={`${admin.decisionBox} mt-2 flex flex-wrap items-center gap-2`}>
                <Button
                  type="button"
                  disabled={batch.isPending}
                  onClick={() => batch.mutate('approve')}
                >
                  批量通过
                </Button>
                <Button
                  type="button"
                  danger
                  disabled={batch.isPending}
                  onClick={() => batch.mutate('reject')}
                >
                  批量驳回
                </Button>
              </div>
            ) : null}
            {batchError ? (
              <p role="alert" className={`${styles.fieldError} mt-2`}>
                {batchError}
              </p>
            ) : null}
            {batchResults ? (
              <ul className="mt-2 list-none space-y-1 p-0 text-sm">
                {batchResults.map((result) => (
                  <li
                    key={result.id}
                    data-ok={result.ok}
                    className={result.ok ? admin.resultLine : admin.resultFailed}
                  >
                    提案 #{result.id}：{result.ok ? '已处理' : result.error}
                  </li>
                ))}
              </ul>
            ) : null}
            {data.proposals.length === 0 ? (
              <p className="mt-2 text-sm text-[var(--ink-3)]">没有待处理提案。</p>
            ) : (
              <ul className={`${styles.rowList} mt-2`}>
                {data.proposals.map((proposal) => (
                  // 复选框带着整段可见标签，与 .row 的横向 flex 相斥：这行保持上下堆叠，
                  // 只借 .rowList 的分隔线与行距（padding 取值与 .row 相同）。
                  <li key={proposal.id} className="border-b border-[var(--line-1)] px-4 py-3">
                    <Checkbox
                      label={'选择：' + (proposal.title || '提案 #' + proposal.id)}
                      checked={selected.includes(proposal.id)}
                      indeterminate={false}
                      disabled={batch.isPending}
                      onChange={(event) =>
                        setSelected((current) => {
                          setBatchResults(null);
                          return event.target.checked
                            ? [...current, proposal.id]
                            : current.filter((id) => id !== proposal.id);
                        })
                      }
                    />
                    <p className="mt-1">
                      <Link
                        className={`${styles.rowTitle} block truncate hover:underline`}
                        to={'/admin/proposals/' + proposal.id}
                      >
                        {proposal.title || '（没有标题）'}
                      </Link>
                    </p>
                    <p className={`${styles.mono} ${styles.muted} mt-1`}>
                      #{proposal.id} · {proposal.kind} · {proposal.source} ·{' '}
                      {formatAt(proposal.createdAt)}
                    </p>
                  </li>
                ))}
              </ul>
            )}
            <p className={`${styles.statHint} mt-2`}>
              提案可勾选后批量处理；失败行会单独给出原因。
            </p>
          </section>
        </>
      ) : null}
    </Page>
  );
}
