import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Link } from 'react-router';
import type { DemoSummary } from '@/api';
import { Button, Icon } from '@/components/ui';
import { authorLabel, cardMetaParts, formatArchiveNo } from '@/features/demo/demo-card';
import { FolderShell } from '@/features/demo/folder-shape';
import {
  RecommendationStrip,
  slipEar,
  useRecommendations,
} from '@/features/demo/recommendation-strip';
import shared from '@/routes/public-pages.module.css';
import styles from '@/routes/demos-showcase.module.css';

const MAX_CAROUSEL_ITEMS = 6;

export interface DemosFeaturedShowcaseProps {
  /** 来自 DemosPage 现有列表查询的当页作品（禁止在本组件内重复调 listDemos）。 */
  pageDemos: readonly DemoSummary[];
  /** 是否处于默认落地态（无搜索词、无筛选条件、第 1 页）。 */
  showCarousel: boolean;
}

/** 合并推荐项与当页作品：推荐项排前，其余按「有封面优先」补齐至最多 6 件。 */
export function buildCarouselItems(
  recommendations: readonly DemoSummary[],
  pageDemos: readonly DemoSummary[],
): DemoSummary[] {
  const result: DemoSummary[] = [];
  const seen = new Set<string>();

  for (const item of recommendations) {
    if (seen.has(item.slug)) continue;
    seen.add(item.slug);
    result.push(item);
    if (result.length >= MAX_CAROUSEL_ITEMS) return result;
  }

  const remaining = pageDemos.filter((d) => !seen.has(d.slug));
  const withCover = remaining.filter((d) => Boolean(d.coverUrl));
  const withoutCover = remaining.filter((d) => !d.coverUrl);

  for (const item of [...withCover, ...withoutCover]) {
    if (seen.has(item.slug)) continue;
    seen.add(item.slug);
    result.push(item);
    if (result.length >= MAX_CAROUSEL_ITEMS) break;
  }

  return result;
}

/**
 * 作品库顶部精选展窗 + 下方「为你推荐」卡片条。
 *
 * - 上半区：磨砂 PP 档案夹大窗（FolderShell preset="stage"），16:9 宽屏封面 + 右侧编目卡，
 *   左右翻件、键盘左右键与底部分段进度线跳转。**不自动轮播**——档案室不该自己动，
 *   6 秒也不够读完右侧编目卡；换哪一件由读者决定。
 * - 下半区：登录后且有推荐时呈现「为你推荐」横排小卡（悬停/聚焦联动上方大窗，点击直达作品）；
 *   访客态呈现轻量缩略切换条（不含「为你推荐」标题），保持视觉完整。
 */
export function DemosFeaturedShowcase({ pageDemos, showCarousel }: DemosFeaturedShowcaseProps) {
  const frameRef = useRef<HTMLDivElement>(null);
  const recQuery = useRecommendations();
  const recommendations = useMemo(
    () => (recQuery.isError ? [] : (recQuery.data ?? [])),
    [recQuery.isError, recQuery.data],
  );
  const hasRecs = recommendations.length > 0;

  const carouselItems = useMemo(
    () => buildCarouselItems(recommendations, pageDemos),
    [recommendations, pageDemos],
  );

  // 仅当有多个可轮播项，或访客态至少有 1 件作品时展开大窗；
  // 若已登录但全站仅存在 1 件推荐且无列表作品，避免大窗与下方单张推荐卡重复展示同一项。
  const showStage =
    showCarousel && (carouselItems.length > 1 || (!hasRecs && carouselItems.length > 0));

  const [activeIdx, setActiveIdx] = useState(0);

  const safeIdx = carouselItems.length > 0 ? activeIdx % carouselItems.length : 0;
  const active = showStage ? (carouselItems[safeIdx] ?? null) : null;

  if (!showStage && !hasRecs) return null;

  const goPrev = () => {
    if (carouselItems.length <= 1) return;
    setActiveIdx((prev) => (prev - 1 + carouselItems.length) % carouselItems.length);
  };

  const goNext = () => {
    if (carouselItems.length <= 1) return;
    setActiveIdx((prev) => (prev + 1) % carouselItems.length);
  };

  const handleFocusSlug = (slug: string) => {
    const idx = carouselItems.findIndex((item) => item.slug === slug);
    if (idx >= 0) setActiveIdx(idx);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!showStage || carouselItems.length <= 1) return;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      goPrev();
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      goNext();
    }
  };

  const activeTitle = active?.title ?? '（无标题）';
  const activeTags = (active?.classifications ?? []).slice(0, 3);
  const activeDate = active ? new Date(active.createdAt).toLocaleDateString('zh-CN') : '';
  const activeNo = active ? formatArchiveNo(active.no) : null;
  // 作者 · 类型 · 评分：与作品卡的摘要行同一份口径
  const activeMeta = active ? cardMetaParts(active) : [];
  const isActiveRecommended = Boolean(
    active && recommendations.some((item) => item.slug === active.slug),
  );

  return (
    <div className={`${styles.showcase} flex flex-col gap-3`} onKeyDown={handleKeyDown}>
      {showStage && active ? (
        <section
          ref={frameRef}
          className={styles.stageFrame}
          aria-label="精选作品"
          aria-roledescription="carousel"
        >
          <div className="pp-stage-frame__shape-wrap" aria-hidden="true">
            {/* 耳签只写「精选」+ 位次：窄屏放不下副标时只留主标（folder.css 的容器查询），不再截成「SPOTLI…」 */}
            <FolderShell
              preset="stage"
              tabLabel="精选"
              tabAside={`${safeIdx + 1} / ${carouselItems.length}`}
              hostRef={frameRef}
              className="pp-stage-frame__shape"
            />
          </div>

          <div className={styles.stageGrid}>
            <Link
              to={`/demos/${active.slug}`}
              className={styles.stageMedia}
              aria-label={`打开作品 ${activeTitle}`}
            >
              <span key={active.slug} className={styles.stageSlideAnim}>
                {active.coverUrl ? (
                  <img src={active.coverUrl} alt="" decoding="async" />
                ) : (
                  <span className="pp-folder-card__placeholder">
                    <Icon name="file" size={28} />
                    <span className="pp-folder-card__placeholder-code">
                      暂无封面 · {active.slug}
                    </span>
                  </span>
                )}
              </span>
            </Link>

            <div className="flex min-w-0 flex-col py-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                {activeTags.map((tag) => (
                  <span
                    key={`${tag.dimension}:${tag.slug}`}
                    className="inline-flex h-6 items-center rounded-full border border-[var(--paper-line)] bg-white/85 px-2.5 text-xs text-[var(--ink-2)]"
                  >
                    {tag.label}
                  </span>
                ))}
                {activeDate ? (
                  <span
                    className={`${shared.mono} ml-auto text-xs tracking-[0.04em] text-[var(--ink-4)]`}
                  >
                    {activeDate}
                  </span>
                ) : null}
              </div>

              <h2 key={`title:${active.slug}`} className={styles.stageTitle}>
                {activeTitle}
              </h2>

              <p
                className={`${shared.mono} mt-2.5 flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-[var(--ink-4)]`}
              >
                <span
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--signal)]"
                  aria-hidden="true"
                />
                <span className="shrink-0">{isActiveRecommended ? '推荐精选' : '作品库精选'}</span>
                {/* 斜杠跟在它后面那一段身上：窄屏折行时不会把「/」单独留在行尾 */}
                {activeNo ? (
                  <span className="shrink-0">
                    <span className="opacity-50" aria-hidden="true">
                      {'/\u00a0'}
                    </span>
                    {activeNo}
                  </span>
                ) : null}
                <span className="min-w-0 break-words">
                  <span className="opacity-50" aria-hidden="true">
                    {'/\u00a0'}
                  </span>
                  {activeMeta.join(' · ') || active.slug}
                </span>
              </p>

              <div className="mt-auto flex flex-col gap-3.5 pt-4">
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <Link
                    to={`/demos/${active.slug}`}
                    className={`${shared.pillLink} ${shared.pillLinkPrimary} gap-2`}
                  >
                    <span>立即体验</span>
                    <span aria-hidden="true">→</span>
                  </Link>

                  {carouselItems.length > 1 ? (
                    <div className="inline-flex items-center gap-1.5">
                      <Button
                        type="button"
                        size="sm"
                        ghost
                        className={styles.stageNavBtn}
                        aria-label="上一件精选"
                        onClick={goPrev}
                      >
                        <Icon name="chevronLeft" size={14} />
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        ghost
                        className={styles.stageNavBtn}
                        aria-label="下一件精选"
                        onClick={goNext}
                      >
                        <Icon name="chevronRight" size={14} />
                      </Button>
                    </div>
                  ) : null}
                </div>

                {carouselItems.length > 1 ? (
                  <div className="flex items-center gap-1.5" role="group" aria-label="切换精选作品">
                    {carouselItems.map((item, idx) => (
                      <Button
                        key={item.slug}
                        type="button"
                        inline
                        className={styles.stageProgressBtn}
                        data-active={idx === safeIdx ? 'true' : undefined}
                        aria-label={`切换到第 ${idx + 1} 件`}
                        aria-current={idx === safeIdx ? 'true' : undefined}
                        onClick={() => setActiveIdx(idx)}
                      >
                        <span className={styles.stageProgressBar} aria-hidden="true" />
                      </Button>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        </section>
      ) : null}

      {hasRecs ? (
        <RecommendationStrip
          items={recommendations}
          activeSlug={active?.slug}
          onFocusItem={showStage ? handleFocusSlug : undefined}
          className={showStage ? styles.showcaseRec : undefined}
        />
      ) : showStage && carouselItems.length > 1 ? (
        <ul className={`${shared.recList} py-0.5`} aria-label="精选目录">
          {carouselItems.map((item, idx) => {
            const isActive = idx === safeIdx;
            const title = item.title ?? '（无标题）';
            return (
              <li key={item.slug}>
                <Button
                  type="button"
                  inline
                  className={`${shared.recCard} ${styles.guestCard}`}
                  data-active={isActive ? 'true' : undefined}
                  aria-pressed={isActive}
                  aria-label={`切换到 ${title}`}
                  onClick={() => setActiveIdx(idx)}
                  onMouseEnter={() => setActiveIdx(idx)}
                  // 键盘聚焦与悬停同一件事：大窗跟着换件（M-06：不能只监听指针）
                  onFocus={() => setActiveIdx(idx)}
                >
                  <span className={`pp-ear pp-ear--start ${shared.recEar}`} aria-hidden="true">
                    {slipEar(item)}
                  </span>
                  <span className={shared.recCardInner}>
                    {item.coverUrl ? (
                      <span className={shared.thumbSm}>
                        <img src={item.coverUrl} alt="" decoding="async" />
                      </span>
                    ) : (
                      <span className={shared.thumbSmEmpty} aria-hidden="true" />
                    )}
                    <span className={shared.recBody}>
                      <span className={shared.recName}>{title}</span>
                      {/* 分类已经写在耳签上，这里只留序号和作者 */}
                      <span className={`${shared.recMeta} ${shared.mono}`}>
                        {String(idx + 1).padStart(2, '0')}
                        {authorLabel(item.author) ? ` · ${authorLabel(item.author)}` : ''}
                      </span>
                    </span>
                  </span>
                </Button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
