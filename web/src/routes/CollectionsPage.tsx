import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, Navigate } from 'react-router';
import { Button, EmptyState, ErrorState, Input, Skeleton } from '@/components/ui';
import { Page } from '@/components/layout/page';
import { createCollection, listCollections } from '@/api';
import { useAuth } from '@/features/auth/AuthContext';
import { FolderShell } from '@/features/demo/folder-shape';
import styles from './workspace-pages.module.css';
import meStyles from './workspace-me.module.css';

const FAN_SLOTS: Record<number, readonly ('fan1' | 'fan2' | 'fan3')[]> = {
  0: [],
  1: ['fan2'],
  2: ['fan1', 'fan3'],
  3: ['fan1', 'fan2', 'fan3'],
};

/** 没有封面可铺时，内页按位置取一种低饱和纸底纹：只是装饰，不拿色相编任何含义。 */
const FAN_TONES = ['fanTone0', 'fanTone1', 'fanTone2'] as const;

/**
 * 我的收藏夹（#438 / COL-003、COL-004、COL-009）。
 *
 * 默认夹由服务端惰性创建；这一页只负责展示与新建自定义夹。
 * 与详情页的「加入指定夹」共用同一个 ['collections'] 查询缓存。
 */
export function CollectionsPage() {
  const { me, isLoading } = useAuth();
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);

  const list = useQuery({
    queryKey: ['collections'],
    queryFn: async () => {
      const response = await listCollections();
      if (response.status !== 200) throw new Error('收藏夹加载失败（' + response.status + '）');
      return response.data;
    },
    enabled: me !== null,
  });

  const create = useMutation({
    mutationFn: async (collectionName: string) => {
      const response = await createCollection({ name: collectionName });
      if (response.status !== 201) {
        const message =
          typeof response.data === 'object' && response.data && 'message' in response.data
            ? String((response.data as { message?: unknown }).message)
            : '新建收藏夹失败（' + response.status + '）';
        throw new Error(message);
      }
      return response.data;
    },
    onSuccess: () => {
      setName('');
      setError(null);
      void queryClient.invalidateQueries({ queryKey: ['collections'] });
    },
    onError: (err) => setError(err instanceof Error ? err.message : '新建收藏夹失败'),
  });

  if (isLoading) return <Skeleton lines={4} />;
  if (me === null) return <Navigate to="/login?return_to=/me/collections" replace />;

  const items = list.data?.items ?? [];
  const defaultCollection = items.find((item) => item.isDefault);
  const custom = items.filter((item) => !item.isDefault);

  return (
    <Page
      title="我的收藏夹"
      description="默认收藏夹始终私有；自定义夹可以选择公开，公开后访客可读（但不能写）。"
    >
      <form
        className={`${meStyles.createBar} mt-5`}
        onSubmit={(event) => {
          event.preventDefault();
          const trimmed = name.trim();
          if (!trimmed) {
            setError('名称不能为空');
            return;
          }
          create.mutate(trimmed);
        }}
      >
        <label htmlFor="new-collection-name" className="sr-only">
          新建收藏夹
        </label>
        <Input
          id="new-collection-name"
          fullWidth
          className={meStyles.createInputWrap}
          inputClassName={meStyles.createInput}
          value={name}
          maxLength={50}
          placeholder="例如：灵感收藏"
          onChange={(event) => setName(event.target.value)}
        />
        <Button type="submit" primary disabled={create.isPending || name.trim() === ''}>
          新建
        </Button>
      </form>

      {error ? (
        <p role="alert" className={`${styles.fieldError} mt-2`}>
          {error}
        </p>
      ) : null}

      {list.isError ? (
        <div className="mt-4">
          <ErrorState
            title="收藏夹加载失败"
            description="请稍后重试。"
            onRetry={() => void list.refetch()}
            retrying={list.isFetching}
          />
        </div>
      ) : null}

      {list.isPending ? (
        <div className="mt-4">
          <Skeleton lines={3} />
        </div>
      ) : null}

      {list.data && items.length === 0 ? (
        <div className="mt-4">
          <EmptyState title="还没有收藏夹" description="默认收藏夹会在第一次收藏时自动创建。" />
        </div>
      ) : null}

      {items.length > 0 ? (
        <ul className={`${meStyles.folderGrid} mt-7`}>
          {(defaultCollection ? [defaultCollection, ...custom] : custom).map((collection) => {
            const ordinal = collection.isDefault ? null : custom.indexOf(collection) + 1;
            const empty = collection.itemCount === 0;
            const isPublic = collection.visibility === 'public';
            const sheetCount = Math.min(3, collection.itemCount);
            const covers = collection.previewCovers ?? [];
            const fanSlots = FAN_SLOTS[sheetCount] ?? [];
            const tabCode = collection.isDefault
              ? `默认夹 · ${collection.itemCount} 件`
              : `夹 · ${String(ordinal).padStart(2, '0')} · ${collection.itemCount} 件`;
            const desc = collection.description || (empty ? '夹里还没有作品' : '未填写说明');

            return (
              <li key={collection.id}>
                <Link
                  to={'/me/collections/' + collection.id}
                  className={meStyles.collectionCard}
                  aria-label={`打开收藏夹：${collection.name}（${collection.itemCount} 件）`}
                >
                  <span className={meStyles.collectionStage}>
                    {/* 背扇内页：0 件不画，1-3 件按件数展开，悬停时从夹口散开抬起（M-09）。
                        有真封面就铺封面——夹里是什么，一眼从纸面透出来；没有封面才退回纸底纹 */}
                    <span className={meStyles.collectionFans} aria-hidden="true">
                      {fanSlots.map((slot, index) => {
                        const cover = covers[index];
                        return (
                          <span
                            key={slot}
                            className={`${meStyles.collectionFan} ${meStyles[slot]}${
                              cover
                                ? ' ' + meStyles.fanCover
                                : ' ' + meStyles[FAN_TONES[index % FAN_TONES.length]]
                            }`}
                          >
                            {cover ? (
                              <img src={cover} alt="" loading="lazy" decoding="async" />
                            ) : null}
                          </span>
                        );
                      })}
                    </span>

                    <span className={meStyles.collectionShadow} aria-hidden="true" />

                    <span className={meStyles.collectionFolderWrap}>
                      <FolderShell
                        preset="card"
                        tabLabel={tabCode}
                        tabTitle={tabCode}
                        className={meStyles.collectionFolder}
                      >
                        {empty ? (
                          <span className={meStyles.collectionMouth} aria-hidden="true" />
                        ) : null}
                        <span className={meStyles.collectionTabMat} aria-hidden="true" />
                        <span className={meStyles.collectionFront}>
                          <span className={meStyles.collectionNameRow}>
                            <span className={meStyles.collectionName}>{collection.name}</span>
                            {collection.isDefault ? (
                              <span className={meStyles.collectionDefaultTag}>默认</span>
                            ) : null}
                          </span>
                          <span className={meStyles.collectionDesc}>{desc}</span>
                        </span>
                      </FolderShell>
                    </span>
                  </span>

                  <span className={meStyles.collectionFoot}>
                    <span
                      className={`${meStyles.collectionVis} ${isPublic ? meStyles.collectionVisPublic : ''}`}
                    >
                      <span className={meStyles.collectionVisDot} aria-hidden="true" />
                      {isPublic ? '公开' : '私密'}
                    </span>
                    <span className={meStyles.collectionCount}>{collection.itemCount} 件</span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      ) : null}
    </Page>
  );
}
