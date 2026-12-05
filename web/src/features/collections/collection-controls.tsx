import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useLocation } from 'react-router';
import { Button, Checkbox, ErrorState, Icon, Skeleton } from '@/components/ui';
import {
  addCollectionItem,
  getCollectionStatus,
  listCollections,
  removeCollectionItem,
} from '@/api';
import { useAuth } from '@/features/auth/AuthContext';
import shared from '@/routes/detail-pages.module.css';

/**
 * 详情页的收藏入口（#438 / COL-001、COL-008）。
 *
 * 两条路径不混用：
 *   - 「收藏」按钮 = 切换默认夹；
 *   - 「加入指定夹」= 展开自定义夹逐个勾选。
 */
export function CollectionControls({ slug }: { slug: string }) {
  const { me, isLoading } = useAuth();
  const location = useLocation();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);

  const status = useQuery({
    queryKey: ['collection-status', slug],
    queryFn: async () => {
      const response = await getCollectionStatus({ slug });
      if (response.status !== 200) throw new Error('收藏状态加载失败（' + response.status + '）');
      return response.data;
    },
    enabled: me !== null,
  });

  const collections = useQuery({
    queryKey: ['collections'],
    queryFn: async () => {
      const response = await listCollections();
      if (response.status !== 200) throw new Error('收藏夹加载失败（' + response.status + '）');
      return response.data;
    },
    enabled: me !== null,
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['collection-status', slug] });
    void queryClient.invalidateQueries({ queryKey: ['collections'] });
    void queryClient.invalidateQueries({ queryKey: ['collection'] });
  };

  const add = useMutation({
    mutationFn: async (collectionID: number) => {
      const response = await addCollectionItem(collectionID, { slug });
      if (response.status !== 204) throw new Error('收藏失败（' + response.status + '）');
    },
    onSuccess: () => {
      setError(null);
      invalidate();
    },
    onError: (err) => setError(err instanceof Error ? err.message : '收藏失败'),
  });

  const remove = useMutation({
    mutationFn: async (collectionID: number) => {
      const response = await removeCollectionItem(collectionID, slug);
      if (response.status !== 204) throw new Error('取消收藏失败（' + response.status + '）');
    },
    onSuccess: () => {
      setError(null);
      invalidate();
    },
    onError: (err) => setError(err instanceof Error ? err.message : '取消收藏失败'),
  });

  if (isLoading) return null;

  if (me === null) {
    return (
      <span className="text-[13px] text-[var(--ink-3)]">
        登录后可收藏。
        <Link
          className={'ml-1.5 ' + shared.textLink}
          to={'/login?return_to=' + encodeURIComponent(location.pathname)}
        >
          去登录
        </Link>
      </span>
    );
  }

  if (status.isPending || collections.isPending) {
    return (
      <div className="w-24">
        <Skeleton lines={1} />
      </div>
    );
  }

  if (status.isError || collections.isError) {
    return (
      <ErrorState
        title="收藏状态加载失败"
        description="先别点收藏：这里读不到你已有的收藏夹。"
        onRetry={() => {
          void status.refetch();
          void collections.refetch();
        }}
        retrying={status.isFetching || collections.isFetching}
      />
    );
  }

  const items = collections.data?.items ?? [];
  const defaultCollection = items.find((item) => item.isDefault);
  const inDefault = status.data?.inDefault ?? false;
  const custom = items.filter((item) => !item.isDefault);
  const busy = add.isPending || remove.isPending;

  return (
    <div className="inline-flex flex-wrap items-center gap-2" aria-label="收藏">
      <Button
        type="button"
        size="sm"
        primary={inDefault}
        disabled={!defaultCollection || busy}
        aria-pressed={inDefault}
        title={inDefault ? '已加入默认收藏夹，点击移出' : '加入默认收藏夹'}
        onClick={() => {
          if (!defaultCollection) return;
          if (inDefault) remove.mutate(defaultCollection.id);
          else add.mutate(defaultCollection.id);
        }}
      >
        {/* 书签空心 → 实心表示收藏态（设计风格 §6）；状态同时落在文字与 aria-pressed 上 */}
        <Icon
          name="bookmark"
          size={14}
          fill={inDefault ? 'currentColor' : 'none'}
          className={'pp-bookmark' + (inDefault ? ' text-[var(--signal)]' : '')}
        />
        {inDefault ? '已收藏' : '收藏'}
      </Button>

      <details className="relative">
        <summary className={shared.collectPickerTrigger}>
          <span>加入指定夹</span>
          <Icon name="chevron" size={12} className="h-3 w-3 shrink-0 text-[var(--ink-4)]" />
        </summary>
        <div className={shared.collectPickerPopover}>
          {custom.length === 0 ? (
            <p className="m-0 text-xs text-[var(--ink-4)]">
              还没有自定义收藏夹。
              <Link className={'ml-1.5 ' + shared.textLink} to="/me/collections">
                去新建
              </Link>
            </p>
          ) : (
            <ul className="m-0 list-none space-y-1.5 p-0">
              {custom.map((item) => (
                <li key={item.id}>
                  <Checkbox
                    label={item.name}
                    checked={status.data?.collectionIds.includes(item.id) ?? false}
                    indeterminate={false}
                    disabled={busy}
                    onChange={(event) => {
                      if (event.target.checked) add.mutate(item.id);
                      else remove.mutate(item.id);
                    }}
                  />
                </li>
              ))}
            </ul>
          )}
        </div>
      </details>

      {error ? (
        <span role="alert" className={shared.fieldError}>
          {error}
        </span>
      ) : null}
    </div>
  );
}
