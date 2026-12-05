import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';

import { listAdminModels, type AdminModelRow, type Model } from '@/api';
import { Button, EmptyState, ErrorState, Pagination, Select, Skeleton } from '@/components/ui';
import {
  isModelDelisted,
  MODEL_STATUSES,
  MODEL_STATUS_LABEL,
  PROFILE_COMPLETENESS_LABEL,
  profileCompleteness,
  type ProfileCompleteness,
} from '@/features/models/profile-completeness';
import wsStyles from '@/routes/workspace-pages.module.css';
import adminStyles from '@/routes/admin-pages.module.css';
import { ModelConfirmation } from './model-confirmation';
import { ModelDelistPanel, ModelRestoreButton } from './model-delist';
import { ModelMergePanel, ModelUnmergeButton } from './model-merge';

export const ADMIN_MODEL_PAGE_SIZE = 20;

export type AdminModelStatusFilter = '' | Model['status'];

/** 标签 → 徽章色调，按「下一步谁来动」定色；两张纯查表，不写字段比较。 */
type BadgeTone = 'success' | 'warn' | 'danger' | 'info' | 'neutral';

const STATUS_TONE: Record<Model['status'], BadgeTone> = {
  active: 'info',
  candidate: 'warn',
  unverified: 'info',
  deprecated: 'neutral',
};

const COMPLETENESS_TONE: Record<ProfileCompleteness, BadgeTone> = {
  complete: 'success',
  partial: 'warn',
  missing: 'warn',
};

const BADGE_CLASS: Record<BadgeTone, string> = {
  success: `${wsStyles.badge} ${wsStyles.badgeSuccess}`,
  warn: `${wsStyles.badge} ${wsStyles.badgeWarn}`,
  danger: `${wsStyles.badge} ${wsStyles.badgeDanger}`,
  info: `${wsStyles.badge} ${wsStyles.badgeInfo}`,
  neutral: `${wsStyles.badge} ${wsStyles.badgeNeutral}`,
};

const STATUS_OPTIONS = [
  { value: '', label: '全部状态' },
  ...MODEL_STATUSES.map((value) => ({ value, label: MODEL_STATUS_LABEL[value] })),
];

class AdminModelsAccessError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** 读一次管理端模型列表（status 为空 = 不筛选）。筛选与「整份列表」两处共用这一个入口。 */
async function fetchAdminModels(status: AdminModelStatusFilter): Promise<AdminModelRow[]> {
  const res = await listAdminModels(status === '' ? undefined : { status });
  if (res.status === 200) return res.data.items;
  if (res.status === 401) throw new AdminModelsAccessError(401, '请先登录');
  if (res.status === 403) throw new AdminModelsAccessError(403, '没有模型管理权限');
  throw new Error('模型列表加载失败（HTTP ' + res.status + '）');
}

export interface ModelListProps {
  status: AdminModelStatusFilter;
  page: number;
  onStatusChange: (next: AdminModelStatusFilter) => void;
  onPageChange: (next: number) => void;
  /**
   * 是否显示治理动作（确认 / 合并 / 撤销合并）。三者共用 `model.govern`：
   * 能不能动这一行由服务端判，这里只决定入口出不出现——没有这把键的人看不到按钮，
   * 而不是点了才被拒。
   */
  canGovern?: boolean;
}

/**
 * 管理端模型列表（#596）。
 *
 * 列出全部状态的模型，展示名称与 slug、厂商、状态、档案完整度徽章与已下架标记。
 * 筛选与分页状态由父页面写入 URL，本组件只消费 props 与回调。
 */
export function ModelList({
  status,
  page,
  onStatusChange,
  onPageChange,
  canGovern,
}: ModelListProps) {
  const [candidateSlug, setCandidateSlug] = useState<string | null>(null);
  const [confirmedName, setConfirmedName] = useState<string | null>(null);
  const [mergeSlug, setMergeSlug] = useState<string | null>(null);
  const [mergedName, setMergedName] = useState<string | null>(null);
  const [delistSlug, setDelistSlug] = useState<string | null>(null);
  const [governNotice, setGovernNotice] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ['admin', 'models', 'list', status],
    queryFn: () => fetchAdminModels(status),
    retry: false,
  });

  // 合并的归宿候选必须是**整份模型列表**，不是当前筛选后的那份：状态筛选是服务端做的，
  // 只拿本页的 items 会让「筛选到候选」时只能合并到候选（设计文档 §4.7.2 说的是从
  // 整个列表里挑）。面板打开时才查，平时不多一次请求；status 为空时两处共用同一个键。
  const candidateRows = useQuery({
    queryKey: ['admin', 'models', 'list', ''],
    queryFn: () => fetchAdminModels(''),
    enabled: mergeSlug !== null,
    retry: false,
  });

  const items = query.data ?? [];
  const pageCount = Math.max(1, Math.ceil(items.length / ADMIN_MODEL_PAGE_SIZE));
  const current = Math.min(Math.max(1, page), pageCount);
  const visible = items.slice(
    (current - 1) * ADMIN_MODEL_PAGE_SIZE,
    current * ADMIN_MODEL_PAGE_SIZE,
  );

  const accessError = query.error instanceof AdminModelsAccessError ? query.error : null;
  const showPending = query.isPending;
  const showAccessError = !showPending && query.isError && accessError !== null;
  const showGenericError = !showPending && query.isError && accessError === null;
  const showEmpty =
    !showPending && !query.isError && query.data !== undefined && items.length === 0;
  const showList = !showPending && !query.isError && visible.length > 0;

  return (
    <section className={wsStyles.panel}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-medium text-[var(--ink-1)]">模型列表</h2>
          <p className="mt-0.5 text-xs text-[var(--ink-4)]">
            全部状态的站内模型，含厂商、状态、档案完整度与已下架标记。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label
            htmlFor="admin-model-status"
            className="shrink-0 whitespace-nowrap text-sm text-[var(--ink-2)]"
          >
            状态
          </label>
          <Select
            id="admin-model-status"
            value={status}
            options={STATUS_OPTIONS}
            fullWidth={false}
            onChange={(value) => onStatusChange(value as AdminModelStatusFilter)}
          />
        </div>
      </div>

      {confirmedName && <p role="status">已确认模型 {confirmedName}</p>}
      {mergedName && <p role="status">已合并模型 {mergedName}</p>}
      {governNotice && <p role="status">{governNotice}</p>}

      {showPending ? (
        <div className="mt-4">
          <Skeleton lines={5} />
        </div>
      ) : null}

      {showAccessError ? (
        <div className="mt-4">
          <EmptyState
            title={accessError.status === 401 ? '请先登录' : '没有查看权限'}
            description={
              accessError.status === 401
                ? '模型列表是管理端功能，需要先登录。'
                : '当前账号缺少模型管理权限，无法读取管理端模型列表。'
            }
          />
        </div>
      ) : null}

      {showGenericError ? (
        <div className="mt-4">
          <ErrorState
            title="模型列表加载失败"
            description={query.error instanceof Error ? query.error.message : '请稍后重试。'}
            onRetry={() => void query.refetch()}
            retrying={query.isFetching}
          />
        </div>
      ) : null}

      {showEmpty ? (
        <div className="mt-4">
          <EmptyState
            title="暂无模型"
            description={
              status === ''
                ? '还没有登记任何模型，可从上方导入或下方手动新建。'
                : '当前状态下没有模型。'
            }
          />
        </div>
      ) : null}

      {showList ? (
        <>
          {/* 负外边距把行列表贴到面板边：行内 16px 内距与面板留白对齐，保持队列密度。 */}
          <ul className={`${wsStyles.rowList} mt-4 -mx-4`}>
            {visible.map((row) => {
              const { model, specs } = row;
              const completeness = profileCompleteness(specs);
              const delisted = isModelDelisted(model);
              const confirmable =
                canGovern && model.status === 'candidate' && model.resolution === 'exact';
              const expanded = confirmable && candidateSlug === model.slug;
              // 合并的源可以是任何「没退役」的模型（候选也能被合并掉）；
              // 已经合并过的那一行给的是「撤销合并」，两个入口不会同时出现。
              const mergeable = canGovern && model.status !== 'deprecated';
              const mergeOpen = mergeable && mergeSlug === model.slug;
              const unmergeable =
                canGovern && model.status === 'deprecated' && model.mergedIntoSlug !== '';
              // 下架 = 置已退役且清空归宿；已合并的行不给它（要改回来走撤销合并）。
              // 重新上架只给「已下架」（已退役且没有归宿），已合并的行两个都不给。
              const delistable = canGovern && model.status !== 'deprecated';
              const delistOpen = delistable && delistSlug === model.slug;
              const restorable = canGovern && delisted;
              return (
                <li key={model.slug} className={`${wsStyles.row} flex-wrap justify-between`}>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        className={`${wsStyles.rowTitle} hover:underline`}
                        to={'/models/' + model.slug}
                      >
                        {model.name}
                      </Link>
                      <span className={`${wsStyles.mono} ${wsStyles.muted}`}>{model.slug}</span>
                    </div>
                    <p className={`${adminStyles.modelRowMeta} mt-0.5`}>
                      {model.vendor || '厂商未标注'}
                      {model.status === 'deprecated' && model.mergedIntoSlug ? (
                        <>
                          {' · 已合并到 '}
                          <Link className="underline" to={'/models/' + model.mergedIntoSlug}>
                            {model.mergedIntoSlug}
                          </Link>
                        </>
                      ) : null}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      data-tone={STATUS_TONE[model.status]}
                      className={BADGE_CLASS[STATUS_TONE[model.status]]}
                    >
                      {MODEL_STATUS_LABEL[model.status]}
                    </span>
                    <span
                      data-tone={COMPLETENESS_TONE[completeness]}
                      className={BADGE_CLASS[COMPLETENESS_TONE[completeness]]}
                    >
                      {PROFILE_COMPLETENESS_LABEL[completeness]}
                    </span>
                    {delisted ? (
                      <span
                        data-tone="neutral"
                        className={`${wsStyles.badge} ${wsStyles.badgeNeutral}`}
                      >
                        已下架
                      </span>
                    ) : null}
                    {confirmable && (
                      <Button
                        aria-expanded={expanded}
                        onClick={() => setCandidateSlug(expanded ? null : model.slug)}
                      >
                        {expanded ? '关闭确认' : '确认候选'}
                      </Button>
                    )}
                    {mergeable && (
                      <Button
                        aria-expanded={mergeOpen}
                        onClick={() => setMergeSlug(mergeOpen ? null : model.slug)}
                      >
                        {mergeOpen ? '关闭合并' : '合并到…'}
                      </Button>
                    )}
                    {unmergeable && (
                      <ModelUnmergeButton
                        row={row}
                        onDone={() => {
                          setMergeSlug(null);
                          setMergedName(null);
                        }}
                      />
                    )}
                    {delistable && (
                      <Button
                        aria-expanded={delistOpen}
                        onClick={() => setDelistSlug(delistOpen ? null : model.slug)}
                      >
                        {delistOpen ? '关闭下架' : '下架'}
                      </Button>
                    )}
                    {restorable && (
                      <ModelRestoreButton
                        row={row}
                        onRestored={() => setGovernNotice('已重新上架 ' + model.name)}
                      />
                    )}
                  </div>
                  {expanded && (
                    <div className="w-full">
                      <ModelConfirmation
                        row={row}
                        onConfirmed={() => {
                          setCandidateSlug(null);
                          setConfirmedName(model.name);
                        }}
                      />
                    </div>
                  )}
                  {mergeOpen && (
                    <div className="w-full">
                      <ModelMergePanel
                        row={row}
                        candidates={candidateRows.data ?? items}
                        onDone={() => {
                          setMergeSlug(null);
                          setMergedName(model.name);
                        }}
                        onCancel={() => setMergeSlug(null)}
                      />
                    </div>
                  )}
                  {delistOpen && (
                    <div className="w-full">
                      <ModelDelistPanel
                        row={row}
                        onDone={() => {
                          setDelistSlug(null);
                          setGovernNotice('已下架 ' + model.name);
                        }}
                        onCancel={() => setDelistSlug(null)}
                      />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <span className="text-xs text-[var(--ink-4)]">共 {items.length} 个模型</span>
            <Pagination
              page={current}
              pageCount={pageCount}
              onPageChange={onPageChange}
              disabled={query.isFetching}
            />
          </div>
        </>
      ) : null}
    </section>
  );
}
