import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Button, EmptyState, ErrorState, Input, Pagination, Skeleton } from '@/components/ui';
import { Page } from '@/components/layout/page';
import { DemoResultList } from '@/features/demo/demo-views';
import {
  listClassifications,
  listDemos,
  listModels,
  type Classification,
  type ClassificationCatalog,
  type DemoList,
  type Model,
} from '@/api';
import shared from './public-pages.module.css';

const PAGE_SIZE = 20;
const SEARCH_TYPES = ['all', 'demos', 'models', 'classifications'] as const;
type SearchType = (typeof SEARCH_TYPES)[number];

const TYPE_OPTIONS: ReadonlyArray<{ value: SearchType; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'demos', label: '作品' },
  { value: 'models', label: '模型' },
  { value: 'classifications', label: '分类' },
];

const parseType = (raw: string | null): SearchType =>
  SEARCH_TYPES.includes(raw as SearchType) ? (raw as SearchType) : 'all';

const matchesModel = (m: Model, needle: string) =>
  m.name.toLowerCase().includes(needle) ||
  (m.vendor ?? '').toLowerCase().includes(needle) ||
  m.slug.toLowerCase().includes(needle) ||
  (m.aliases ?? []).some((a) => a.toLowerCase().includes(needle));

const matchesClassification = (c: Classification, dimLabel: string, needle: string) =>
  c.label.toLowerCase().includes(needle) ||
  c.slug.toLowerCase().includes(needle) ||
  dimLabel.toLowerCase().includes(needle) ||
  c.dimension.toLowerCase().includes(needle) ||
  (c.aliases ?? []).some((a) => a.toLowerCase().includes(needle));

interface GroupSectionProps {
  id: string;
  title: string;
  count?: number;
  action?: ReactNode;
  query: {
    isPending: boolean;
    isError: boolean;
    isFetching: boolean;
    error: unknown;
    refetch: () => Promise<unknown>;
  };
  isEmpty: boolean;
  skeletonHeight: string;
  children: ReactNode;
}

function GroupSection({
  id,
  title,
  count,
  action,
  query,
  isEmpty,
  skeletonHeight,
  children,
}: GroupSectionProps) {
  return (
    <section aria-labelledby={id}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex items-baseline gap-2">
          <h2 id={id} className="m-0 text-base font-semibold text-[var(--ink-1)]">
            {title}
          </h2>
          {count !== undefined ? (
            <span className={shared.mono + ' text-sm text-[var(--ink-4)]'}>共 {count} 条</span>
          ) : null}
        </div>
        {action}
      </div>
      {query.isPending ? (
        <div className="mt-4">
          <Skeleton lines={3} lineHeight={skeletonHeight} />
        </div>
      ) : null}
      {query.isError ? (
        <div className="mt-4">
          <ErrorState
            title={title + '搜索失败'}
            description={query.error instanceof Error ? query.error.message : '请稍后重试。'}
            onRetry={() => void query.refetch()}
            retrying={query.isFetching}
          />
        </div>
      ) : null}
      {isEmpty ? <p className="mt-4 text-sm text-[var(--ink-4)]">没有匹配的{title}。</p> : null}
      {children}
    </section>
  );
}

interface CatalogRow {
  key: string;
  to: string;
  title: string;
  subtitle: string;
  meta?: string;
}

function CatalogList({ rows }: { rows: CatalogRow[] }) {
  if (rows.length === 0) return null;
  return (
    <ul
      className={
        shared.sheet + ' mt-4 list-none divide-y divide-[var(--line-1)] p-0 overflow-hidden'
      }
    >
      {rows.map((row) => (
        <li key={row.key} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5">
          <div className="min-w-0">
            <Link
              className="font-medium text-[var(--ink-1)] underline-offset-2 hover:underline"
              to={row.to}
            >
              {row.title}
            </Link>
            <p className={shared.mono + ' m-0 mt-0.5 text-xs text-[var(--ink-4)]'}>
              {row.subtitle}
            </p>
          </div>
          {row.meta ? (
            <span className={shared.mono + ' text-xs text-[var(--ink-3)]'}>{row.meta}</span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

export function SearchPage() {
  const [params, setParams] = useSearchParams();
  const q = (params.get('q') ?? '').trim();
  const type = parseType(params.get('type'));
  const page = Math.max(1, Number(params.get('page')) || 1);
  const [draft, setDraft] = useState(q);
  useEffect(() => setDraft(q), [q]);

  // queryKey 不包含 type：切换分组只改 URL，不重复发请求。
  const demosQuery = useQuery({
    queryKey: ['search', 'demos', q, page],
    queryFn: async (): Promise<DemoList> => {
      const response = await listDemos({ q, page, pageSize: PAGE_SIZE });
      if (response.status !== 200) throw new Error('搜索失败（' + response.status + '）');
      return response.data;
    },
    enabled: q !== '',
  });
  const modelsQuery = useQuery({
    queryKey: ['search', 'models'],
    queryFn: async (): Promise<Model[]> => {
      const response = await listModels();
      if (response.status !== 200) throw new Error('模型目录加载失败（' + response.status + '）');
      return response.data.items;
    },
    enabled: q !== '',
  });
  const classificationsQuery = useQuery({
    queryKey: ['search', 'classifications'],
    queryFn: async (): Promise<ClassificationCatalog> => {
      const response = await listClassifications();
      if (response.status !== 200) throw new Error('分类目录加载失败（' + response.status + '）');
      return response.data;
    },
    enabled: q !== '',
  });

  const needle = q.toLowerCase();
  const matchedModels = useMemo(
    () => (q === '' ? [] : (modelsQuery.data ?? []).filter((m) => matchesModel(m, needle))),
    [modelsQuery.data, needle, q],
  );
  const dimensionLabels = useMemo(
    () => new Map((classificationsQuery.data?.dimensions ?? []).map((d) => [d.dimension, d.label])),
    [classificationsQuery.data],
  );
  const matchedClassifications = useMemo(() => {
    if (q === '' || !classificationsQuery.data) return [];
    return classificationsQuery.data.items.filter((item) =>
      matchesClassification(item, dimensionLabels.get(item.dimension) ?? item.dimension, needle),
    );
  }, [classificationsQuery.data, dimensionLabels, needle, q]);

  const visibleDemos = demosQuery.data ? demosQuery.data.items.slice(0, PAGE_SIZE) : [];
  const modelRows: CatalogRow[] = matchedModels.slice(0, PAGE_SIZE).map((m) => ({
    key: m.slug,
    to: '/models/' + encodeURIComponent(m.slug),
    title: m.name,
    subtitle: (m.vendor || '厂商未标注') + ' · ' + m.slug,
    meta: m.aliases?.length ? '别名：' + m.aliases.join(' / ') : undefined,
  }));
  const classificationRows: CatalogRow[] = matchedClassifications
    .slice(0, PAGE_SIZE)
    .map((item) => ({
      key: item.dimension + ':' + item.slug,
      to: '/classifications/' + item.dimension + '/' + encodeURIComponent(item.slug),
      title: item.label,
      subtitle: (dimensionLabels.get(item.dimension) ?? item.dimension) + ' · ' + item.slug,
      meta: item.demoCount + ' 个作品',
    }));

  function submit(event: FormEvent) {
    event.preventDefault();
    const next = new URLSearchParams();
    if (draft.trim() !== '') next.set('q', draft.trim());
    if (type !== 'all') next.set('type', type);
    setParams(next);
  }

  function clearSearch() {
    setDraft('');
    setParams(new URLSearchParams());
  }

  function updateParam(key: 'type' | 'page', value: string | null) {
    const next = new URLSearchParams(params);
    if (value === null) next.delete(key);
    else next.set(key, value);
    setParams(next);
  }

  return (
    <Page title="搜索" description={q ? '关键词：' + q : '按关键词搜索公开作品、模型与分类。'}>
      <div className={'mt-6 ' + shared.searchHero}>
        <form className="flex items-end gap-2" onSubmit={submit} role="search">
          <label className="flex flex-1 flex-col gap-1 text-sm text-[var(--ink-2)]">
            关键词
            <Input
              fullWidth
              type="search"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder="作品、模型或分类里的词"
              maxLength={100}
              aria-label="搜索作品"
            />
          </label>
          <Button type="submit" primary>
            搜索
          </Button>
          {q !== '' ? (
            <Button type="button" onClick={clearSearch}>
              清除
            </Button>
          ) : null}
        </form>
      </div>

      {q === '' ? (
        <div className="mt-6">
          <EmptyState
            title="还没有搜索"
            description="输入关键词后按搜索。"
            action={
              <Link className={shared.textLink} to="/demos">
                去作品库
              </Link>
            }
          />
        </div>
      ) : (
        <>
          <div
            className="mt-6 flex flex-wrap items-center gap-2"
            role="group"
            aria-label="结果分组"
          >
            {TYPE_OPTIONS.map((option) => (
              <Button
                key={option.value}
                type="button"
                primary={type === option.value}
                aria-pressed={type === option.value}
                onClick={() => updateParam('type', option.value === 'all' ? null : option.value)}
              >
                {option.label}
              </Button>
            ))}
          </div>

          <div className="mt-6 space-y-10">
            {type === 'all' || type === 'demos' ? (
              <GroupSection
                id="search-demos-heading"
                title="作品"
                count={demosQuery.data?.total}
                action={
                  type === 'all' && demosQuery.data && demosQuery.data.total > 0 ? (
                    <Link className={shared.textLink} to={'/demos?q=' + encodeURIComponent(q)}>
                      查看全部作品
                    </Link>
                  ) : null
                }
                query={demosQuery}
                isEmpty={Boolean(demosQuery.data && visibleDemos.length === 0)}
                skeletonHeight="h-24"
              >
                {demosQuery.data && visibleDemos.length > 0 ? (
                  <>
                    <div className="mt-2">
                      <DemoResultList items={visibleDemos} signature={`${q}|${page}`} view="grid" />
                    </div>
                    {type === 'demos' ? (
                      <div className="mt-4 flex justify-end">
                        <Pagination
                          page={demosQuery.data.page}
                          pageCount={Math.max(
                            1,
                            Math.ceil(demosQuery.data.total / demosQuery.data.pageSize),
                          )}
                          onPageChange={(p) => updateParam('page', p <= 1 ? null : String(p))}
                          disabled={demosQuery.isFetching}
                        />
                      </div>
                    ) : null}
                  </>
                ) : null}
              </GroupSection>
            ) : null}

            {type === 'all' || type === 'models' ? (
              <GroupSection
                id="search-models-heading"
                title="模型"
                count={modelsQuery.data ? matchedModels.length : undefined}
                action={
                  modelsQuery.data && matchedModels.length > 0 ? (
                    <Link className={shared.textLink} to="/models">
                      查看全部模型
                    </Link>
                  ) : null
                }
                query={modelsQuery}
                isEmpty={Boolean(modelsQuery.data && modelRows.length === 0)}
                skeletonHeight="h-12"
              >
                <CatalogList rows={modelRows} />
              </GroupSection>
            ) : null}

            {type === 'all' || type === 'classifications' ? (
              <GroupSection
                id="search-classifications-heading"
                title="分类"
                count={classificationsQuery.data ? matchedClassifications.length : undefined}
                query={classificationsQuery}
                isEmpty={Boolean(classificationsQuery.data && classificationRows.length === 0)}
                skeletonHeight="h-12"
              >
                <CatalogList rows={classificationRows} />
              </GroupSection>
            ) : null}
          </div>
        </>
      )}
    </Page>
  );
}
