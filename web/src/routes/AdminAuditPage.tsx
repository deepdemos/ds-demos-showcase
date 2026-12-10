import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router';
import {
  listAdminAudit,
  type AuditEntityTypeOption,
  type AuditLogItem,
  type AuditLogList,
} from '@/api';
import { pages } from '@/app/routes';
import { Page, PageSection } from '@/components/layout/page';
import {
  Button,
  EmptyState,
  ErrorState,
  Input,
  Pagination,
  Select,
  Skeleton,
} from '@/components/ui';
import { useAuth } from '@/features/auth/AuthContext';

const PAGE_SIZE = 50;
const REASON_MAX_LENGTH = 500;

interface AuditFilters {
  entityType: string;
  entityId: string;
  action: string;
  reason: string;
}

const EMPTY_FILTERS: AuditFilters = { entityType: '', entityId: '', action: '', reason: '' };

class AuditApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function messageFromBody(status: number, data: unknown, fallback: string): string {
  if (status === 401) return '登录已过期，请重新登录';
  if (status === 403) return '没有审计查看权限（audit.read 仅授予管理员）';
  if (status >= 500) return '服务暂时不可用，请稍后重试';
  if (typeof data === 'object' && data !== null && 'message' in data) {
    const msg = (data as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.trim() !== '') return msg;
  }
  return fallback;
}

function entityLabel(item: AuditLogItem, entityTypes: readonly AuditEntityTypeOption[]): string {
  const type = entityTypes.find((entry) => entry.key === item.entityType);
  return `${type?.description || item.entityType} #${item.entityId}`;
}

function hasExistingDetailRoute(template: string): boolean {
  // route_template 用 {id}，页面清单用 :id；只给真实存在的详情页拼链接，
  // 其余实体显示纯文本，避免把审计页变成一堆 404（brief 的深链默认口径）。
  const path = template.replace('{id}', ':id');
  return pages.some((page) => page.path === path);
}

function entityHref(
  item: AuditLogItem,
  entityTypes: readonly AuditEntityTypeOption[],
): string | null {
  const type = entityTypes.find((entry) => entry.key === item.entityType);
  if (!type?.routeTemplate || !hasExistingDetailRoute(type.routeTemplate)) return null;
  return type.routeTemplate.replace('{id}', encodeURIComponent(String(item.entityId)));
}

function actorLabel(item: AuditLogItem): string {
  if (item.actorType === 'system') return '系统';
  if (item.actorName) return item.actorName;
  if (item.actorId !== null) return `账号 #${item.actorId}`;
  return `角色 ${item.actorRole}`;
}

function actionLabel(item: AuditLogItem, actions: AuditLogList['actions']): string {
  const action = actions.find((entry) => entry.key === item.action);
  return action?.description || item.action;
}

/**
 * 审计日志（#429 / GOV-017 ~ GOV-019）：
 * 只读列表 + 四个筛选项。人员与时间只作为列展示，不做人员下拉或时间范围控件。
 * 对象类型 / 动作下拉的选项全部来自响应里的 `entityTypes` / `actions`，不写死白名单。
 */
export function AdminAuditPage() {
  const { me, isLoading } = useAuth();
  const [draft, setDraft] = useState<AuditFilters>(EMPTY_FILTERS);
  const [filters, setFilters] = useState<AuditFilters>(EMPTY_FILTERS);
  const [page, setPage] = useState(1);
  const [formError, setFormError] = useState<string | null>(null);

  const audit = useQuery({
    queryKey: ['admin', 'audit', filters, page],
    queryFn: async (): Promise<AuditLogList> => {
      let response: Awaited<ReturnType<typeof listAdminAudit>>;
      try {
        response = await listAdminAudit({
          entityType: filters.entityType || undefined,
          entityId: filters.entityId ? Number(filters.entityId) : undefined,
          action: filters.action || undefined,
          reason: filters.reason || undefined,
          page,
          pageSize: PAGE_SIZE,
        });
      } catch {
        throw new AuditApiError(0, '网络异常或服务响应无法解析，请稍后重试');
      }
      if (response.status !== 200) {
        throw new AuditApiError(
          response.status,
          messageFromBody(response.status, response.data, `审计列表加载失败（${response.status}）`),
        );
      }
      return response.data;
    },
    enabled: me !== null,
  });

  if (isLoading) return <Skeleton lines={4} />;
  if (me === null) return <Navigate to="/login?return_to=/admin/audit" replace />;

  const actions = audit.data?.actions ?? [];
  const entityTypes = audit.data?.entityTypes ?? [];
  const items = audit.data?.items ?? [];

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const entityId = draft.entityId.trim();
    const parsed = entityId === '' ? 0 : Number(entityId);
    // 超过 2^53-1 的 id 在 JS 里已经没有精度：发过去会静默筛错行，所以挡在提交前。
    if (
      entityId !== '' &&
      (!/^\d+$/.test(entityId) || !Number.isSafeInteger(parsed) || parsed < 1)
    ) {
      setFormError('对象 ID 必须是正整数，且不超过 9007199254740991');
      return;
    }
    setFormError(null);
    // 归一化去掉前导零：'0012' 与 '12' 是同一次查询，否则 queryKey 会裂成两份缓存。
    setFilters({ ...draft, entityId: entityId === '' ? '' : String(parsed) });
    setPage(1);
  };

  const reset = () => {
    setDraft(EMPTY_FILTERS);
    setFilters(EMPTY_FILTERS);
    setPage(1);
    setFormError(null);
  };

  const entityOptions = [
    { value: '', label: '全部对象类型' },
    ...entityTypes
      .filter((entry) => entry.isActive)
      .map((entry) => ({ value: entry.key, label: entry.description })),
  ];
  const actionOptions = [
    { value: '', label: '全部动作' },
    ...actions
      .filter((entry) => entry.isActive)
      .map((entry) => ({ value: entry.key, label: entry.description })),
  ];

  return (
    <Page
      title="审计日志"
      eyebrow={
        <>
          <Link className="underline" to="/admin/inbox">
            管理
          </Link>{' '}
          · 审计
        </>
      }
      description="只读。筛选对象类型 / 对象 ID / 动作 / reason 关键词；人员与时间只作为列展示。"
    >
      {audit.isError ? (
        <div className="mt-4">
          <ErrorState
            title={
              audit.error instanceof AuditApiError && audit.error.status === 403
                ? '没有审计查看权限'
                : '审计列表加载失败'
            }
            description={audit.error instanceof Error ? audit.error.message : '请稍后重试。'}
            onRetry={() => void audit.refetch()}
            retrying={audit.isFetching}
          />
        </div>
      ) : (
        <>
          <PageSection title="筛选">
            <form className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" onSubmit={onSubmit}>
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-gray-600">对象类型</span>
                <Select
                  value={draft.entityType}
                  options={entityOptions}
                  onChange={(value) => setDraft((current) => ({ ...current, entityType: value }))}
                />
              </label>
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-gray-600">对象 ID</span>
                <Input
                  fullWidth
                  type="text"
                  inputMode="numeric"
                  value={draft.entityId}
                  placeholder="按对象主键精确筛选"
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, entityId: event.target.value }))
                  }
                />
              </label>
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-gray-600">动作</span>
                <Select
                  value={draft.action}
                  options={actionOptions}
                  onChange={(value) => setDraft((current) => ({ ...current, action: value }))}
                />
              </label>
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-gray-600">reason 关键词</span>
                <Input
                  fullWidth
                  maxLength={REASON_MAX_LENGTH}
                  value={draft.reason}
                  placeholder="按原因包含匹配"
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, reason: event.target.value }))
                  }
                />
              </label>
              <div className="flex flex-wrap items-center gap-2 sm:col-span-2 lg:col-span-4">
                <Button type="submit" disabled={audit.isFetching}>
                  筛选
                </Button>
                <Button type="button" onClick={reset} disabled={audit.isFetching}>
                  重置
                </Button>
                {formError ? (
                  <span role="alert" className="text-sm text-red-600">
                    {formError}
                  </span>
                ) : null}
              </div>
            </form>
          </PageSection>

          <PageSection
            title="记录"
            description={
              audit.data ? `共 ${audit.data.total} 条（第 ${audit.data.page} 页）` : undefined
            }
          >
            {audit.isPending ? <Skeleton lines={4} /> : null}
            {audit.data && items.length === 0 ? (
              <EmptyState
                title="没有匹配的审计记录"
                description="调整对象类型、动作或 reason 关键词后再试。"
              />
            ) : null}
            {items.length > 0 ? (
              <div className="overflow-x-auto rounded-lg border border-gray-200">
                <table className="w-full min-w-[52rem] border-collapse text-left text-sm">
                  <thead className="bg-gray-50 text-xs text-gray-500">
                    <tr>
                      <th className="px-3 py-2 font-medium">时间</th>
                      <th className="px-3 py-2 font-medium">操作者</th>
                      <th className="px-3 py-2 font-medium">动作</th>
                      <th className="px-3 py-2 font-medium">对象</th>
                      <th className="px-3 py-2 font-medium">原因</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((item) => {
                      const href = entityHref(item, entityTypes);
                      const label = entityLabel(item, entityTypes);
                      return (
                        <tr
                          key={item.id}
                          data-audit-id={item.id}
                          className="border-t border-gray-100"
                        >
                          <td className="whitespace-nowrap px-3 py-2 align-top text-gray-600">
                            <time dateTime={item.createdAt}>
                              {new Date(item.createdAt).toLocaleString('zh-CN', { hour12: false })}
                            </time>
                          </td>
                          <td className="px-3 py-2 align-top">
                            <div>{actorLabel(item)}</div>
                            <div className="text-xs text-gray-500">{item.actorRole}</div>
                          </td>
                          <td className="px-3 py-2 align-top">{actionLabel(item, actions)}</td>
                          <td className="px-3 py-2 align-top">
                            {href ? (
                              <Link className="underline" to={href}>
                                {label}
                              </Link>
                            ) : (
                              <span>{label}</span>
                            )}
                          </td>
                          <td className="px-3 py-2 align-top">{item.reason || '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : null}
            {audit.data ? (
              <Pagination
                page={page}
                pageCount={Math.max(1, Math.ceil(audit.data.total / PAGE_SIZE))}
                onPageChange={setPage}
                disabled={audit.isFetching}
              />
            ) : null}
          </PageSection>
        </>
      )}
    </Page>
  );
}
