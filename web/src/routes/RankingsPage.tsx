import { useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { Button, EmptyState, ErrorState, Icon, Select, Skeleton } from '@/components/ui';
import { Page } from '@/components/layout/page';
import { FolderShell } from '@/features/demo/folder-shape';
import { listRankings } from '@/api';
import type { ListRankingsParams, RankingEntry } from '@/api';
import styles from './RankingsPage.module.css';

/**
 * 作品榜（SOC-013 六口径 / SOC-016 三档时间范围）。
 *
 * 六个榜共用一个端点，所以这一页只有两处状态：`board` 与 `range`，都在 URL 里。
 * 「在 URL 里」不是为了好看——榜单是会被分享的东西（「你看上周的 5 分票榜」），
 * 而状态放在组件里就分享不出去，刷新也回不去。
 */

const BOARDS = ['avg', 'god', 'ghost', 'net', 'count', 'heat'] as const;
type Board = (typeof BOARDS)[number];

const RANGES = ['all', 'week', 'month'] as const;
type Range = (typeof RANGES)[number];

const BOARD_OPTIONS = [
  { value: 'avg', label: '平均分' },
  { value: 'god', label: '5 分票' },
  { value: 'ghost', label: '1 分票' },
  { value: 'net', label: '净票' },
  { value: 'count', label: '评分人数' },
  { value: 'heat', label: '综合热度' },
] as const;

const RANGE_OPTIONS = [
  { value: 'all', label: '全部时间' },
  { value: 'week', label: '近 7 天' },
  { value: 'month', label: '近 30 天' },
] as const;

/** 四个评分榜排除零评分作品（SOC-014），所以它们的空态与另外两个不一样。 */
const RATING_BOARDS: readonly Board[] = ['avg', 'god', 'ghost', 'net'];

/**
 * 每个榜的 `value` 含意不同：分数 / 票数 / 净票 / 热度分。
 *
 * 一律按「分」显示会读出「12.00 分」这种不可能的平均分——单位文案必须跟着口径走。
 */
function formatValue(board: Board, value: number): string {
  switch (board) {
    case 'avg':
      return value.toFixed(2) + ' 分';
    case 'heat':
      return '热度 ' + Math.round(value);
    case 'net':
      return '净票 ' + (value > 0 ? '+' : '') + Math.round(value);
    default:
      return Math.round(value) + ' 票';
  }
}

function readBoard(raw: string | null): Board {
  return BOARDS.includes(raw as Board) ? (raw as Board) : 'avg';
}

function readRange(raw: string | null): Range {
  return RANGES.includes(raw as Range) ? (raw as Range) : 'all';
}

function SpecimenPlaceholder({ compact = false }: { compact?: boolean }) {
  return (
    <div className={compact ? styles.restPlaceholder : styles.podiumPlaceholder} aria-hidden="true">
      <Icon name="fileText" size={compact ? 16 : 22} />
      {compact ? null : <span className={styles.podiumPlaceholderCode}>暂无封面</span>}
    </div>
  );
}

const PODIUM_TITLES: Record<number, string> = {
  1: '榜首',
  2: '榜眼',
  3: '探花',
};

/** 前三名领奖台：磨砂 PP 一体式档案夹，突出名次与指标。 */
function PodiumCard({ entry, board }: { entry: RankingEntry; board: Board }) {
  const hostRef = useRef<HTMLAnchorElement>(null);
  const displayTitle = entry.demo.title ?? entry.demo.slug;
  const classifications = entry.demo.classifications ?? [];
  const tagsText = classifications.map((c) => c.label).join(' · ');
  const tabAside = PODIUM_TITLES[entry.rank];

  return (
    <li className={styles.podiumItem} data-rank="top" data-place={entry.rank}>
      <Link ref={hostRef} to={'/demos/' + entry.demo.slug} className={styles.podiumLink}>
        <div className={styles.podiumShapeWrap}>
          <FolderShell
            preset="card"
            tabLabel={`TOP 0${entry.rank}`}
            tabAside={tabAside}
            tabTitle={`TOP 0${entry.rank}`}
            hostRef={hostRef}
            className={styles.podiumShell}
          >
            <div className="relative z-[1] flex min-w-0 flex-1 flex-col">
              <div className="flex items-center justify-between gap-3 px-4 pb-2.5">
                <span className={styles.podiumRank}>{entry.rank}</span>
                <span className={styles.podiumMetric}>{formatValue(board, entry.value)}</span>
              </div>

              <div className="relative z-[1] px-3">
                <div className={styles.podiumArt}>
                  {entry.demo.coverUrl ? (
                    <img src={entry.demo.coverUrl} alt="" decoding="async" />
                  ) : (
                    <SpecimenPlaceholder />
                  )}
                </div>
              </div>

              <div className={styles.podiumPocket}>
                <h2 className={styles.podiumTitle} title={displayTitle}>
                  {displayTitle}
                </h2>
                {tagsText ? (
                  <p className={styles.podiumTags} title={tagsText}>
                    {tagsText}
                  </p>
                ) : (
                  <p className={styles.podiumTags} aria-hidden="true">
                    {'\u00A0'}
                  </p>
                )}
              </div>
            </div>
          </FolderShell>
        </div>
      </Link>
    </li>
  );
}

/** 第 4 名及之后：双栏纸白横向卡片，保持信息密度与阅读节奏。 */
function RunnerUpCard({ entry, board }: { entry: RankingEntry; board: Board }) {
  const displayTitle = entry.demo.title ?? entry.demo.slug;
  const tagsText = entry.demo.classifications?.length
    ? entry.demo.classifications.map((c) => c.label).join(' · ')
    : '';

  return (
    <li className="min-w-0">
      <Link to={'/demos/' + entry.demo.slug} className={styles.restCard}>
        <span className={styles.restRank}>{entry.rank}</span>

        <span className={styles.restThumb}>
          {entry.demo.coverUrl ? (
            <img src={entry.demo.coverUrl} alt="" decoding="async" />
          ) : (
            <SpecimenPlaceholder compact />
          )}
        </span>

        <span className="flex min-w-0 flex-col gap-0.5">
          <span className={styles.restTitle} title={displayTitle}>
            {displayTitle}
          </span>
          {tagsText ? (
            <span className={styles.restTags} title={tagsText}>
              {tagsText}
            </span>
          ) : null}
        </span>

        <span className={styles.restMetric}>{formatValue(board, entry.value)}</span>
      </Link>
    </li>
  );
}

export function RankingsPage() {
  const [params, setParams] = useSearchParams();
  const board = readBoard(params.get('board'));
  const range = readRange(params.get('range'));

  const query = useQuery({
    queryKey: ['rankings', board, range],
    queryFn: async () => {
      // 只传非默认值：默认值也写进请求会让缓存键多分出一份
      // （`{board:'avg'}` 与 `{}` 是同一个榜，没必要两次请求）。
      const request: ListRankingsParams = {};
      if (board !== 'avg') request.board = board;
      if (range !== 'all') request.range = range;
      const response = await listRankings(request);
      if (response.status !== 200) throw new Error('榜单加载失败（HTTP ' + response.status + '）');
      return response.data;
    },
  });

  /** 换榜或换范围都不保留旧页码：榜单没有页码，但保留了「回到顶部」的语义。 */
  function update(next: { board?: Board; range?: Range }) {
    const merged = new URLSearchParams(params);
    if (next.board) merged.set('board', next.board);
    if (next.range) merged.set('range', next.range);
    setParams(merged);
  }

  const items = query.data?.items ?? [];
  const podiumEntries = items.slice(0, 3);
  const runnerUpEntries = items.slice(3);

  return (
    <Page
      title="作品榜"
      description="只统计当前已上架的作品；并列按「平均分 → 评分人数 → 5 分票」，最后比较晚上架。"
      actions={
        query.data ? <span className={styles.headerMeta}>共 {items.length} 件上榜</span> : undefined
      }
    >
      {/* 无框单基线工具条：左侧半透明胶囊分段口径 + 右侧时间范围选择。 */}
      <div className={styles.toolbar}>
        <div className={styles.segmented} role="group" aria-label="排行口径">
          {BOARD_OPTIONS.map((option) => (
            <Button
              key={option.value}
              type="button"
              inline
              className={styles.segmentedBtn}
              aria-pressed={board === option.value}
              onClick={() => update({ board: option.value })}
            >
              {option.label}
            </Button>
          ))}
        </div>

        <div className={styles.rangeWrap}>
          <label htmlFor="rankings-range" className="whitespace-nowrap text-xs text-[var(--ink-4)]">
            时间范围
          </label>
          <div className={styles.rangeSelect}>
            <Select
              id="rankings-range"
              value={range}
              options={RANGE_OPTIONS}
              onChange={(next) => update({ range: next as Range })}
            />
          </div>
        </div>
      </div>

      <div className="mt-6">
        {query.isPending ? <Skeleton lines={6} /> : null}

        {query.isError ? (
          <ErrorState
            title="榜单加载失败"
            description={
              query.error instanceof Error ? query.error.message : '网络异常，请稍后再试'
            }
            onRetry={() => void query.refetch()}
            retrying={query.isFetching}
          />
        ) : null}

        {query.data && items.length === 0 ? (
          <EmptyState
            title={RATING_BOARDS.includes(board) ? '还没有人评分' : '还没有作品'}
            description={
              RATING_BOARDS.includes(board)
                ? '这个榜只统计已经有人评分的作品，所以现在还是空的。'
                : '等作品上架之后，这里会按综合热度排序。'
            }
          />
        ) : null}

        {podiumEntries.length > 0 ? (
          <section aria-label="前三名">
            <ol className={styles.podiumGrid} data-count={podiumEntries.length}>
              {podiumEntries.map((entry) => (
                <PodiumCard key={entry.demo.slug} entry={entry} board={board} />
              ))}
            </ol>
          </section>
        ) : null}

        {runnerUpEntries.length > 0 ? (
          <section className="mt-8" aria-label="后续名次">
            <div className="mb-3.5 flex items-center gap-3">
              <span className="pp-mono-label text-[var(--ink-4)]">第 4 名及之后</span>
              <span className="h-px flex-1 bg-[var(--line-1)]" aria-hidden="true" />
            </div>
            <ol className={styles.restGrid} start={4}>
              {runnerUpEntries.map((entry) => (
                <RunnerUpCard key={entry.demo.slug} entry={entry} board={board} />
              ))}
            </ol>
          </section>
        ) : null}
      </div>
    </Page>
  );
}
