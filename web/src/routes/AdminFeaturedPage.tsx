import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router';
import { listAdminFeatured, listDemos, replaceAdminFeatured, type AdminFeaturedList } from '@/api';
import { Page, PageSection } from '@/components/layout/page';
import { Button, EmptyState, ErrorState, Input, Skeleton } from '@/components/ui';
import { useAuth } from '@/features/auth/AuthContext';

/** 精选池单批允许保存的上限，与 OpenAPI `maxItems: 50` 对齐。 */
const FEATURED_MAX = 50;

interface DraftFeaturedItem {
  slug: string;
  title: string | null;
  channel?: string;
}

function sameOrder(a: readonly DraftFeaturedItem[], b: readonly DraftFeaturedItem[]): boolean {
  return a.length === b.length && a.every((item, index) => item.slug === b[index]?.slug);
}

function errorMessageFromResponse(status: number, data: unknown, fallback: string): string {
  if (status === 401) return '登录已过期，请重新登录';
  if (status === 403) return '没有精选管理权限';
  if (status >= 500) return '服务暂时不可用，请稍后重试';
  if (typeof data === 'object' && data !== null && 'message' in data) {
    const msg = (data as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.trim() !== '') return msg;
  }
  return fallback;
}

/**
 * 精选位管理（#428）：
 * 维护首页精选列表顺序，第一位为主展示位，整池以一次 `PUT /api/v1/admin/featured` 原子保存。
 */
export function AdminFeaturedPage() {
  const { me, isLoading } = useAuth();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<DraftFeaturedItem[] | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [manualSlug, setManualSlug] = useState('');

  const featured = useQuery({
    queryKey: ['admin', 'featured'],
    queryFn: async () => {
      const response = await listAdminFeatured();
      if (response.status !== 200) {
        throw new Error(
          errorMessageFromResponse(
            response.status,
            response.data,
            `精选列表加载失败（${response.status}）`,
          ),
        );
      }
      return response.data;
    },
    enabled: me !== null,
  });

  const candidates = useQuery({
    queryKey: ['admin', 'featured', 'candidates', searchQuery],
    queryFn: async () => {
      const response = await listDemos({
        q: searchQuery || undefined,
        sort: 'latest',
        page: 1,
        pageSize: 20,
      });
      if (response.status !== 200) {
        throw new Error(`候选作品加载失败（${response.status}）`);
      }
      return response.data;
    },
    enabled: me !== null && featured.isSuccess,
  });

  const serverItems: DraftFeaturedItem[] = featured.data?.items ?? [];
  const items = draft ?? serverItems;
  const dirty = draft !== null && !sameOrder(draft, serverItems);

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  const save = useMutation({
    mutationFn: async (slugs: string[]): Promise<AdminFeaturedList> => {
      const response = await replaceAdminFeatured({ slugs });
      if (response.status !== 200) {
        throw new Error(
          errorMessageFromResponse(
            response.status,
            response.data,
            `保存精选失败（${response.status}）`,
          ),
        );
      }
      return response.data;
    },
    onSuccess: (data) => {
      setDraft(null);
      setActionError(null);
      setSavedNotice(true);
      queryClient.setQueryData(['admin', 'featured'], data);
      void queryClient.invalidateQueries({ queryKey: ['admin', 'featured'] });
      void queryClient.invalidateQueries({ queryKey: ['home-featured'] });
    },
    onError: (err) => {
      setSavedNotice(false);
      setActionError(err instanceof Error ? err.message : '保存精选失败');
    },
  });

  if (isLoading) return <Skeleton lines={4} />;
  if (me === null) return <Navigate to="/login?return_to=/admin/featured" replace />;

  function updateDraft(updater: (current: DraftFeaturedItem[]) => DraftFeaturedItem[]) {
    setActionError(null);
    setSavedNotice(false);
    setDraft((prev) => updater([...(prev ?? serverItems)]));
  }

  function moveTo(fromIndex: number, toIndex: number) {
    if (fromIndex === toIndex || toIndex < 0 || toIndex >= items.length) return;
    updateDraft((next) => {
      const [picked] = next.splice(fromIndex, 1);
      if (!picked) return next;
      next.splice(toIndex, 0, picked);
      return next;
    });
  }

  function removeAt(index: number) {
    updateDraft((next) => next.filter((_, i) => i !== index));
  }

  function addItem(candidate: DraftFeaturedItem): boolean {
    const slug = candidate.slug.trim();
    if (!slug) {
      setActionError('请输入作品 slug。');
      return false;
    }
    if (items.some((entry) => entry.slug === slug)) {
      setActionError('该作品已在精选列表中。');
      return false;
    }
    if (items.length >= FEATURED_MAX) {
      setActionError(`精选池最多只能保留 ${FEATURED_MAX} 件作品。`);
      return false;
    }
    updateDraft((next) => [...next, { ...candidate, slug }]);
    return true;
  }

  function onSearchSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSearchQuery(searchInput.trim());
  }

  function onManualSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (addItem({ slug: manualSlug, title: null })) {
      setManualSlug('');
    }
  }

  const candidateItems = candidates.data?.items ?? [];
  const featuredSlugSet = new Set(items.map((item) => item.slug));

  return (
    <Page
      title="精选"
      eyebrow={
        <>
          <Link className="underline" to="/admin/inbox">
            管理
          </Link>{' '}
          · 内容 · 精选
        </>
      }
      description="排在第一位的是首页主展示位；调整增删或顺序后点击保存，首页会立刻按新顺序展示。"
    >
      {featured.isPending ? (
        <div className="mt-4">
          <Skeleton lines={4} />
        </div>
      ) : null}

      {featured.isError ? (
        <div className="mt-4">
          <ErrorState
            title="精选列表加载失败"
            description={featured.error instanceof Error ? featured.error.message : '请稍后重试。'}
            onRetry={() => void featured.refetch()}
            retrying={featured.isFetching}
          />
        </div>
      ) : null}

      {featured.data ? (
        <>
          <PageSection
            title="当前精选列表"
            description={`已选 ${items.length} / ${FEATURED_MAX} 件；第一位为主展示位。`}
            actions={
              <div className="flex flex-wrap items-center gap-2">
                {dirty ? (
                  <Button
                    type="button"
                    disabled={save.isPending}
                    onClick={() => {
                      setDraft(null);
                      setActionError(null);
                      setSavedNotice(false);
                    }}
                  >
                    撤销更改
                  </Button>
                ) : null}
                <Button
                  type="button"
                  primary
                  disabled={save.isPending || !dirty}
                  onClick={() => save.mutate(items.map((item) => item.slug))}
                >
                  {save.isPending ? '保存中…' : '保存精选顺序'}
                </Button>
              </div>
            }
          >
            {dirty ? (
              <p className="mb-3 text-sm text-amber-700">
                有未保存的调整，点击「保存精选顺序」后生效。
              </p>
            ) : null}

            {actionError ? (
              <p role="alert" className="mb-3 text-sm text-red-600">
                {actionError}
              </p>
            ) : null}

            {savedNotice ? (
              <p role="status" className="mb-3 text-sm text-green-700">
                精选列表已保存。
              </p>
            ) : null}

            {items.length === 0 ? (
              <EmptyState
                title="当前没有精选作品"
                description="从下方已上架作品中挑选加入；若刚清空列表，请点击「保存精选顺序」完成清空。"
              />
            ) : (
              <ol className="list-none space-y-2 p-0">
                {items.map((item, index) => (
                  <li
                    key={item.slug}
                    className="flex flex-col gap-3 rounded-lg border border-gray-200 p-4 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <p className="m-0 text-xs text-gray-500">
                        第 {index + 1} 位{index === 0 ? ' · 主展示位' : ''}
                        {item.channel ? ` · 渠道 ${item.channel}` : ''}
                      </p>
                      <p className="m-0 mt-1 font-medium">
                        <Link className="underline" to={'/demos/' + item.slug}>
                          {item.title || item.slug}
                        </Link>
                      </p>
                      <p className="m-0 mt-0.5 font-mono text-xs text-gray-500">{item.slug}</p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        disabled={index === 0 || save.isPending}
                        onClick={() => moveTo(index, 0)}
                      >
                        设为主展示位
                      </Button>
                      <Button
                        type="button"
                        disabled={index === 0 || save.isPending}
                        onClick={() => moveTo(index, index - 1)}
                      >
                        上移
                      </Button>
                      <Button
                        type="button"
                        disabled={index === items.length - 1 || save.isPending}
                        onClick={() => moveTo(index, index + 1)}
                      >
                        下移
                      </Button>
                      <Button
                        type="button"
                        danger
                        disabled={save.isPending}
                        onClick={() => removeAt(index)}
                      >
                        移除
                      </Button>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </PageSection>

          <PageSection
            title="从已上架作品中加入"
            description="挑选公开上架作品加入精选草稿，或通过 slug 直接加入。"
          >
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <form className="flex flex-1 flex-wrap items-end gap-2" onSubmit={onSearchSubmit}>
                <label className="flex min-w-48 flex-1 flex-col gap-1 text-sm">
                  <span className="text-gray-600">搜索已上架作品</span>
                  <Input
                    fullWidth
                    placeholder="输入标题或简介关键词"
                    value={searchInput}
                    onChange={(event) => setSearchInput(event.target.value)}
                  />
                </label>
                <Button type="submit">搜索</Button>
                {searchQuery ? (
                  <Button
                    type="button"
                    onClick={() => {
                      setSearchInput('');
                      setSearchQuery('');
                    }}
                  >
                    清空条件
                  </Button>
                ) : null}
              </form>

              <form className="flex flex-wrap items-end gap-2" onSubmit={onManualSubmit}>
                <label className="flex flex-col gap-1 text-sm">
                  <span className="text-gray-600">按 slug 加入</span>
                  <Input
                    placeholder="输入作品 slug"
                    value={manualSlug}
                    onChange={(event) => setManualSlug(event.target.value)}
                  />
                </label>
                <Button type="submit" disabled={save.isPending}>
                  按 slug 加入
                </Button>
              </form>
            </div>

            {candidates.isPending ? (
              <div className="mt-4">
                <Skeleton lines={3} />
              </div>
            ) : null}

            {candidates.isError ? (
              <div className="mt-4">
                <ErrorState
                  title="候选作品加载失败"
                  description="请稍后重试。"
                  onRetry={() => void candidates.refetch()}
                  retrying={candidates.isFetching}
                />
              </div>
            ) : null}

            {candidates.data && candidateItems.length === 0 ? (
              <div className="mt-4">
                <EmptyState
                  title="没有匹配的作品"
                  description={searchQuery ? '换个关键词试试。' : '当前还没有已上架作品。'}
                />
              </div>
            ) : null}

            {candidateItems.length > 0 ? (
              <ul className="mt-4 list-none space-y-2 p-0">
                {candidateItems.map((demo) => {
                  const inPool = featuredSlugSet.has(demo.slug);
                  return (
                    <li
                      key={demo.slug}
                      className="flex flex-col gap-2 rounded-lg border border-gray-200 p-3 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0">
                        <p className="m-0 text-sm font-medium">
                          <Link className="underline" to={'/demos/' + demo.slug}>
                            {demo.title || demo.slug}
                          </Link>
                        </p>
                        <p className="m-0 font-mono text-xs text-gray-500">{demo.slug}</p>
                      </div>
                      <Button
                        type="button"
                        disabled={inPool || save.isPending || items.length >= FEATURED_MAX}
                        onClick={() => addItem({ slug: demo.slug, title: demo.title ?? null })}
                      >
                        {inPool ? '已在精选中' : '加入精选'}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </PageSection>
        </>
      ) : null}
    </Page>
  );
}
