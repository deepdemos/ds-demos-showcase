import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, type To } from 'react-router';
import { ArchiveSheet } from '@/components/archive-sheet';
import { StatusStamp } from '@/components/status-stamp';
import { Button, EmptyState, ErrorState, Rating, Skeleton } from '@/components/ui';
import { Page } from '@/components/layout/page';
import {
  archiveDemo,
  deleteDemo,
  deleteDemoRating,
  postDemoView,
  putDemoRating,
  restoreDemo,
  unarchiveDemo,
  type DemoDetail,
} from '@/api';
import {
  BackPillButton,
  DemoDownload,
  DemoHeader,
  DemoPreview,
  FactRow,
  ModelDeclaration,
  moderationBanner,
  OffsiteBlock,
} from '@/features/demo/detail-sections';
import { demoDetailOptions } from '@/features/demo/demo-detail-query';
import { bandStyle } from '@/features/demo/demo-card';
import { supportsViewTransitions } from '@/features/demo/shared-transition';
import { DemoTimeline } from '@/features/demo/timeline-section';
import { CollectionControls } from '@/features/collections/collection-controls';
import { AppealBox } from '@/features/appeals/appeal-box';
import { recordView } from '@/features/history/local-history';
import { RelatedSection } from '@/features/demo/related-section';
import { isTombstone } from '@/features/demo/tombstone';
import styles from './detail-pages.module.css';

export { isTombstone };

export { DemoPreview, DemoDownload } from '@/features/demo/detail-sections';

function formatDay(iso: string): string {
  return new Date(iso).toLocaleDateString('zh-CN');
}

/**
 * 软删之后服务端不再返回标题（`title` 是空串），页面上就只剩一段说明，
 * 作者只能凭 URL 认人。给一个占位，恢复后标题自然回来（issue #372）。
 */
function displayTitle(demo: Pick<DemoDetail, 'title' | 'lifecycleActions'>): string {
  if (demo.title?.trim()) return demo.title;
  return demo.lifecycleActions.restore ? '已删除的作品' : '未命名作品';
}

/** 详情的取数与预取见 demo-detail-query：点作品卡时先把数据备好，「翻开」过场才有落点。 */

/**
 * 墓碑文案按「这个作品是怎么消失的」分两种。
 *
 * 标准对象 §ST-2 要求 archived 与 removed 的墓碑内容**必须不同**：一个是作者自己下架的，
 * 一个是平台移除的，混成一句「作品不存在」会让作者以为是被删了。
 */
export function tombstoneText(demo: Pick<DemoDetail, 'lifecycleState'> & { updatedAt?: string }): {
  title: string;
  description: string;
} {
  const when = demo.updatedAt ? new Date(demo.updatedAt).toLocaleDateString('zh-CN') : '';
  const suffix = when ? `（${when}）` : '';
  if (demo.lifecycleState === 'archived') {
    return { title: '作者已下架这个作品', description: `作品不再公开展示。${suffix}` };
  }
  if (demo.lifecycleState === 'removed') {
    return {
      title: '这个作品已被移除',
      description: `因违反社区规则，作品已从站内移除。${suffix}`,
    };
  }
  return { title: '这个作品已不可见', description: `它当前不再公开展示。${suffix}` };
}

/**
 * 站内还有上一层可以退吗。
 *
 * React Router 把「这是本次会话第几步」记在 history.state.idx 里：从别处点进来
 * 是 1、2、3…，直接在地址栏打开或从外链进来是 0。用它判断，比查 history.length
 * 可靠——后者把站外的历史也算进去了，退一次可能把人送出站。
 */
export function hasInAppHistory(state: unknown): boolean {
  const idx = (state as { idx?: number } | null)?.idx ?? 0;
  return idx > 0;
}

export function DemoDetailPage() {
  const { slug = '' } = useParams();
  const navigate = useNavigate();
  const [wideStage, setWideStage] = useState(false);

  // 返回时带过场：运行台外框缩回列表里那张作品卡（M-02「翻开」的回程）
  const goBack = () => {
    const viewTransition = supportsViewTransitions();
    if (hasInAppHistory(window.history.state)) {
      // 类型上「数字步数」与「带选项」是两个重载，运行时支持 -1 带选项：按 To 断言一次
      navigate(-1 as unknown as To, { viewTransition });
      return;
    }
    navigate('/demos', { viewTransition });
  };

  const { data, isPending, isError, error, refetch, isFetching } = useQuery(
    demoDetailOptions(slug),
  );

  useEffect(() => {
    if (!slug) return;
    void postDemoView(slug).catch(() => {
      // 计数失败与用户无关，页面不该因此报错。
    });
  }, [slug]);

  const title = data?.kind === 'ok' ? displayTitle(data.demo) : '作品';

  useEffect(() => {
    if (data?.kind !== 'ok' || isTombstone(data.demo)) return;
    recordView({
      slug: data.demo.slug,
      title: displayTitle(data.demo),
      coverUrl: data.demo.coverUrl ?? null,
    });
  }, [data]);

  const activeDemo = data?.kind === 'ok' && !isTombstone(data.demo) ? data.demo : null;
  const hasLifecycleActions = activeDemo
    ? activeDemo.lifecycleActions.archive ||
      activeDemo.lifecycleActions.unarchive ||
      activeDemo.lifecycleActions.delete ||
      activeDemo.lifecycleActions.restore
    : false;

  return (
    <Page hideHeader={Boolean(activeDemo)} title={activeDemo ? undefined : title}>
      <BackPillButton onClick={goBack} />

      {isPending && <Skeleton lines={4} lineHeight="h-8" />}

      {isError && (
        <ErrorState
          title="作品加载失败"
          description={error instanceof Error ? error.message : undefined}
          onRetry={() => void refetch()}
          retrying={isFetching}
        />
      )}

      {data?.kind === 'missing' && (
        <EmptyState title="作品不存在" description="它可能从未公开发布，或者已经被擦除。" />
      )}

      {data?.kind === 'ok' && isTombstone(data.demo) && (
        <>
          <EmptyState {...tombstoneText(data.demo)} />
          {data.demo.lifecycleState === 'removed' ? <AppealBox slug={slug} /> : null}
          <LifecycleBar slug={slug} demo={data.demo} />
        </>
      )}

      {activeDemo && (
        // 三段式：封面页（题名与编号）→ 内容页（运行台）→ 附页（评分、简介、档案信息…），排成一列
        <article className={styles.detailLayout}>
          <DemoHeader demo={activeDemo} title={title} formatDay={formatDay} />

          {activeDemo.canEdit && activeDemo.moderationState !== 'approved' ? (
            <p
              className={
                'mt-4 ' +
                styles.banner +
                ' ' +
                (activeDemo.moderationState === 'pending' ? styles.bannerInfo : styles.bannerDanger)
              }
            >
              {/* 审核结论盖成章，骑在这条提示的上沿（M-07）；状态在这页上变了才重落一次 */}
              <StatusStamp
                straddle
                stateKey={`${activeDemo.lifecycleState}:${activeDemo.moderationState}`}
                label={activeDemo.moderationState === 'pending' ? '待审' : '驳回'}
                tone={activeDemo.moderationState === 'pending' ? 'warn' : 'danger'}
              />
              <span>{moderationBanner(activeDemo.moderationState, activeDemo.lifecycleState)}</span>
            </p>
          ) : null}

          {activeDemo.lifecycleActions.restore ? (
            <p className={'mt-4 ' + styles.banner + ' ' + styles.bannerWarn}>
              这件作品已删除，恢复期内可以恢复。过了恢复期，就只有你自己能打开这个页面了。
            </p>
          ) : null}

          {/* 外链作品没有本站内容：预览会 302 到作者给的地址，塞进 iframe 大概率被
              对方的 X-Frame-Options 拦成白屏。这里给一个明确的出口，而不是嵌。 */}
          {activeDemo.downloadOnly ? (
            <p>本版仅供下载，无在线预览。</p>
          ) : activeDemo.lifecycleState === 'published' ? (
            activeDemo.demoType === 'link' ? (
              <OffsiteBlock slug={slug} />
            ) : (
              <DemoPreview
                slug={slug}
                coverUrl={activeDemo.coverUrl}
                wide={wideStage}
                onToggleWide={() => setWideStage((prev) => !prev)}
              />
            )
          ) : null}

          {activeDemo.viewCount > 0 || activeDemo.downloadCount > 0 ? (
            <div className={styles.statsBar}>
              <p className="m-0">
                浏览 {activeDemo.viewCount.toLocaleString('zh-CN')} 次 · 下载{' '}
                {activeDemo.downloadCount.toLocaleString('zh-CN')} 次
              </p>
            </div>
          ) : null}

          <div className={styles.detailAttach}>
            <ArchiveSheet id="demo-actions-heading" ear="评分与收藏">
              <RatingBlock slug={slug} demo={activeDemo} />
              <div className="my-3.5 h-px bg-[rgba(146,128,98,0.22)]" />
              <div className="flex flex-wrap items-center gap-2">
                <CollectionControls slug={slug} />
                {activeDemo.canEdit ? (
                  <Link
                    to={`/demos/${encodeURIComponent(slug)}/edit`}
                    className={styles.pillLinkSm}
                  >
                    编辑作品
                  </Link>
                ) : null}
              </div>
            </ArchiveSheet>

            <ArchiveSheet id="demo-desc-heading" ear="简介">
              <p className="m-0 whitespace-pre-line text-[15px] leading-[1.85] text-[var(--ink-2)]">
                {activeDemo.description ?? '作者没有填写简介。'}
              </p>
            </ArchiveSheet>

            <ArchiveSheet id="demo-facts-heading" ear="档案信息">
              {activeDemo.classifications.length > 0 ? (
                <FactRow label="分类">
                  <div className="flex flex-wrap gap-1.5">
                    {activeDemo.classifications.map((c) => (
                      <Link
                        key={`${c.dimension}:${c.slug}`}
                        to={`/classifications/${c.dimension}/${encodeURIComponent(c.slug)}`}
                        className={`${styles.chip} ${styles.chipBand}`}
                        style={bandStyle(c.dimension)}
                      >
                        {c.label}
                      </Link>
                    ))}
                  </div>
                </FactRow>
              ) : null}

              <ModelDeclaration models={activeDemo.models} />

              <FactRow label="作品类型">
                <span className={styles.mono}>{activeDemo.demoType}</span>
              </FactRow>

              <FactRow label="可下载">{activeDemo.downloadable ? '是' : '否'}</FactRow>

              {activeDemo.downloadable ? (
                <FactRow label="文件">
                  <DemoDownload slug={slug} />
                </FactRow>
              ) : null}
            </ArchiveSheet>

            {hasLifecycleActions ? (
              <ArchiveSheet ear="作品管理">
                <LifecycleBar slug={slug} demo={activeDemo} />
              </ArchiveSheet>
            ) : null}

            {activeDemo.isAuthor ? <DemoTimeline slug={slug} /> : null}

            <RelatedSection slug={slug} />
          </div>
        </article>
      )}
    </Page>
  );
}

/** 评分区：平均分 + 票数 + 五颗星。 */
function RatingBlock({ slug, demo }: { slug: string; demo: DemoDetail }) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | undefined>();

  function refresh() {
    void queryClient.invalidateQueries({ queryKey: ['demo', slug] });
  }

  const rate = useMutation({
    mutationFn: async (score: number) => {
      const response =
        score > 0 ? await putDemoRating(slug, { score }) : await deleteDemoRating(slug);
      if (response.status !== 200) {
        throw new Error(
          score > 0 ? `打分失败（HTTP ${response.status}）` : `撤销失败（HTTP ${response.status}）`,
        );
      }
      return response.data;
    },
    onSuccess: () => {
      setError(undefined);
      refresh();
    },
    onError: (err: Error) => setError(err.message),
  });

  const { average, count, mine } = demo.rating;

  return (
    <div className="flex flex-col gap-2">
      <Rating
        label="给这个作品打分"
        value={mine ?? 0}
        onChange={(score) => rate.mutate(score)}
        disabled={rate.isPending}
        showValueText
      />
      <p className={'m-0 text-xs text-[var(--ink-4)] ' + styles.mono}>
        {count > 0 ? `平均 ${average.toFixed(2)} 分，${count} 人评过` : '还没有人评分'}
      </p>
      {error ? (
        <span role="alert" className={styles.fieldError}>
          {error}
        </span>
      ) : null}
    </div>
  );
}

export function LifecycleBar({ slug, demo }: { slug: string; demo: DemoDetail }) {
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const actions = demo.lifecycleActions;

  const run = useMutation({
    mutationFn: async (action: 'archive' | 'unarchive' | 'delete' | 'restore') => {
      const response =
        action === 'archive'
          ? await archiveDemo(slug)
          : action === 'unarchive'
            ? await unarchiveDemo(slug)
            : action === 'delete'
              ? await deleteDemo(slug)
              : await restoreDemo(slug);
      if (response.status !== 200) {
        const message = (response.data as { message?: string } | undefined)?.message;
        throw new Error(message ?? `操作失败（HTTP ${response.status}）`);
      }
      return response;
    },
    onSuccess: async () => {
      setConfirming(false);
      setError(null);
      await queryClient.invalidateQueries({ queryKey: ['demo', slug] });
      await queryClient.invalidateQueries({ queryKey: ['demos'] });
    },
    onError: (err: unknown) => {
      setConfirming(false);
      setError(err instanceof Error ? err.message : '操作失败');
    },
  });

  const nothingToDo = !actions.archive && !actions.unarchive && !actions.delete && !actions.restore;
  if (nothingToDo && !error) return null;

  return (
    <section aria-label="作品管理">
      <div className="flex flex-wrap items-center gap-2">
        {actions.archive ? (
          <Button type="button" disabled={run.isPending} onClick={() => run.mutate('archive')}>
            下架作品
          </Button>
        ) : null}
        {actions.unarchive ? (
          <Button type="button" disabled={run.isPending} onClick={() => run.mutate('unarchive')}>
            重新上架
          </Button>
        ) : null}
        {actions.restore ? (
          <Button type="button" disabled={run.isPending} onClick={() => run.mutate('restore')}>
            恢复作品
          </Button>
        ) : null}
        {actions.delete && !confirming ? (
          <Button type="button" danger disabled={run.isPending} onClick={() => setConfirming(true)}>
            删除作品
          </Button>
        ) : null}
      </div>

      {confirming ? (
        <div className={'mt-3 ' + styles.confirmBox}>
          <p className="m-0">
            删除后这件作品对外立刻不可见。删除前设定的恢复期内可以恢复，过期就再也找不回来了。
          </p>
          <div className="mt-2 flex gap-2">
            <Button
              type="button"
              danger
              disabled={run.isPending}
              onClick={() => run.mutate('delete')}
            >
              {run.isPending ? '删除中…' : '确认删除'}
            </Button>
            <Button type="button" disabled={run.isPending} onClick={() => setConfirming(false)}>
              取消
            </Button>
          </div>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className={'mt-2 ' + styles.fieldError}>
          {error}
        </p>
      ) : null}
    </section>
  );
}
