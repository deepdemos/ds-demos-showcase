import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router';
import { getMyPreferences, updateMyPreferences, type UserPreferences } from '@/api';
import { Page } from '@/components/layout/page';
import { Button, Checkbox, ErrorState, Input, Skeleton } from '@/components/ui';
import { useAuth } from '@/features/auth/AuthContext';
import {
  HISTORY_LIMIT_DEFAULT,
  HISTORY_LIMIT_MAX,
  HISTORY_LIMIT_MIN,
  readLimit,
  writeLimit,
} from '@/features/history/local-history';
import { returnToParam } from '@/lib/return-to';

const KEY_HISTORY_RECORD = 'history.record';
const KEY_COLLECTION_PUBLIC = 'collection.public_default';

interface AccountPreferenceState {
  historyRecord: boolean;
  collectionPublicDefault: boolean;
}

function parseAccountPreferences(raw: UserPreferences): AccountPreferenceState {
  return {
    historyRecord: typeof raw[KEY_HISTORY_RECORD] === 'boolean' ? raw[KEY_HISTORY_RECORD] : true,
    collectionPublicDefault:
      typeof raw[KEY_COLLECTION_PUBLIC] === 'boolean' ? raw[KEY_COLLECTION_PUBLIC] : false,
  };
}

async function fetchAccountPreferences(): Promise<AccountPreferenceState> {
  const response = await getMyPreferences();
  if (response.status === 401) {
    throw new Error('登录已过期，请重新登录');
  }
  if (response.status !== 200) {
    throw new Error('偏好设置加载失败（' + response.status + '）');
  }
  return parseAccountPreferences(response.data);
}

/**
 * 用户偏好页（#431）：
 * - 账号偏好（history.record / collection.public_default）走 GET/PUT /api/v1/me/preferences；
 * - 本机历史保留条数只存在本机 localStorage（HIST-006），不进服务端偏好接口。
 */
export function PreferencesPage() {
  const { me, isLoading: authLoading } = useAuth();
  const queryClient = useQueryClient();

  const [draft, setDraft] = useState<Partial<AccountPreferenceState>>({});
  const [accountMessage, setAccountMessage] = useState<string | null>(null);
  const [accountError, setAccountError] = useState<string | null>(null);

  const [limitInput, setLimitInput] = useState<string>(() => String(readLimit()));
  const [localMessage, setLocalMessage] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const prefs = useQuery({
    queryKey: ['me', 'preferences'],
    queryFn: fetchAccountPreferences,
    enabled: me !== null,
  });

  const saveAccount = useMutation({
    mutationFn: async (patch: UserPreferences) => {
      const response = await updateMyPreferences(patch);
      if (response.status === 204) return;
      if (response.status === 401) {
        throw new Error('登录已过期，请重新登录');
      }
      if ('message' in response.data && response.data.message) {
        throw new Error(response.data.message);
      }
      throw new Error('偏好保存失败（' + response.status + '）');
    },
    onSuccess: () => {
      setDraft({});
      setAccountError(null);
      setAccountMessage('账号偏好已保存。');
      void queryClient.invalidateQueries({ queryKey: ['me', 'preferences'] });
      void queryClient.invalidateQueries({ queryKey: ['me', 'history'] });
    },
    onError: (error) => {
      setAccountMessage(null);
      setAccountError(error instanceof Error ? error.message : '偏好保存失败');
    },
  });

  if (!authLoading && me === null) {
    return <Navigate to={'/login' + returnToParam('/me/settings/preferences')} replace />;
  }

  const server = prefs.data;
  const historyRecord = draft.historyRecord ?? server?.historyRecord ?? false;
  const collectionPublicDefault =
    draft.collectionPublicDefault ?? server?.collectionPublicDefault ?? false;

  const hasAccountChanges =
    server !== undefined &&
    (historyRecord !== server.historyRecord ||
      collectionPublicDefault !== server.collectionPublicDefault);

  const onSaveAccount = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!server || !hasAccountChanges) return;
    const patch: UserPreferences = {};
    if (historyRecord !== server.historyRecord) {
      patch[KEY_HISTORY_RECORD] = historyRecord;
    }
    if (collectionPublicDefault !== server.collectionPublicDefault) {
      patch[KEY_COLLECTION_PUBLIC] = collectionPublicDefault;
    }
    saveAccount.mutate(patch);
  };

  const onSaveLocalLimit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = limitInput.trim();
    if (!/^\d+$/.test(trimmed)) {
      setLocalMessage(null);
      setLocalError(`请输入 ${HISTORY_LIMIT_MIN} 到 ${HISTORY_LIMIT_MAX} 之间的整数。`);
      return;
    }
    const parsed = Number.parseInt(trimmed, 10);
    if (parsed < HISTORY_LIMIT_MIN || parsed > HISTORY_LIMIT_MAX) {
      setLocalMessage(null);
      setLocalError(`本机历史保留条数需在 ${HISTORY_LIMIT_MIN} 到 ${HISTORY_LIMIT_MAX} 之间。`);
      return;
    }
    writeLimit(parsed);
    const persisted = readLimit();
    setLimitInput(String(persisted));
    setLocalError(null);
    setLocalMessage(`已保存本机历史保留条数为 ${persisted} 条（仅保存在这台设备）。`);
  };

  return (
    <Page
      title="偏好设置"
      description="管理账号级偏好与本机浏览历史容量；不包含站点参数或资料修改。"
      actions={
        <Link className="text-sm underline" to="/me/settings">
          返回设置
        </Link>
      }
    >
      <section className="mt-6 space-y-4 border-b border-gray-200 pb-6">
        <div>
          <h2 className="text-base font-semibold">账号偏好</h2>
          <p className="mt-1 text-sm text-gray-600">
            保存在当前账号下，刷新页面或切换设备后保持生效。
          </p>
        </div>

        {authLoading || prefs.isPending ? <Skeleton lines={4} /> : null}

        {prefs.isError ? (
          <ErrorState
            title="偏好设置加载失败"
            description={prefs.error instanceof Error ? prefs.error.message : '请稍后重试'}
            onRetry={() => void prefs.refetch()}
            retrying={prefs.isFetching}
          />
        ) : null}

        {server ? (
          <form className="flex flex-col gap-4" onSubmit={onSaveAccount}>
            <div className="space-y-1">
              <Checkbox
                label="浏览历史形成账号记录"
                checked={historyRecord}
                indeterminate={false}
                disabled={saveAccount.isPending}
                onChange={(event) => {
                  setAccountMessage(null);
                  setDraft((prev) => ({ ...prev, historyRecord: event.target.checked }));
                }}
              />
              <p className="text-xs text-gray-600">
                {historyRecord
                  ? '关闭后只停止新增账号浏览记录，旧记录仍在、不会自动删除。'
                  : '已关闭：不再新增账号浏览记录，但旧记录仍在，如需清空请前往浏览历史页手动操作。'}
              </p>
            </div>

            <div className="space-y-1">
              <Checkbox
                label="新建收藏夹默认公开"
                checked={collectionPublicDefault}
                indeterminate={false}
                disabled={saveAccount.isPending}
                onChange={(event) => {
                  setAccountMessage(null);
                  setDraft((prev) => ({
                    ...prev,
                    collectionPublicDefault: event.target.checked,
                  }));
                }}
              />
              <p className="text-xs text-gray-600">
                仅决定之后新建的自定义收藏夹默认可见性；默认收藏夹保持私密，已有收藏夹不受影响。
              </p>
            </div>

            <div className="flex items-center gap-3">
              <Button type="submit" primary disabled={!hasAccountChanges || saveAccount.isPending}>
                {saveAccount.isPending ? '保存中…' : '保存账号偏好'}
              </Button>
              <Link className="text-sm underline" to="/me/history">
                前往浏览历史
              </Link>
            </div>

            {accountMessage ? (
              <p className="text-sm text-green-700" role="status">
                {accountMessage}
              </p>
            ) : null}
            {accountError ? (
              <p className="text-sm text-red-600" role="alert">
                {accountError}
              </p>
            ) : null}
          </form>
        ) : null}
      </section>

      <section className="mt-6 space-y-4">
        <div>
          <h2 className="text-base font-semibold">本机偏好（只存在这台设备）</h2>
          <p className="mt-1 text-sm text-gray-600">
            只存在这台设备的浏览器本地存储中，不会提交到服务端，也不会同步到其他设备。
          </p>
        </div>

        <form className="flex flex-col gap-3" onSubmit={onSaveLocalLimit}>
          <label className="flex flex-col gap-1 text-sm" htmlFor="local-history-limit">
            <span>本机历史保留条数（只存在这台设备）</span>
            <Input
              id="local-history-limit"
              type="number"
              min={HISTORY_LIMIT_MIN}
              max={HISTORY_LIMIT_MAX}
              step={1}
              fullWidth
              value={limitInput}
              onChange={(event) => {
                setLocalMessage(null);
                setLocalError(null);
                setLimitInput(event.target.value);
              }}
            />
          </label>
          <p className="text-xs text-gray-600">
            默认 {HISTORY_LIMIT_DEFAULT} 条，允许范围 {HISTORY_LIMIT_MIN}–{HISTORY_LIMIT_MAX}{' '}
            条；下调时会立刻裁剪超出的旧本机记录。
          </p>
          <div>
            <Button type="submit">保存本机上限</Button>
          </div>
          {localMessage ? (
            <p className="text-sm text-green-700" role="status">
              {localMessage}
            </p>
          ) : null}
          {localError ? (
            <p className="text-sm text-red-600" role="alert">
              {localError}
            </p>
          ) : null}
        </form>
      </section>
    </Page>
  );
}
