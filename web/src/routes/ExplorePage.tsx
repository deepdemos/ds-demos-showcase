import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Link } from 'react-router';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui';
import { Page, PageSection } from '@/components/layout/page';
import { DemoCard } from '@/features/demo/demo-card';
import {
  FrostedStackFolder,
  pinPaletteFor,
  type StackFolderItem,
} from '@/features/demo/FrostedStackFolder';
import { breakpointFor, stackCssVars } from '@/features/demo/stack-geometry';
import { listDemos, type DemoList, type DemoSummary } from '@/api';
import shared from './public-pages.module.css';
import styles from './ExplorePage.module.css';

const SIZE = 6;

async function load(sort: 'hot' | 'latest'): Promise<DemoList> {
  const response = await listDemos({ sort, page: 1, pageSize: SIZE });
  if (response.status !== 200) throw new Error('加载失败（' + response.status + '）');
  return response.data;
}

function DemoSection({
  title,
  description,
  query,
  moreTo,
}: {
  title: string;
  description: string;
  query: UseQueryResult<DemoList>;
  moreTo: string;
}) {
  return (
    <PageSection
      title={title}
      description={description}
      actions={
        <Link className={shared.textLink} to={moreTo}>
          查看全部
        </Link>
      }
    >
      {query.isPending ? <Skeleton lines={3} /> : null}
      {query.isError ? (
        <ErrorState
          title="加载失败"
          description={query.error instanceof Error ? query.error.message : '请稍后重试。'}
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
        />
      ) : null}
      {query.data && query.data.items.length === 0 ? (
        <EmptyState title="还没有作品" description="等作品发布后会出现在这里。" />
      ) : null}
      {query.data && query.data.items.length > 0 ? (
        <ul className="m-0 grid list-none grid-cols-1 gap-x-4 gap-y-7 p-0 sm:grid-cols-2 sm:gap-x-6 lg:grid-cols-3 lg:gap-x-6 lg:gap-y-8">
          {query.data.items.map((demo) => (
            <li key={demo.slug}>
              <DemoCard demo={demo} />
            </li>
          ))}
        </ul>
      ) : null}
    </PageSection>
  );
}

/** 探索页中段的「本周一件」打开 3D 磨砂 PP 文件夹特展。 */
function WeeklyFeature({ pick }: { pick: DemoSummary }) {
  const stageRef = useRef<HTMLDivElement>(null);
  const [stageVars, setStageVars] = useState<Record<string, string>>(() =>
    stackCssVars(breakpointFor(typeof window === 'undefined' ? 1440 : window.innerWidth)),
  );

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;

    const apply = () => {
      const bp = breakpointFor(window.innerWidth);
      const w = el.clientWidth || bp.stage.w;
      const h = el.clientHeight || bp.stage.h;
      setStageVars(stackCssVars(bp, w, h));
    };

    apply();

    let timer: number | null = null;
    const onResize = () => {
      if (timer !== null) return;
      timer = window.setTimeout(() => {
        timer = null;
        apply();
      }, 80);
    };
    window.addEventListener('resize', onResize);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => apply());
      ro.observe(el);
    }

    return () => {
      window.removeEventListener('resize', onResize);
      if (timer !== null) window.clearTimeout(timer);
      ro?.disconnect();
    };
  }, []);

  const displayTitle = pick.title ?? '（无标题）';
  const dateText = new Date(pick.createdAt).toLocaleDateString('zh-CN');
  const tags = (pick.classifications ?? []).map((item) => item.label);
  const metaParts = [...tags.slice(0, 3), '发布于 ' + dateText];

  const folderItem = useMemo<StackFolderItem>(
    () => ({
      id: pick.slug,
      code: 'WK · 01',
      kicker: '本周一件',
      title: displayTitle,
      subtitle: [tags[0], dateText].filter(Boolean).join(' · '),
      tags: tags.slice(0, 3),
      coverUrl: pick.coverUrl,
      pinChar: displayTitle.trim().slice(0, 1) || '选',
      pinColors: pinPaletteFor(pick.slug),
    }),
    [pick.slug, pick.coverUrl, displayTitle, dateText, tags],
  );

  return (
    <section className={styles.feature} aria-labelledby="explore-feature-title">
      <div
        ref={stageRef}
        className={styles.featureStage}
        style={stageVars as CSSProperties}
        aria-hidden="true"
      >
        <span className="stack-floor-shadow" aria-hidden="true" />
        <span className={'folder-stack ' + styles.featureStack}>
          <FrostedStackFolder item={folderItem} slot={0} rel="active" open />
        </span>
      </div>

      <div className={styles.featureText}>
        <p className={'pp-mono-label ' + styles.featureKicker}>WK · 01 · 本周一件</p>
        <h2 id="explore-feature-title" className={styles.featureTitle}>
          {displayTitle}
        </h2>
        <p className={styles.featureMeta}>{metaParts.join(' · ')}</p>
        <Link to={'/demos/' + pick.slug} className={styles.featureCta}>
          <span>查看作品</span>
          <span aria-hidden="true">↗</span>
        </Link>
      </div>
    </section>
  );
}

export function ExplorePage() {
  const hot = useQuery({ queryKey: ['explore', 'hot'], queryFn: () => load('hot') });
  const latest = useQuery({ queryKey: ['explore', 'latest'], queryFn: () => load('latest') });

  const hotItems = hot.data?.items ?? [];
  const weeklyPick = hotItems.find((item) => Boolean(item.coverUrl)) ?? hotItems[0] ?? null;

  return (
    <Page
      title="探索"
      description="从作品库之外换一个入口：看最近被浏览最多的作品，也看刚上架的作品。"
      actions={
        <>
          <Link className={shared.textLink} to="/models">
            模型目录
          </Link>
          <Link className={shared.textLink} to="/search">
            搜索作品
          </Link>
        </>
      }
    >
      {/* flex 容器内边距不折叠：32（PageSection 自带）+ 16 = 两段之间 48px */}
      <div className="flex flex-col gap-4">
        <DemoSection
          title="正在热门"
          description="按浏览、下载与人气综合排序；只统计已公开的作品。"
          query={hot}
          moreTo="/demos?sort=hot"
        />
        {weeklyPick ? <WeeklyFeature pick={weeklyPick} /> : null}
        <DemoSection
          title="刚刚上架"
          description="最近发布的作品；发布时间从新到旧。"
          query={latest}
          moreTo="/demos?sort=latest"
        />
      </div>
    </Page>
  );
}
