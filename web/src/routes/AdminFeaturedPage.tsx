import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router';
import { listAdminFeatured, listDemos, replaceAdminFeatured, type AdminFeaturedList } from '@/api';
import { Page, PageSection } from '@/components/layout/page';
import { Button, EmptyState, ErrorState, Input, Pagination, Skeleton } from '@/components/ui';
import { useAuth } from '@/features/auth/AuthContext';

/** 精选池单批允许保存的上限，与 OpenAPI `maxItems: 50` 对齐。 */
const FEATURED_MAX = 50;
const CANDIDATE_PAGE_SIZE = 20;
const SEARCH_MAX_LENGTH = 100;
const SLUG_MAX_LENGTH = 128;

interface DraftFeaturedItem {
  slug: string;
  title: string | null;
  channel?: string;
}

class FeaturedApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function sameOrder(a: readonly DraftFeaturedItem[], b: readonly DraftFeaturedItem[]): boolean {
  return a.length === b.length && a.every((item, index) => item.slug === b[index]?.slug);
}

function messageFromBody(status: number, data: unknown, fallback: string): string {
  if (status === 401) return '登录已过期，请重新登录';
  if (status === 403) return '没有精选管理权限';
  if (status >= 500) return '服务暂时不可用，请稍后重试';
  if (typeof data === 'object' && data !== null && 'message' in data) {
    const msg = (data as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.trim() !== '') return msg;
  }
  return fallback;
}

function toSafeErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof FeaturedApiError) return error.message;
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
  const [saveError, setSaveError] = useState<string | null>(null);
  const [manualError, setManualError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [candidatePage, setCandidatePage] = useState(1);
  const [manualSlug, setManualSlug] = useState('');

  const featured = useQuery({
    queryKey: ['admin', 'featured'],
    queryFn: async (): Promise<AdminFeaturedList> => {
      let response: Awaited<ReturnType<typeof listAdminFeatured>>;
      try {
        response = await listAdminFeatured();
      } catch {
        throw new FeaturedApiError(0, '网络异常或服务响应无法解析，请稍后重试');
      }
      if (response.status !== 200) {
        throw new FeaturedApiError(
          response.status,
          messageFromBody(response.status, response.data, `精选列表加载失败（${response.status}）`),
        );
      }
      return response.data;
    },
    enabled: me !== null,
  });

  const candidates = useQuery({
    queryKey: ['admin', 'featured', 'candidates', searchQuery, candidatePage],
    queryFn: async () => {
      let response: Awaited<ReturnType<typeof listDemos>>;
      try {
        response = await listDemos({
          q: searchQuery || undefined,
          sort: 'latest',
          page: candidatePage,
          pageSize: CANDIDATE_PAGE_SIZE,
        });
      } catch {
        throw new FeaturedApiError(0, '网络异常或服务暂时不可用，请稍后重试');
      }
      if (response.status !== 200) {
        throw new FeaturedApiError(
          response.status,
          response.status === 400
            ? messageFromBody(response.status, response.data, '搜索关键词过长或格式不合法')
            : messageFromBody(response.status, response.data, '候选作品暂时加载失败，请稍后重试'),
        );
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
      let response: Awaited<ReturnType<typeof replaceAdminFeatured>>;
      try {
        response = await replaceAdminFeatured({ slugs });
      } catch {
        throw new FeaturedApiError(0, '网络异常或服务响应无法解析，请稍后重试');
      }
      if (response.status !== 200) {
        throw new FeaturedApiError(
          response.status,
          messageFromBody(response.status, response.data, `保存精选失败（${response.status}）`),
        );
      }
      return response.data;
    },
    onMutate: () => {
      setSaveError(null);
      setManualError(null);
      setSavedNotice(false);
    },
    onSuccess: (data) => {
      setDraft(null);
      setSaveError(null);
      setManualError(null);
      setSavedNotice(true);
      queryClient.setQueryData(['admin', 'featured'], data);
      void queryClient.invalidateQueries({ queryKey: ['home-featured'] });
    },
    onError: (err) => {
      setSavedNotice(false);
      setSaveError(toSafeErrorMessage(err, '保存精选失败，请稍后重试'));
    },
  });

  if (isLoading) return <Skeleton lines={4} />;
  if (me === null) return <Navigate to="/login?return_to=/admin/featured" replace />;

  function updateDraft(updater: (current: DraftFeaturedItem[]) => DraftFeaturedItem[]) {
    setSaveError(null);
    setManualError(null);
    setSavedNotice(false);
    setDraft((prev) => {
      const next = updater([...(prev ?? serverItems)]);
      // 一旦手动改回与服务端完全一致的顺序，立即释放本地草稿，避免后续后台刷新被旧快照锁住。
      return sameOrder(next, serverItems) ? null : next;
    });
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

  function addItem(candidate: DraftFeaturedItem, source: 'picker' | 'manual'): boolean {
    const slug = candidate.slug.trim();
    const setErr = source === 'manual' ? setManualError : setSaveError;
    setSavedNotice(false);
    setSaveError(null);
    setManualError(null);

    if (!slug) {
      setErr('请输入作品 slug。');
      return false;
    }
    if (items.some((entry) => entry.slug === slug)) {
      setErr('该作品已在精选列表中。');
      return false;
    }
    if (items.length >= FEATURED_MAX) {
      setErr(`精选池最多只能保留 ${FEATURED_MAX} 件作品。`);
      return false;
    }
    updateDraft((next) => [...next, { ...candidate, slug }]);
    return true;
  }

  function onSearchSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCandidatePage(1);
    setSearchQuery(searchInput.trim());
  }

  function onManualSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (addItem({ slug: manualSlug, title: null }, 'manual')) {
      setManualSlug('');
    }
  }

  const featuredErrorStatus =
    featured.error instanceof FeaturedApiError ? featured.error.status : 0;
  const candidateItems = candidates.data?.items ?? [];
  const candidateTotal = candidates.data?.total ?? 0;
  const candidatePageCount = Math.ceil(candidateTotal / CANDIDATE_PAGE_SIZE);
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
          {featuredErrorStatus === 401 ? (
            <div className="space-y-1 text-center">
              <ErrorState
                title="登录已过期"
                description="重新登录后即可继续管理精选。"
                onRetry={() => void featured.refetch()}
                retrying={featured.isFetching}
              />
              <Link
                to="/login?return_to=/admin/featured"
                className="text-sm text-neutral-600 underline hover:text-neutral-900"
              >
                去登录
              </Link>
            </div>
          ) : featuredErrorStatus === 403 ? (
            <ErrorState
              title="没有精选管理权限"
              description="需要 demo.featured 权限才能维护首页精选。"
              onRetry={() => void featured.refetch()}
              retrying={featured.isFetching}
            />
          ) : (
            <ErrorState
              title="精选列表加载失败"
              description={toSafeErrorMessage(featured.error, '服务暂时不可用，请稍后重试。')}
              onRetry={() => void featured.refetch()}
              retrying={featured.isFetching}
            />
          )}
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
                      setSaveError(null);
                      setManualError(null);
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

            {saveError ? (
              <p role="alert" className="mb-3 text-sm text-red-600">
                {saveError}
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
                {items.map((item, index) => {
                  const label = item.title || item.slug;
                  return (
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
                            {label}
                          </Link>
                        </p>
                        <p className="m-0 mt-0.5 font-mono text-xs text-gray-500">{item.slug}</p>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          aria-label={`设为主展示位：${label}`}
                          disabled={index === 0 || save.isPending}
                          onClick={() => moveTo(index, 0)}
                        >
                          设为主展示位
                        </Button>
                        <Button
                          type="button"
                          aria-label={`上移：${label}`}
                          disabled={index === 0 || save.isPending}
                          onClick={() => moveTo(index, index - 1)}
                        >
                          上移
                        </Button>
                        <Button
                          type="button"
                          aria-label={`下移：${label}`}
                          disabled={index === items.length - 1 || save.isPending}
                          onClick={() => moveTo(index, index + 1)}
                        >
                          下移
                        </Button>
                        <Button
                          type="button"
                          danger
                          aria-label={`移除：${label}`}
                          disabled={save.isPending}
                          onClick={() => removeAt(index)}
                        >
                          移除
                        </Button>
                      </div>
                    </li>
                  );
                })}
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
                    maxLength={SEARCH_MAX_LENGTH}
                    placeholder="输入标题、简介或分类关键词"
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
                      setCandidatePage(1);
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
                    maxLength={SLUG_MAX_LENGTH}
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

            {manualError ? (
              <p role="alert" className="mt-2 text-sm text-red-600">
                {manualError}
              </p>
            ) : null}

            {candidates.isPending ? (
              <div className="mt-4">
                <Skeleton lines={3} />
              </div>
            ) : null}

            {candidates.isError ? (
              <div className="mt-4">
                <ErrorState
                  title="候选作品加载失败"
                  description={toSafeErrorMessage(candidates.error, '请稍后重试。')}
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
              <>
                <p className="mt-4 text-xs text-gray-500">
                  共 {candidateTotal} 件已上架作品（每页 {CANDIDATE_PAGE_SIZE} 件）
                </p>
                <ul className="mt-2 list-none space-y-2 p-0">
                  {candidateItems.map((demo) => {
                    const inPool = featuredSlugSet.has(demo.slug);
                    const label = demo.title || demo.slug;
                    return (
                      <li
                        key={demo.slug}
                        className="flex flex-col gap-2 rounded-lg border border-gray-200 p-3 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0">
                          <p className="m-0 text-sm font-medium">
                            <Link className="underline" to={'/demos/' + demo.slug}>
                              {label}
                            </Link>
                          </p>
                          <p className="m-0 font-mono text-xs text-gray-500">{demo.slug}</p>
                        </div>
                        <Button
                          type="button"
                          aria-label={inPool ? `已在精选中：${label}` : `加入精选：${label}`}
                          disabled={inPool || save.isPending || items.length >= FEATURED_MAX}
                          onClick={() =>
                            addItem({ slug: demo.slug, title: demo.title ?? null }, 'picker')
                          }
                        >
                          {inPool ? '已在精选中' : '加入精选'}
                        </Button>
                      </li>
                    );
                  })}
                </ul>
                <Pagination
                  page={candidatePage}
                  pageCount={candidatePageCount}
                  onPageChange={(next) => setCandidatePage(next)}
                  disabled={candidates.isFetching}
                />
              </>
            ) : null}
          </PageSection>
        </>
      ) : null}
    </Page>
  );
}
