import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Navigate, useParams } from 'react-router';
import {
  listAdminSettings,
  updateAdminSettings,
  type AdminSettingsList,
  type SiteSettingItem,
  type UpdateAdminSettingsRequest,
} from '@/api';
import { Page, PageSection } from '@/components/layout/page';
import {
  Button,
  Checkbox,
  EmptyState,
  ErrorState,
  Input,
  Skeleton,
  Textarea,
} from '@/components/ui';
import { useAuth } from '@/features/auth/AuthContext';

type DraftValue = boolean | string;

class SettingsApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function messageFromBody(status: number, data: unknown, fallback: string): string {
  if (status === 401) return '登录已过期，请重新登录';
  if (status === 403) return '没有站点参数修改权限，仅可查看当前配置';
  if (status >= 500) return '服务暂时不可用，请稍后重试';
  if (typeof data === 'object' && data !== null && 'message' in data) {
    const msg = (data as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.trim() !== '') return msg;
  }
  return fallback;
}

function toDraftValue(item: SiteSettingItem): DraftValue {
  if (item.valueType === 'boolean') return Boolean(item.value);
  if (item.valueType === 'number') return String(item.value ?? '');
  if (item.valueType === 'string') return typeof item.value === 'string' ? item.value : '';
  return JSON.stringify(item.value ?? {}, null, 2);
}

function formatDisplayValue(value: unknown): string {
  if (typeof value === 'boolean') return value ? '开启 (true)' : '关闭 (false)';
  if (typeof value === 'number' || typeof value === 'string') return String(value);
  return JSON.stringify(value);
}

function parseDraftValue(
  item: SiteSettingItem,
  draft: DraftValue,
): { ok: true; value: unknown } | { ok: false; error: string } {
  if (item.valueType === 'boolean') {
    return { ok: true, value: Boolean(draft) };
  }
  if (item.valueType === 'number') {
    const text = String(draft).trim();
    if (text === '') return { ok: false, error: `${item.key} 必须填写数字` };
    const parsed = Number(text);
    if (!Number.isFinite(parsed)) return { ok: false, error: `${item.key} 不是合法数字` };
    return { ok: true, value: parsed };
  }
  if (item.valueType === 'string') {
    return { ok: true, value: String(draft) };
  }
  try {
    const parsed: unknown = JSON.parse(String(draft));
    if (parsed === null || typeof parsed !== 'object') {
      return { ok: false, error: `${item.key} 必须是 JSON 对象或数组` };
    }
    return { ok: true, value: parsed };
  } catch {
    return { ok: false, error: `${item.key} 不是合法 JSON` };
  }
}

function valuesEqual(item: SiteSettingItem, current: unknown, next: unknown): boolean {
  if (item.valueType === 'json') {
    return JSON.stringify(current) === JSON.stringify(next);
  }
  return current === next;
}

const UPLOAD_SETTING_HINTS: Record<string, string> = {
  'demo.upload_package_mib':
    '生效范围：仅影响之后发起的投稿与换包请求，不回写历史作品。生效时机：保存成功后，新请求开始时读取；已在处理的请求沿用发起时的上限。实际生效值取本站点值与部署上限（UPLOAD_MAX_PACKAGE_MIB）中的较小值，站点值只能收紧不能突破；未覆盖时用默认值再与部署上限取小，必须是正整数（MiB）。',
  'demo.upload_extracted_mib':
    '生效范围：仅影响之后发起的投稿与换包请求，不回写历史作品。生效时机：保存成功后，新请求开始时读取；已在处理的请求沿用发起时的上限。实际生效值取本站点值与解压安全硬上限中的较小值，站点值只能收紧不能突破；未覆盖时用默认值再与安全硬上限取小，必须是正整数（MiB）。',
};

function matchesDeepLink(item: SiteSettingItem, target: string | undefined): boolean {
  if (!target) return false;
  if (item.key === target) return true;
  if (item.id !== null && item.id !== undefined && String(item.id) === target) return true;
  return false;
}

/**
 * 站点参数管理（#430）：
 * 按服务端 `setting_keys` 动态渲染；任何登录用户可读取，提交时由服务端校验 `setting.write`。
 * 支持审计深链 `/admin/settings/:id`（接受文本 key 或 `site_settings.id`），打开时滚动并高亮目标行。
 */
export function AdminSettingsPage() {
  const { me, isLoading } = useAuth();
  const { id: targetParam } = useParams();
  const queryClient = useQueryClient();
  const [drafts, setDrafts] = useState<Record<string, DraftValue>>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const rowRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const settingsQuery = useQuery({
    queryKey: ['admin', 'settings'],
    queryFn: async (): Promise<AdminSettingsList> => {
      let response: Awaited<ReturnType<typeof listAdminSettings>>;
      try {
        response = await listAdminSettings();
      } catch {
        throw new SettingsApiError(0, '网络异常或服务响应无法解析，请稍后重试');
      }
      if (response.status !== 200) {
        throw new SettingsApiError(
          response.status,
          messageFromBody(response.status, response.data, `站点参数加载失败（${response.status}）`),
        );
      }
      return response.data;
    },
    enabled: me !== null,
  });

  const items = settingsQuery.data?.items ?? [];

  const dirtyKeys = items
    .filter((item) => {
      if (!(item.key in drafts)) return false;
      const parsed = parseDraftValue(item, drafts[item.key]);
      if (!parsed.ok) return true;
      return !valuesEqual(item, item.value, parsed.value);
    })
    .map((item) => item.key);

  const dirty = dirtyKeys.length > 0;

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  const highlightedKey = items.find((item) => matchesDeepLink(item, targetParam))?.key;

  useEffect(() => {
    if (!highlightedKey) return;
    const el = rowRefs.current[highlightedKey];
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'center' });
    }
  }, [highlightedKey]);

  const saveMutation = useMutation({
    mutationFn: async (payload: UpdateAdminSettingsRequest): Promise<AdminSettingsList> => {
      let response: Awaited<ReturnType<typeof updateAdminSettings>>;
      try {
        response = await updateAdminSettings(payload);
      } catch {
        throw new SettingsApiError(0, '网络异常或服务响应无法解析，请稍后重试');
      }
      if (response.status !== 200) {
        throw new SettingsApiError(
          response.status,
          messageFromBody(response.status, response.data, `保存站点参数失败（${response.status}）`),
        );
      }
      return response.data;
    },
    onMutate: () => {
      setSaveError(null);
      setSavedNotice(false);
    },
    onSuccess: (data) => {
      setDrafts({});
      setSaveError(null);
      setSavedNotice(true);
      queryClient.setQueryData(['admin', 'settings'], data);
    },
    onError: (err) => {
      setSavedNotice(false);
      setSaveError(err instanceof SettingsApiError ? err.message : '保存站点参数失败，请稍后重试');
    },
  });

  if (isLoading) {
    return (
      <Page title="站点参数" description="按参数注册表读取和更新运营开关与容量上限。">
        <div className="mt-6">
          <Skeleton lines={6} />
        </div>
      </Page>
    );
  }

  if (me === null) {
    const target = targetParam
      ? `/admin/settings/${encodeURIComponent(targetParam)}`
      : '/admin/settings';
    return <Navigate to={`/login?return_to=${encodeURIComponent(target)}`} replace />;
  }

  function updateField(key: string, value: DraftValue) {
    setSavedNotice(false);
    setSaveError(null);
    setDrafts((prev) => ({ ...prev, [key]: value }));
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaveError(null);
    setSavedNotice(false);

    const payload: UpdateAdminSettingsRequest = {};
    for (const item of items) {
      if (!(item.key in drafts)) continue;
      const parsed = parseDraftValue(item, drafts[item.key]);
      if (!parsed.ok) {
        setSaveError(parsed.error);
        return;
      }
      if (!valuesEqual(item, item.value, parsed.value)) {
        payload[item.key] = parsed.value;
      }
    }

    if (Object.keys(payload).length === 0) {
      setSaveError('当前没有未保存的修改');
      return;
    }

    saveMutation.mutate(payload);
  }

  return (
    <Page title="站点参数" description="按参数注册表动态展示；修改仅影响后续行为，不回写历史数据。">
      <PageSection title="参数列表">
        {settingsQuery.isPending ? (
          <Skeleton lines={6} />
        ) : settingsQuery.isError ? (
          <ErrorState
            title="无法加载站点参数"
            description={
              settingsQuery.error instanceof SettingsApiError
                ? settingsQuery.error.message
                : '站点参数加载失败，请稍后重试'
            }
            onRetry={() => void settingsQuery.refetch()}
          />
        ) : items.length === 0 ? (
          <EmptyState
            title="暂无可配置的站点参数"
            description="参数注册表中没有启用中的站点参数。"
          />
        ) : (
          <form className="flex flex-col gap-4" onSubmit={handleSubmit}>
            <div className="divide-y divide-gray-200 border-y border-gray-200">
              {items.map((item) => {
                const draftVal = item.key in drafts ? drafts[item.key] : toDraftValue(item);
                const isHighlighted = item.key === highlightedKey;
                return (
                  <div
                    key={item.key}
                    ref={(node) => {
                      rowRefs.current[item.key] = node;
                    }}
                    data-setting-key={item.key}
                    data-highlighted={isHighlighted ? 'true' : undefined}
                    className={
                      'flex flex-col gap-2 py-4 sm:flex-row sm:items-start sm:justify-between' +
                      (isHighlighted ? ' bg-gray-100 px-3' : '')
                    }
                  >
                    <div className="min-w-0 flex-1 pr-4">
                      <div className="flex flex-wrap items-center gap-2">
                        <code className="text-sm font-medium text-gray-900">{item.key}</code>
                        <span className="text-xs text-gray-500">
                          {item.isOverridden ? '已覆盖' : '默认值'}
                        </span>
                      </div>
                      <p className="m-0 mt-1 text-sm text-gray-700">{item.description}</p>
                      {item.key in UPLOAD_SETTING_HINTS ? (
                        <p className="m-0 mt-1 text-xs text-gray-600">
                          {UPLOAD_SETTING_HINTS[item.key]}
                        </p>
                      ) : null}
                      <p className="m-0 mt-1 text-xs text-gray-500">
                        当前值：{formatDisplayValue(item.value)} · 默认值：
                        {formatDisplayValue(item.defaultValue)}
                      </p>
                    </div>

                    <div className="w-full shrink-0 sm:w-64">
                      {item.valueType === 'boolean' ? (
                        <Checkbox
                          label={draftVal ? '已开启' : '已关闭'}
                          checked={Boolean(draftVal)}
                          indeterminate={false}
                          onChange={(event) => updateField(item.key, event.target.checked)}
                        />
                      ) : item.valueType === 'number' ? (
                        <Input
                          fullWidth
                          type="number"
                          aria-label={item.key}
                          value={String(draftVal)}
                          onChange={(event) => updateField(item.key, event.target.value)}
                        />
                      ) : item.valueType === 'string' ? (
                        <Input
                          fullWidth
                          aria-label={item.key}
                          value={String(draftVal)}
                          onChange={(event) => updateField(item.key, event.target.value)}
                        />
                      ) : (
                        <Textarea
                          rows={3}
                          aria-label={item.key}
                          value={String(draftVal)}
                          onChange={(event) => updateField(item.key, event.target.value)}
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {saveError ? (
              <p className="m-0 text-sm text-red-700" role="alert">
                {saveError}
              </p>
            ) : null}

            {savedNotice ? (
              <p className="m-0 text-sm text-green-700" role="status">
                已保存；变更只影响后续请求，不会回写历史数据。
              </p>
            ) : null}

            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" primary disabled={!dirty || saveMutation.isPending}>
                {saveMutation.isPending ? '保存中…' : '保存修改'}
              </Button>
              <Button
                type="button"
                disabled={!dirty || saveMutation.isPending}
                onClick={() => {
                  setDrafts({});
                  setSaveError(null);
                  setSavedNotice(false);
                }}
              >
                撤销未保存修改
              </Button>
              {dirty ? (
                <span className="text-xs text-gray-500">已修改 {dirtyKeys.length} 项</span>
              ) : null}
            </div>
          </form>
        )}
      </PageSection>
    </Page>
  );
}
