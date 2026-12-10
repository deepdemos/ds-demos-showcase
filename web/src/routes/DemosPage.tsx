import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import {
  Button,
  EmptyState,
  ErrorState,
  Input,
  Pagination,
  Select,
  Skeleton,
} from '@/components/ui';
import { Page } from '@/components/layout/page';
import { DemosFeaturedShowcase } from '@/features/demo/DemosFeaturedShowcase';
import {
  DemoResultList,
  DemoViewSwitcher,
  readDemoView,
  type DemoView,
} from '@/features/demo/demo-views';
import { DemosFilterPanel } from '@/features/demo/demos-filter-panel';
import shared from './public-pages.module.css';
import styles from './DemosPage.module.css';
import {
  listClassifications,
  listDemos,
  listModels,
  type ClassificationCatalog,
  type DemoList,
  type ListDemosParams,
  type Model,
} from '@/api';

const PAGE_SIZE = 12;

/** 结果区在加载中 / 还没有数据时先空着：它要保持挂载，换一批时的离场旧卡才有地方画。 */
const NO_ITEMS: never[] = [];

/** 四个可筛维度。顺序与契约里的参数顺序一致。 */
const FACETS = ['genre', 'technique', 'subject', 'model'] as const;
type Facet = (typeof FACETS)[number];

/**
 * 从 URL 读一个维度的选中值。
 *
 * 去重是必须的：用户可以手改 URL 写出 `?genre=game&genre=game`，不去重会让
 * 「已选 1」显示成 2，也让请求里的数组带重复项。
 */
function readFacet(params: URLSearchParams, facet: Facet): string[] {
  const raw = params.getAll(facet).flatMap((v) => v.split(','));
  return [...new Set(raw.map((v) => v.trim()).filter((v) => v !== ''))];
}

async function fetchCatalog(): Promise<ClassificationCatalog> {
  const response = await listClassifications();
  if (response.status === 200) return response.data;
  throw new Error(`筛选项目录加载失败（HTTP ${response.status}）`);
}

/** 模型筛选的候选：只取 active——候选 / 退役模型不该出现在筛选器里。 */
async function fetchModels(): Promise<Model[]> {
  const response = await listModels({ status: 'active' });
  if (response.status === 200) return response.data.items;
  throw new Error(`模型目录加载失败（HTTP ${response.status}）`);
}

/** 页码只认正整数，其余一律回第 1 页——URL 是用户能改的，不能假设它干净。 */
function readPage(raw: string | null): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 ? n : 1;
}

// 排序口径写在标题下面：用户需要知道「为什么这几个排在最前」。
const SORT_NOTES: Record<SortMode, string> = {
  latest: '按发布时间从新到旧。',
  hot: '按热度排序：浏览数 + 2 × 下载数 + 评分人数。',
  random: '随机发现——同一轮里翻页不重复，换一批会重新抽。',
};

const SORTS = ['latest', 'hot', 'random'] as const;
type SortMode = (typeof SORTS)[number];

function readSort(raw: string | null): SortMode {
  return (SORTS as readonly string[]).includes(raw ?? '') ? (raw as SortMode) : 'latest';
}

const SORT_OPTIONS = [
  { value: 'latest', label: '最新发布' },
  { value: 'hot', label: '热度' },
  { value: 'random', label: '随机发现' },
] as const;

// seed 决定「这一轮随机」是哪一轮。它必须进 URL：翻页、刷新、后退都要落在同一轮上，
// 否则下一页会与上一页重叠或漏项（SCH-007）。
function readSeed(raw: string | null): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 && n <= 2147483647 ? n : 1;
}

async function fetchDemos(
  page: number,
  q: string,
  facets: Record<Facet, string[]>,
  sort: SortMode,
  seed: number,
): Promise<DemoList> {
  const picked: Pick<ListDemosParams, Facet> = {};
  for (const facet of FACETS) {
    // 空数组不传：与 q 同理，空值进请求只会让缓存键多分一份。
    if (facets[facet].length > 0) picked[facet] = facets[facet];
  }
  const response = await listDemos({
    page,
    pageSize: PAGE_SIZE,
    sort,
    // seed 只在随机序下有意义；带上它才能让翻页接着同一轮抽样（SCH-007）。
    ...(sort === 'random' ? { seed } : {}),
    // 空串不传：URL 里带一个空 q 会让缓存键多分出一份，也让「清空搜索」看起来没生效。
    ...(q ? { q } : {}),
    ...picked,
  });
  if (response.status === 200) return response.data;
  // 不把后端返回的 message 直接抛给界面：它可能带内部细节。
  throw new Error(`列表加载失败（HTTP ${response.status}）`);
}

export function DemosPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const page = readPage(searchParams.get('page'));
  // 搜索词放 URL：这样搜到的页面能分享、刷新不丢、浏览器后退能回到上一次搜索。
  const q = (searchParams.get('q') ?? '').trim();
  const [draft, setDraft] = useState(q);
  // 维度筛选条件。每次渲染从 URL 重算，不单独存 state——URL 是唯一事实源，
  // 否则「后退」之后勾选框会与地址栏说的不是一回事。
  const facets: Record<Facet, string[]> = {
    genre: readFacet(searchParams, 'genre'),
    technique: readFacet(searchParams, 'technique'),
    subject: readFacet(searchParams, 'subject'),
    model: readFacet(searchParams, 'model'),
  };
  const activeFacets = FACETS.reduce((n, f) => n + facets[f].length, 0);
  const sort = readSort(searchParams.get('sort'));
  const seed = readSeed(searchParams.get('seed'));
  // 摆放方式也放 URL：分享出去的链接落在同一副样子上，后退能回到上一种摆法。
  const view = readDemoView(searchParams.get('view'));

  // URL 变了（后退、点链接）就把输入框同步过来；否则输入框会停在旧词上，
  // 看起来像「搜索没生效」。
  useEffect(() => {
    setDraft(q);
  }, [q]);

  const { data, isPending, isError, error, refetch, isFetching } = useQuery({
    // 缓存键里带上筛选条件：不带的话，切换筛选会先显示上一组结果的缓存
    // （看起来像「点了没反应」），再闪成新结果。
    queryKey: [
      'demos',
      page,
      q,
      sort,
      seed,
      facets.genre,
      facets.technique,
      facets.subject,
      facets.model,
    ],
    queryFn: () => fetchDemos(page, q, facets, sort, seed),
  });

  const catalog = useQuery({
    queryKey: ['classifications'],
    queryFn: fetchCatalog,
    staleTime: 5 * 60 * 1000,
  });

  const models = useQuery({
    queryKey: ['models'],
    queryFn: fetchModels,
    staleTime: 5 * 60 * 1000,
  });

  const toggleFacet = (facet: Facet, slug: string, checked: boolean) => {
    const params = new URLSearchParams(searchParams);
    const next = checked ? [...facets[facet], slug] : facets[facet].filter((s) => s !== slug);
    params.delete(facet);
    for (const value of next) params.append(facet, value);
    // 换筛选必须回第 1 页：停在第 3 页会得到一片空白，看起来像筛不到。
    params.delete('page');
    setSearchParams(params);
  };

  const clearFacets = () => {
    const params = new URLSearchParams(searchParams);
    for (const facet of FACETS) params.delete(facet);
    params.delete('page');
    setSearchParams(params);
  };

  // 「清除搜索」出现在两处：工具栏和搜不到时的空态。
  // 写一份而不是两处各写一遍：空态那边的动作如果漏了 delete('page')，
  // 用户会在第 3 页看到「没有匹配的作品」，点了清除还是空的。
  const clearSearch = () => {
    setDraft('');
    const params = new URLSearchParams(searchParams);
    params.delete('q');
    params.delete('page');
    setSearchParams(params);
  };

  const changeView = (next: DemoView) => {
    const params = new URLSearchParams(searchParams);
    if (next === 'grid') params.delete('view');
    else params.set('view', next);
    setSearchParams(params);
  };

  const goToPage = (next: number) => {
    const params = new URLSearchParams(searchParams);
    if (next <= 1) params.delete('page');
    else params.set('page', String(next));
    setSearchParams(params);
  };

  // 换排序必须回第 1 页（SCH-010）：停在第 3 页再换序，看到的是新一轮的第 3 页。
  // 切到 random 时换一个新种子——「随机发现」要真的换一批，而不是同一批换个顺序。
  const changeSort = (next: SortMode) => {
    const params = new URLSearchParams(searchParams);
    if (next === 'latest') params.delete('sort');
    else params.set('sort', next);
    if (next === 'random') params.set('seed', String(Math.floor(Math.random() * 2147483647)));
    else params.delete('seed');
    params.delete('page');
    setSearchParams(params);
  };

  const submitSearch = (event: React.FormEvent) => {
    event.preventDefault();
    const params = new URLSearchParams(searchParams);
    const next = draft.trim();
    if (next) params.set('q', next);
    else params.delete('q');
    // 换搜索词必须回第 1 页：停在第 3 页会得到一片空白，看起来像搜不到。
    params.delete('page');
    setSearchParams(params);
  };

  // 顶部快捷形态胶囊：只列当前有公开作品的形态项；再点当前已选胶囊则回到「全部」。
  const quickGenres = (catalog.data?.items ?? []).filter(
    (c) => c.dimension === 'genre' && c.demoCount > 0,
  );
  const activeQuickGenre = facets.genre.length === 1 ? facets.genre[0] : '';

  const selectQuickGenre = (slug: string) => {
    const params = new URLSearchParams(searchParams);
    params.delete('genre');
    if (slug && activeQuickGenre !== slug) params.append('genre', slug);
    params.delete('page');
    setSearchParams(params);
  };

  // 结果集的指纹：页码 / 搜索词 / 排序 / 筛选。它一变就是「换了一批」，归档动效（M-04）由此触发。
  const signature = [
    page,
    q,
    sort,
    seed,
    facets.genre,
    facets.technique,
    facets.subject,
    facets.model,
  ]
    .map((part) => (Array.isArray(part) ? part.join(',') : String(part)))
    .join('|');

  // 已选条件的 chip 标签：分类维度查目录项的 label，模型维度查模型名；缺项回落 slug。
  const activeChips = FACETS.flatMap((facet) =>
    facets[facet].map((slug) => ({
      facet,
      slug,
      label:
        facet === 'model'
          ? (models.data?.find((m) => m.slug === slug)?.name ?? slug)
          : (catalog.data?.items.find((c) => c.dimension === facet && c.slug === slug)?.label ??
            slug),
    })),
  );

  return (
    <Page
      title="作品库"
      description={(q ? `搜索「${q}」，` : '') + SORT_NOTES[sort]}
      actions={data ? <span className={styles.headerMeta}>共 {data.total} 件</span> : undefined}
    >
      {/* 顶部精选展窗 + 为你推荐条：仅复用当页列表与推荐查询，不额外触发 listDemos。 */}
      <div className={styles.recSlot}>
        <DemosFeaturedShowcase
          pageDemos={data?.items ?? []}
          showCarousel={!q && activeFacets === 0 && page === 1}
        />
      </div>

      {/* 无框单基线工具条：左侧形态快捷胶囊 + 右侧排序与搜索。 */}
      <div className={styles.toolbar}>
        {quickGenres.length > 0 ? (
          <div className={styles.segmented} role="group" aria-label="按形态筛选">
            <Button
              type="button"
              inline
              className={styles.segmentedBtn}
              aria-pressed={facets.genre.length === 0}
              disabled={isFetching}
              onClick={() => selectQuickGenre('')}
            >
              全部
            </Button>
            {quickGenres.map((c) => (
              <Button
                key={c.slug}
                type="button"
                inline
                className={styles.segmentedBtn}
                aria-pressed={activeQuickGenre === c.slug}
                disabled={isFetching}
                onClick={() => selectQuickGenre(c.slug)}
              >
                <span>{c.label}</span>
                <span className={styles.segmentedCount}>{c.demoCount}</span>
              </Button>
            ))}
          </div>
        ) : null}

        <div className={styles.toolbarEnd}>
          <DemoViewSwitcher value={view} onChange={changeView} />

          {/* 排序：三种口径（SCH-006）。放 URL 里，刷新/后退都保持同一个视角。 */}
          <div className={styles.sortWrap}>
            <label htmlFor="demos-sort" className="sr-only">
              排序
            </label>
            <Select
              id="demos-sort"
              value={sort}
              options={SORT_OPTIONS}
              onChange={(next) => changeSort(next as SortMode)}
            />
          </div>

          <form className={styles.searchForm} onSubmit={submitSearch} role="search">
            <Input
              type="search"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="标题或简介里的词"
              maxLength={100}
              aria-label="搜索作品"
              className={styles.searchInputWrap}
              inputClassName={styles.searchInput}
            />
            <Button type="submit" primary>
              搜索
            </Button>
            {q ? (
              <Button type="button" onClick={clearSearch}>
                清除
              </Button>
            ) : null}
          </form>
        </div>
      </div>

      {/* 已选条件条：只在真的有筛选时出现；移除一枚 chip 与取消勾选同一条路径（都回第 1 页）。 */}
      {activeFacets > 0 ? (
        <div className={styles.activeBar}>
          <span className={styles.activeLabel}>已选</span>
          {activeChips.map(({ facet, slug, label }) => (
            <span key={facet + ':' + slug} className={shared.chip}>
              <span>{label}</span>
              <Button
                type="button"
                inline
                className={shared.chipRemove}
                aria-label={'移除筛选 ' + label}
                onClick={() => toggleFacet(facet, slug, false)}
              >
                ×
              </Button>
            </span>
          ))}
          <Button type="button" inline onClick={clearFacets}>
            清除筛选
          </Button>
        </div>
      ) : null}

      {/*
        筛选器只在目录读到之后出现：目录没来时给出一个空壳会让人以为「一个都筛不了」。
        只列「至少有一件作品在用」（demoCount > 0）或「当前已选中」的词条——
        92 条里大半是 0，全列出来会把筛选器变成一面墙。
      */}
      {catalog.data ? (
        <DemosFilterPanel
          catalog={catalog.data}
          models={models.data}
          facets={facets}
          activeCount={activeFacets}
          disabled={isFetching}
          onToggle={toggleFacet}
        />
      ) : null}

      {isPending && (
        <div className={styles.stateWrap}>
          <Skeleton lines={6} lineHeight="h-24" />
        </div>
      )}

      {isError && (
        <div className={styles.stateWrap}>
          <ErrorState
            title="作品列表加载失败"
            description={error instanceof Error ? error.message : undefined}
            onRetry={() => void refetch()}
            retrying={isFetching}
          />
        </div>
      )}

      {data &&
        data.items.length === 0 &&
        (q ? (
          <div className={styles.stateWrap}>
            <EmptyState
              title="没有匹配的作品"
              description={`「${q}」没有匹配到任何作品。换个词，或者清除搜索看全部。`}
              action={
                <Button type="button" onClick={clearSearch}>
                  清除搜索
                </Button>
              }
            />
          </div>
        ) : (
          <div className={styles.stateWrap}>
            <EmptyState
              title="还没有公开的作品"
              description="第一个作品发布并通过审核后，会出现在这里。"
            />
          </div>
        ))}

      {/* 结果区常驻（加载中 / 空结果时只是空着）：换一批时旧卡的离场余影画在这里 */}
      <DemoResultList
        items={data?.items ?? NO_ITEMS}
        signature={signature}
        view={view}
        hidden={!data || data.items.length === 0}
      />

      {data && data.items.length > 0 ? (
        <div className={styles.resultBar}>
          <span className={styles.resultCount}>共 {data.total} 个作品</span>

          <Pagination
            page={data.page}
            pageCount={Math.max(1, Math.ceil(data.total / data.pageSize))}
            onPageChange={goToPage}
            disabled={isFetching}
          />
        </div>
      ) : null}
    </Page>
  );
}
