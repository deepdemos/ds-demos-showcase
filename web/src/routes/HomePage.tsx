import { useMemo, useState, type CSSProperties } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Button, Icon, Skeleton, type IconName } from '@/components/ui';
import {
  listClassifications,
  listDemos,
  listFeaturedDemos,
  type ClassificationCatalog,
  type DemoList,
  type DemoSummary,
  type PublicFeaturedList,
} from '@/api';
import { DemoCard, authorLabel, demoTypeLabel, isRunnable } from '@/features/demo/demo-card';
import { requestExplorePreload } from '@/features/explore/preload';
import { pinPaletteFor } from '@/features/demo/FrostedStackFolder';
import {
  useArchiveStack,
  VISIBLE_STACK_SLOTS,
  type ArchiveEntry,
} from '@/features/demo/HomeArchiveHero';
import { HomeArchiveStage } from '@/features/demo/HomeArchiveStage';
import { useAuth } from '@/features/auth/AuthContext';
import shared from './public-pages.module.css';
import styles from './HomePage.module.css';

const ACTION_LINK_CLS =
  'border-b border-transparent pb-0.5 text-[var(--fs-small)] font-medium text-[var(--ink-3)] no-underline transition-colors hover:border-[var(--line-3)] hover:text-[var(--ink-1)]';

// 只有明确准备进入探索页的操作才预加载；停留、空闲与首屏查询完成都不触发。
const EXPLORE_INTENT_HANDLERS = {
  onPointerEnter: () => void requestExplorePreload('low'),
  onPointerDown: () => void requestExplorePreload('low'),
  onFocus: () => void requestExplorePreload('low'),
  onClick: () => void requestExplorePreload('low'),
};

const hasCover = (demo: DemoSummary) => Boolean(demo.coverUrl && demo.coverUrl.trim().length > 0);

function pickRepresentativeDemo(
  demos: readonly DemoSummary[],
  dimension: string | null,
  slug: string | null,
  fallbackIndex: number,
): DemoSummary | null {
  if (demos.length === 0) return null;
  if (dimension && slug) {
    const matched = demos.filter((d) =>
      (d.classifications ?? []).some((c) => c.dimension === dimension && c.slug === slug),
    );
    const withCover = matched.find(hasCover);
    if (withCover) return withCover;
    // 同类作品无封面时保留其真实题名，交由磨砂标本内页呈现，不混用别类作品封面。
    if (matched[0]) return matched[0];
  }
  const covers = demos.filter(hasCover);
  if (covers.length > 0) return covers[fallbackIndex % covers.length];
  if (dimension && slug) return null;
  return demos[fallbackIndex % demos.length] ?? null;
}

/** 前盖第三行：作者 · 评分。老服务端不带作者字段时退回「维度 · 日期」。 */
function flapSubtitle(demo: DemoSummary, dimensionLabel: string): string {
  if (demo.author) {
    const rating =
      demo.rating && demo.rating.count > 0 ? `${demo.rating.average.toFixed(1)} 分` : '未评分';
    return `${authorLabel(demo.author)} · ${rating}`;
  }
  return [dimensionLabel, new Date(demo.createdAt).toLocaleDateString('zh-CN')]
    .filter(Boolean)
    .join(' · ');
}

/** 前盖第四行的胶囊：可运行 + 技术（最多两枚）；没有技术分类就用其余分类补，再没有就写作品类型。 */
function flapPills(demo: DemoSummary, ownLabel: string): string[] {
  const pills: string[] = [];
  if (isRunnable(demo.demoType)) pills.push('可运行');
  const classifications = demo.classifications ?? [];
  const techniques = classifications.filter((c) => c.dimension === 'technique');
  const fills =
    techniques.length > 0 ? techniques : classifications.filter((c) => c.label !== ownLabel);
  for (const item of fills) {
    if (pills.length >= 3) break;
    if (!pills.includes(item.label)) pills.push(item.label);
  }
  if (pills.length === 0) {
    const type = demoTypeLabel(demo.demoType);
    if (type) pills.push(type);
  }
  return pills;
}

/**
 * 一只夹子前盖的四行：分类与件数、代表作品的题名、作者与评分、胶囊——
 * 读者先被卡片吸引，再沿着前盖认出它是什么。
 */
function makeArchiveEntry(
  meta: Omit<ArchiveEntry, 'folderItem'>,
  demo: DemoSummary | null,
): ArchiveEntry {
  const { id, code, label, dimensionLabel, count } = meta;
  return {
    ...meta,
    folderItem: {
      id,
      code,
      kicker: count > 0 ? `${label} · ${count} 件` : label,
      title: demo?.title ?? label,
      subtitle: demo
        ? flapSubtitle(demo, dimensionLabel)
        : count > 0
          ? `${dimensionLabel} · 共 ${count} 件`
          : dimensionLabel,
      tags: demo ? flapPills(demo, label) : [],
      coverUrl: demo && hasCover(demo) ? demo.coverUrl : null,
      pinChar: label.trim().slice(0, 1) || '作',
      pinColors: pinPaletteFor(id),
    },
  };
}

function buildArchiveData(
  demos: readonly DemoSummary[],
  totalDemos: number | undefined,
  catalog: ClassificationCatalog | undefined,
) {
  const dimLabels = new Map((catalog?.dimensions ?? []).map((d) => [d.dimension, d.label]));
  const allCount = totalDemos ?? demos.length;
  const allEntry = makeArchiveEntry(
    {
      id: 'all',
      code: 'ARC · 00',
      label: '全部作品',
      dimensionLabel: '全站精选',
      count: allCount,
      href: '/demos',
    },
    pickRepresentativeDemo(demos, null, null, 0),
  );

  const activeItems = (catalog?.items ?? [])
    .filter((item) => item.demoCount > 0)
    .slice()
    .sort((a, b) => b.demoCount - a.demoCount || a.label.localeCompare(b.label, 'zh-CN'));

  const categoryEntries = activeItems.map((item, idx) =>
    makeArchiveEntry(
      {
        id: `${item.dimension}:${item.slug}`,
        code: `CAT · ${String(idx + 1).padStart(2, '0')}`,
        label: item.label,
        dimension: item.dimension,
        slug: item.slug,
        dimensionLabel: dimLabels.get(item.dimension) ?? item.dimension,
        count: item.demoCount,
        href: `/demos?${item.dimension}=${encodeURIComponent(item.slug)}`,
      },
      pickRepresentativeDemo(demos, item.dimension, item.slug, idx + 1),
    ),
  );

  const columns = (catalog?.dimensions ?? [])
    .map((dim) => ({
      dimension: dim.dimension,
      label: dim.label,
      items: categoryEntries.filter((entry) => entry.dimension === dim.dimension).slice(0, 6),
    }))
    .filter((col) => col.items.length > 0);

  const entries: ArchiveEntry[] = [allEntry, ...categoryEntries];
  for (let i = 1; entries.length < VISIBLE_STACK_SLOTS; i += 1) {
    const code = `ARC · ${String(i).padStart(2, '0')}`;
    entries.push(
      makeArchiveEntry(
        {
          id: `pad-${i}`,
          code,
          label: '精选档案',
          dimensionLabel: '档案层',
          count: allCount,
          href: '/demos',
        },
        pickRepresentativeDemo(demos, null, null, i),
      ),
    );
  }

  return {
    entries,
    columns,
    drawerCategories: categoryEntries.slice(0, 4),
    tabEntries: [allEntry, ...categoryEntries.slice(0, 7)],
  };
}

/** 首屏的灯：桌面保持近白，光感来自偏右上方的一盏台灯。不再有铺满整屏的封面色雾——纸是暖的，不该被染成冷蓝。
 *  这一层不裁切：台面网格要向上多铺一段，M-12「归位」时才不会在顶端露底。 */
function HomeHeroLamp() {
  return (
    <div className="pointer-events-none absolute inset-0 z-0" aria-hidden="true">
      <div className={styles.heroLamp} />
      <div className={styles.heroDeskGrid} />
    </div>
  );
}

interface DeskEntry {
  to: string;
  label: string;
  icon: IconName;
  accent?: boolean;
}

// 首页：台灯 + 3D 磨砂 PP 档案叠堆 + 无框编辑式索引 + 首屏之下磨砂档案抽屉。
// 入口按登录态分叉——未登录给登录，已登录给投稿；拉取 12 条最新作品兼顾代表封面与抽屉就地切换。
export function HomePage() {
  const { me } = useAuth();
  const [drawerTabId, setDrawerTabId] = useState('latest');

  const featured = useQuery({
    queryKey: ['home-featured'],
    queryFn: async (): Promise<PublicFeaturedList> => {
      try {
        const response = await listFeaturedDemos();
        if (response.status === 200) return response.data;
      } catch {
        // CUR-007：精选加载失败或返回非 JSON 时静默降级为隐藏该区块，不影响首页使用。
      }
      return { items: [] };
    },
  });
  const latest = useQuery({
    queryKey: ['home-latest'],
    queryFn: async (): Promise<DemoList> => {
      const response = await listDemos({ sort: 'latest', page: 1, pageSize: 12 });
      if (response.status !== 200) throw new Error('加载失败（' + response.status + '）');
      return response.data;
    },
  });

  // 与作品库 / 分类页同一个目录缓存键：进过作品库再回首页，索引不必重新请求。
  const catalog = useQuery({
    queryKey: ['classifications'],
    queryFn: async (): Promise<ClassificationCatalog> => {
      const response = await listClassifications();
      if (response.status !== 200) throw new Error('分类目录加载失败（' + response.status + '）');
      return response.data;
    },
    staleTime: 5 * 60 * 1000,
  });

  const latestItems = useMemo(() => latest.data?.items ?? [], [latest.data?.items]);
  const totalDemos = latest.data?.total;

  const { entries, columns, drawerCategories, tabEntries } = useMemo(
    () => buildArchiveData(latestItems, totalDemos, catalog.isError ? undefined : catalog.data),
    [latestItems, totalDemos, catalog.data, catalog.isError],
  );

  const stack = useArchiveStack(entries);

  // 后层压着的档案：队首后面三只夹子的代表封面，虚焦成舞台周围的色块，最多三张
  const pressedCovers = useMemo(() => {
    const urls: string[] = [];
    for (const slotItem of [...stack.slots].sort((a, b) => a.slot - b.slot)) {
      if (slotItem.slot === 0 || slotItem.returning) continue;
      const url = stack.entryMap.get(slotItem.entryId)?.folderItem.coverUrl;
      if (url && !urls.includes(url)) urls.push(url);
      if (urls.length === 3) break;
    }
    return urls;
  }, [stack.slots, stack.entryMap]);

  // 桌面上的物件入口：放大镜找、印章投、回形针收、铅笔改。个人档案那两件未登录时由 /me 布层带去登录。
  const deskEntries: DeskEntry[] = [
    { to: '/search', label: '搜索', icon: 'search' },
    me
      ? { to: '/submit', label: '投稿', icon: 'upload', accent: true }
      : { to: '/login', label: '登录', icon: 'user' },
    { to: '/me/collections', label: '收藏夹', icon: 'bookmark' },
    { to: '/me/demos', label: '我的作品', icon: 'edit' },
  ];

  const activeDrawer = drawerCategories.find((e) => e.id === drawerTabId) ?? null;
  const activeTabId = activeDrawer?.id ?? 'latest';

  const drawerDemos = useMemo(() => {
    if (!activeDrawer?.dimension || !activeDrawer.slug) return latestItems.slice(0, 6);
    return latestItems
      .filter((d) =>
        (d.classifications ?? []).some(
          (c) => c.dimension === activeDrawer.dimension && c.slug === activeDrawer.slug,
        ),
      )
      .slice(0, 6);
  }, [activeDrawer, latestItems]);

  return (
    <div>
      <section className="relative w-full overflow-x-clip" aria-labelledby="home-title">
        <HomeHeroLamp />

        <div className={styles.homeHero}>
          <HomeArchiveStage entries={entries} stack={stack} covers={pressedCovers} />

          <div className={styles.homeIndex}>
            <h1 className={styles.homeTitle} id="home-title">
              <span>DeepDemos 展示</span>
              <em lang="en" aria-hidden="true">
                Selected Demos
              </em>
            </h1>

            <p className="pp-mono-label mt-3.5 mb-0 flex items-center justify-center gap-2 text-[var(--ink-4)] lg:justify-start">
              <span>CURATED INDEX</span>
              {typeof totalDemos === 'number' ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span>共 {totalDemos} 件作品</span>
                </>
              ) : null}
            </p>

            {catalog.isPending ? (
              <div className="mt-7">
                <Skeleton lines={3} />
              </div>
            ) : null}

            {!catalog.isError && columns.length > 0 ? (
              <>
                <div
                  className={styles.indexCols}
                  style={{ '--index-cols': Math.min(columns.length, 3) } as CSSProperties}
                >
                  {columns.map((column) => (
                    <div key={column.dimension} className="min-w-0">
                      <p className="m-0 mb-2.5 whitespace-nowrap text-xs tracking-[0.04em] text-[var(--ink-4)]">
                        {column.label}
                      </p>
                      <ul className="m-0 list-none p-0" aria-label={column.label}>
                        {column.items.map((entry) => (
                          <li key={entry.id}>
                            <Link
                              to={entry.href}
                              className={'group ' + styles.indexItem}
                              aria-current={stack.activeId === entry.id ? 'true' : undefined}
                              onPointerEnter={() => stack.hoverSelect(entry.id)}
                              onPointerLeave={() => stack.abandonHover(entry.id)}
                              onFocus={() => stack.selectCategory(entry.id)}
                            >
                              <i className={styles.indexDot} aria-hidden="true" />
                              <span className="min-w-0 truncate">{entry.label}</span>
                              <span
                                className="pp-mono ml-auto shrink-0 text-xs tracking-[0.06em] text-[var(--ink-4)] transition-colors group-aria-[current=true]:text-[var(--signal-ink)]"
                                aria-label={`${entry.count} 件`}
                              >
                                {String(entry.count).padStart(2, '0')}
                              </span>
                            </Link>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>

                <div className={styles.indexTabs} role="group" aria-label="按分类切换档案">
                  {tabEntries.map((entry) => (
                    <Button
                      key={entry.id}
                      inline
                      className={'pp-ear ' + styles.indexTab}
                      aria-pressed={stack.activeId === entry.id}
                      onClick={() => stack.selectCategory(entry.id)}
                    >
                      {entry.label}
                    </Button>
                  ))}
                </div>
              </>
            ) : null}

            <ul className={styles.deskEntries} aria-label="搜索、投稿与个人档案入口">
              {deskEntries.map((entry) => (
                <li key={entry.label}>
                  <Link
                    to={entry.to}
                    className={
                      styles.deskEntry + (entry.accent ? ' ' + styles.deskEntryAccent : '')
                    }
                  >
                    <Icon name={entry.icon} size={15} />
                    <span>{entry.label}</span>
                  </Link>
                </li>
              ))}
            </ul>

            <div className="mt-[clamp(22px,3vh,32px)] flex flex-wrap items-center justify-center gap-x-[18px] gap-y-2.5 lg:justify-start">
              <Link to="/demos" className={`${shared.pillLink} ${shared.pillLinkPrimary}`}>
                浏览作品库 →
              </Link>
              {[
                ['/explore', '探索'],
                ['/rankings', '排行榜'],
                ['/models', '模型目录'],
              ].map(([to, label]) => (
                <Link
                  key={to}
                  to={to}
                  className={ACTION_LINK_CLS}
                  {...(to === '/explore' ? EXPLORE_INTENT_HANDLERS : {})}
                >
                  {label}
                </Link>
              ))}
            </div>
          </div>
        </div>
      </section>

      {featured.data && featured.data.items.length > 0 ? (
        <section
          className="pp-section-reveal mx-auto w-full max-w-[calc(var(--w-wide)+64px)] px-4 pt-6 sm:px-6 lg:px-8"
          aria-labelledby="home-featured-title"
        >
          <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h2
                id="home-featured-title"
                className="pp-serif m-0 text-xl font-medium tracking-[0.03em] text-[var(--ink-1)]"
              >
                精选作品
              </h2>
              <p className="m-0 mt-1 text-sm text-[var(--ink-3)]">
                管理员推荐作品；第一位为主展示位。
              </p>
            </div>
          </div>
          <ol className="m-0 grid list-none grid-cols-1 gap-5 p-0 sm:grid-cols-2 lg:grid-cols-3">
            {featured.data.items.map((item) => (
              <li key={item.demo.slug} className="flex flex-col gap-1.5">
                <p className="pp-mono m-0 text-xs font-medium tracking-[0.04em] text-[var(--ink-3)]">
                  {item.featuredOrder === 1 ? '主推精选' : '精选'}
                </p>
                <DemoCard demo={item.demo} />
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      <section
        className={`pp-section-reveal ${styles.archiveSection}`}
        aria-labelledby="home-latest-title"
      >
        <div className="mx-auto w-full max-w-[calc(var(--w-wide)+64px)] px-4 sm:px-6 lg:px-8">
          <div className={styles.drawerTabs} role="tablist" aria-label="档案抽屉分类切换">
            {[null, ...drawerCategories].map((entry, idx) => {
              const id = entry?.id ?? 'latest';
              const label = entry?.label ?? '最新上架';
              const selected = id === activeTabId;
              const tabCls = `pp-ear ${idx === 0 ? 'pp-ear--start ' : ''}${styles.drawerTab}${selected ? ` ${styles.drawerTabActive}` : ''}`;
              const codeCls = `pp-mono text-[11px] tracking-[0.08em] ${selected ? 'text-[var(--signal-ink)]' : 'text-[var(--ink-4)]'}`;
              return (
                <Button
                  key={id}
                  inline
                  role="tab"
                  id={`drawer-tab-${id}`}
                  aria-selected={selected}
                  aria-controls="home-drawer-panel"
                  className={tabCls}
                  onClick={() => setDrawerTabId(id)}
                >
                  <span className={codeCls}>{String(idx).padStart(2, '0')}</span>
                  <span className="min-w-0 whitespace-nowrap">{label}</span>
                  {selected ? (
                    <span
                      className="pointer-events-none absolute inset-x-3.5 bottom-[2px] h-[2.5px] rounded-full bg-[var(--signal)]"
                      aria-hidden="true"
                    />
                  ) : null}
                </Button>
              );
            })}
          </div>

          <div
            id="home-drawer-panel"
            role="tabpanel"
            aria-labelledby={`drawer-tab-${activeTabId}`}
            className={styles.drawerBody}
          >
            <div className="mb-6 flex flex-wrap items-baseline justify-between gap-3">
              <div>
                <h2
                  id="home-latest-title"
                  className="pp-serif m-0 text-2xl font-medium tracking-[0.03em] text-[var(--ink-1)]"
                >
                  {activeDrawer ? `${activeDrawer.label} 精选` : '最新上架'}
                </h2>
                <p className="m-0 mt-1 text-sm text-[var(--ink-3)]">
                  {activeDrawer
                    ? `${activeDrawer.dimensionLabel} · 共 ${activeDrawer.count} 件作品`
                    : '最近发布的作品。'}
                </p>
              </div>
              <Link className={shared.textLink} to={activeDrawer?.href ?? '/demos?sort=latest'}>
                查看全部 →
              </Link>
            </div>

            {latest.isPending ? <Skeleton lines={3} /> : null}
            {latest.isError ? (
              <p className="m-0 text-sm text-[var(--ink-3)]">
                最新作品暂时读不到，先去作品库看看。
              </p>
            ) : null}
            {latest.data && drawerDemos.length === 0 ? (
              !activeDrawer ? (
                <p className="m-0 text-sm text-[var(--ink-3)]">还没有公开作品。</p>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-3.5 rounded-[var(--r-lg)] border border-dashed border-[var(--paper-line-strong)] bg-[rgba(250,247,240,0.65)] px-5 py-4">
                  <p className="m-0 text-sm text-[var(--ink-3)]">
                    近期上架作品中暂无「{activeDrawer.label}」，前往分类页可查看全部{' '}
                    {activeDrawer.count} 件收录。
                  </p>
                  <Link className={shared.pillLink} to={activeDrawer.href}>
                    浏览「{activeDrawer.label}」全部作品 →
                  </Link>
                </div>
              )
            ) : null}
            {drawerDemos.length > 0 ? (
              <ul className="m-0 grid list-none grid-cols-1 gap-x-[26px] gap-y-6 p-0 sm:grid-cols-2 lg:grid-cols-3 lg:gap-y-8">
                {drawerDemos.map((demo) => (
                  <li key={demo.slug}>
                    <DemoCard demo={demo} />
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </div>
      </section>
    </div>
  );
}
