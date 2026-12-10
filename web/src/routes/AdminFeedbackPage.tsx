import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, Navigate } from 'react-router';
import { Button, EmptyState, ErrorState, Pagination, Skeleton, Textarea } from '@/components/ui';
import { ArchiveSheet } from '@/components/archive-sheet';
import { Page } from '@/components/layout/page';
import { listAdminFeedback, reviewEntity } from '@/api';
import { useAuth } from '@/features/auth/AuthContext';
import styles from './workspace-pages.module.css';

const PAGE_SIZE = 20;
/** 裁决说明上限与后端 `reviewFeedback` 同一组数字。 */
const REASON_MAX = 500;

function formatAt(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? '时间未知' : at.toLocaleString('zh-CN', { hour12: false });
}

/** decision → 裁决后的动作名；提示与按钮共用一份。 */
const DECISION_LABEL = {
  resolve: '标记为已处理',
  dismiss: '驳回',
} as const;

type FeedbackDecision = keyof typeof DECISION_LABEL;

/**
 * 反馈处理（#522）。
 *
 * 默认只看 `open`，按提交时间正序——先来先处理，与申诉列表同一口径。
 * 裁决走统一入口 `POST /admin/reviews/feedback/{id}`：resolve 落 `resolved`、dismiss 落
 * `dismissed`，回执由服务端写成站内通知。处理完的行会离开这张表：这里不是历史归档。
 */
export function AdminFeedbackPage() {
  const { me, isLoading } = useAuth();
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [reasons, setReasons] = useState<Record<number, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const list = useQuery({
    queryKey: ['admin', 'feedback', page],
    queryFn: async () => {
      const response = await listAdminFeedback({ status: 'open', page, pageSize: PAGE_SIZE });
      if (response.status === 403) throw new Error('没有反馈处理权限');
      if (response.status !== 200) throw new Error('反馈列表加载失败（' + response.status + '）');
      return response.data;
    },
    enabled: me !== null,
  });

  // 处置回调里要用「本页还剩几条」；它必须在 mutation 之前算好，
  // 否则提前 return 的那次渲染里 TDZ 会让回调抛错。
  const pageItemCount = list.data?.items.length ?? 0;

  const review = useMutation({
    mutationFn: async (input: { id: number; decision: FeedbackDecision }) => {
      const response = await reviewEntity('feedback', String(input.id), {
        decision: input.decision,
        reason: (reasons[input.id] || '').trim() || undefined,
      });
      if (response.status !== 200) {
        throw new Error(response.data.message || '裁决失败（' + response.status + '）');
      }
      return response.data;
    },
    onSuccess: (_result, input) => {
      setError(null);
      setNotice(
        '反馈 #' + input.id + ' 已' + DECISION_LABEL[input.decision] + '，提交人会收到站内通知。',
      );
      setReasons((current) => {
        const next = { ...current };
        delete next[input.id];
        return next;
      });
      // 处理掉本页最后一条时退回上一页，否则会停在一条已空的页上。
      if (pageItemCount === 1 && page > 1) setPage(page - 1);
      void queryClient.invalidateQueries({ queryKey: ['admin', 'feedback'] });
    },
    onError: (err) => {
      setNotice(null);
      setError(err instanceof Error ? err.message : '裁决失败');
      // 409「已经处理过了」说明列表过期；其余错误下顺带刷新也无害。
      void queryClient.invalidateQueries({ queryKey: ['admin', 'feedback'] });
    },
  });

  if (isLoading) return <Skeleton lines={4} />;
  if (me === null) return <Navigate to="/login?return_to=/admin/feedback" replace />;

  const data = list.data;
  const items = data?.items ?? [];
  const pageCount = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <Page
      title="反馈"
      eyebrow={
        <>
          <Link className={styles.textLink} to="/admin/inbox">
            管理
          </Link>{' '}
          · 反馈
        </>
      }
      description="站内反馈只列待处理（open），按提交时间正序。裁决结果由站内通知送达提交人。"
    >
      {notice ? (
        <p role="status" className={`${styles.banner} ${styles.bannerSuccess} mt-4`}>
          {notice}
        </p>
      ) : null}

      {error ? (
        <p role="alert" className={`${styles.fieldError} mt-3`}>
          {error}
        </p>
      ) : null}

      {list.isPending ? (
        <div className="mt-4">
          <Skeleton lines={3} />
        </div>
      ) : null}

      {list.isError ? (
        <div className="mt-4">
          <ErrorState
            title="反馈列表加载失败"
            description={list.error instanceof Error ? list.error.message : '请稍后重试。'}
            onRetry={() => void list.refetch()}
            retrying={list.isFetching}
          />
        </div>
      ) : null}

      {data && items.length === 0 ? (
        <div className="mt-4">
          <EmptyState title="没有待处理反馈" description="用户提交站内反馈后会出现在这里。" />
        </div>
      ) : null}

      <ul className="mt-4 list-none space-y-3 p-0">
        {items.map((item) => (
          <li key={item.id} data-feedback-id={item.id}>
            <ArchiveSheet ear="反馈" aside={'#' + item.id}>
              <p className="m-0 whitespace-pre-wrap text-sm leading-relaxed text-[var(--ink-1)]">
                {item.body}
              </p>
              <p className={`${styles.mono} ${styles.muted} mt-1`}>
                {item.authorName || '（已注销账号）'} · {formatAt(item.createdAt)}
              </p>

              <label className="mt-3 block text-sm">
                <span className="text-[var(--ink-3)]">
                  处理说明（可选，最多 500 字，会通知提交人）
                </span>
                <Textarea
                  className="mt-1"
                  rows={2}
                  maxLength={REASON_MAX}
                  value={reasons[item.id] || ''}
                  onChange={(event) =>
                    setReasons((current) => ({ ...current, [item.id]: event.target.value }))
                  }
                />
              </label>

              <div className="mt-2 flex flex-wrap gap-2">
                <Button
                  type="button"
                  disabled={review.isPending}
                  onClick={() => review.mutate({ id: item.id, decision: 'resolve' })}
                >
                  {DECISION_LABEL.resolve}
                </Button>
                <Button
                  type="button"
                  danger
                  disabled={review.isPending}
                  onClick={() => review.mutate({ id: item.id, decision: 'dismiss' })}
                >
                  {DECISION_LABEL.dismiss}
                </Button>
              </div>
            </ArchiveSheet>
          </li>
        ))}
      </ul>

      {data && items.length > 0 ? (
        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <span className={`${styles.mono} ${styles.muted}`}>共 {data.total} 条待处理反馈</span>
          <Pagination
            page={data.page}
            pageCount={pageCount}
            onPageChange={setPage}
            disabled={list.isFetching}
          />
        </div>
      ) : null}
    </Page>
  );
}
