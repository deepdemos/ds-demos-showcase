import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ArchiveSheet } from '@/components/archive-sheet';
import { Button, Icon } from '@/components/ui';
import type { DemoDetail } from '@/api';
import { BandDot, authorLabel, formatArchiveNo, primaryBand } from '@/features/demo/demo-card';
import { FolderShell } from '@/features/demo/folder-shape';
import {
  claimSharedDemo,
  releaseSharedDemo,
  supportsViewTransitions,
} from '@/features/demo/shared-transition';
import styles from '@/routes/detail-pages.module.css';

export function BackPillButton({ onClick }: { onClick: () => void }) {
  return (
    <div className="mb-4">
      <Button type="button" onClick={onClick} className={styles.backPill}>
        <Icon name="chevronLeft" size={14} className={'shrink-0 ' + styles.backIcon} />
        <span>返回上一页</span>
      </Button>
    </div>
  );
}

/**
 * 封面页：磨砂 PP 档案夹的封面。耳签写「编号 · 分类」，纸上是衬线题名与作者、评分、日期，
 * 题名右侧压着放大的编号水印。运行台的耳签写的是「运行台」，两处不再都写分类。
 */
export function DemoHeader({
  demo,
  title,
  formatDay,
}: {
  demo: DemoDetail;
  title: string;
  formatDay: (iso: string) => string;
}) {
  const no = formatArchiveNo(demo.no);
  const primary = demo.classifications[0];
  const classification = primary?.label ?? '未分类';
  // 封面只在有人评过分时带一句评分摘要；还没人评过时不写——「还没有人评分」由评分附页自己说
  const rating =
    demo.rating.count > 0
      ? `${demo.rating.average.toFixed(1)} 分 · ${demo.rating.count} 人评过`
      : '';
  const dates = (
    <>
      {demo.publishedAt
        ? `发布 ${formatDay(demo.publishedAt)}`
        : `创建于 ${formatDay(demo.createdAt)}`}
      {demo.updatedAt !== demo.createdAt && ` · 更新 ${formatDay(demo.updatedAt)}`}
    </>
  );

  return (
    <ArchiveSheet
      as="p"
      className={styles.demoHeadFolder}
      earClassName={styles.demoHeadEar}
      bodyClassName={styles.demoHeadCard}
      ear={
        // 耳签同时是面包屑：作品库 → 这件作品所在的分类 → 本件（编号）。耳签从装饰变成导航
        <>
          <Link className={styles.earCrumb} to="/demos">
            作品库
          </Link>
          <span className={styles.demoHeadEarDot} aria-hidden="true">
            ·
          </span>
          {no ? <span className={styles.mono}>{no}</span> : <span>作品档案</span>}
          <span className={styles.demoHeadEarDot} aria-hidden="true">
            ·
          </span>
          {primary ? (
            <Link
              className={`${styles.earCrumb} ${styles.demoHeadEarBand}`}
              to={`/classifications/${primary.dimension}/${encodeURIComponent(primary.slug)}`}
            >
              <BandDot dimension={primary.dimension} />
              {classification}
            </Link>
          ) : (
            <span>{classification}</span>
          )}
        </>
      }
    >
      {/* 编号水印：像登录号一样压在封面上，纯装饰；放在纸里，跟着纸一起裁边。墨色跟主分类的色带走 */}
      {no ? (
        <span
          className={styles.archiveMark}
          aria-hidden="true"
          style={primaryBand(demo.classifications)}
        >
          {String(demo.no).padStart(4, '0')}
        </span>
      ) : null}
      <div className="relative z-[1] flex min-w-0 items-center gap-4">
        {demo.coverUrl ? <PaperThumb coverUrl={demo.coverUrl} /> : null}
        <div className="min-w-0 flex-1">
          <h1 className={styles.demoHeadTitle}>{title}</h1>
          <p className={styles.demoHeadMeta}>
            <span>
              作者{' '}
              {demo.author.username ? (
                <Link to={'/u/' + demo.author.username} className={styles.textLink}>
                  {authorLabel(demo.author)}
                </Link>
              ) : (
                // 作者注销后两列都是空串：写「匿名作者」，不写「未知」——不是查不到，是没有这个人了
                demo.author.displayName || '匿名作者'
              )}
            </span>
            {rating ? (
              <>
                <span className={styles.demoHeadSep} aria-hidden="true">
                  ·
                </span>
                <span>{rating}</span>
              </>
            ) : null}
            <span className={styles.demoHeadSep} aria-hidden="true">
              ·
            </span>
            <span className={styles.mono}>{dates}</span>
          </p>
        </div>
      </div>
    </ArchiveSheet>
  );
}

export interface DemoPreviewProps {
  slug: string;
  coverUrl?: string | null;
  /** 宽屏展开：运行台破格到视口宽（见 detail-pages.module.css 的 .stageWide）。 */
  wide?: boolean;
  onToggleWide?: () => void;
}

/**
 * 作品预览。
 *
 * # 两道隔离，缺一不可
 *
 * 第一道是服务端给的 `Content-Security-Policy: sandbox …`（见 `preview.go`），
 * 它对「直接在新标签页打开」也生效——那正是 iframe 属性管不到的场景。
 *
 * 第二道就是这里的 `sandbox` 属性。**绝不能加 `allow-same-origin`**：
 * 预览与主站同源，加上它等于把沙箱拆了——脚本能读主站的 DOM、localStorage
 * 和 cookie，一句 `fetch` 就能带着用户身份去调审核接口。
 *
 * 也不加 `allow-top-navigation`：那让作品能把整个标签页导航走。
 */
export function DemoPreview({ slug, coverUrl, wide = false, onToggleWide }: DemoPreviewProps) {
  const src = `/preview/${encodeURIComponent(slug)}/`;
  const frameRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    setLoaded(false);
  }, [src]);

  // M-02「翻开」的落点：从作品卡点进来时，卡片在原位放大成这个外框；返回时外框缩回卡片
  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!frame || !supportsViewTransitions()) return;
    claimSharedDemo(frame);
    return () => releaseSharedDemo(frame);
  }, []);

  const enterFullscreen = () => {
    void viewportRef.current?.requestFullscreen?.();
  };

  return (
    <section className={styles.stageSection + (wide ? ' ' + styles.stageWide : '')}>
      {/* 分区的标题由外框上的耳签「运行台 · slug」承担；这里留一条读屏用的标题，
          文案仍叫「预览」——它就是包着预览 iframe 的那个区。 */}
      <h2 className="sr-only">预览</h2>
      <div ref={frameRef} className="pp-stage-frame">
        <div className="pp-stage-frame__shape-wrap" aria-hidden="true">
          <FolderShell
            preset="stage"
            tabLabel="运行台"
            tabAside={slug}
            hostRef={frameRef}
            className="pp-stage-frame__shape"
          />
        </div>

        <div className="pp-stage-frame__bar">
          {onToggleWide ? (
            <Button
              type="button"
              size="sm"
              ghost
              onClick={onToggleWide}
              className={styles.stageBarBtn + ' ' + styles.wideToggleBtn}
            >
              {wide ? '收起宽屏' : '宽屏展开'}
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            ghost
            onClick={enterFullscreen}
            className={styles.stageBarBtn}
          >
            全屏运行
          </Button>
          <Link to={src} target="_blank" rel="noreferrer" className={styles.stageLink}>
            新标签页打开
          </Link>
        </div>

        <div ref={viewportRef} className="pp-stage-frame__viewport">
          {coverUrl ? (
            <span className={`pp-stage-frame__cover${loaded ? ' is-done' : ''}`} aria-hidden="true">
              <img src={coverUrl} alt="" decoding="async" />
            </span>
          ) : null}
          <iframe
            src={src}
            title="作品预览"
            sandbox="allow-scripts allow-forms allow-popups allow-modals allow-pointer-lock"
            referrerPolicy="no-referrer"
            onLoad={() => setLoaded(true)}
          />
        </div>
      </div>
    </section>
  );
}

/** 外链作品入口：没有本站内容，给明确的外跳按钮而不嵌 iframe。 */
export function OffsiteBlock({ slug }: { slug: string }) {
  return (
    <section className={'mt-5 space-y-2 ' + styles.offsite}>
      <h2 className="m-0 text-[13px] font-medium tracking-[0.02em] text-[var(--ink-4)]">
        作品在外部站点
      </h2>
      <p className="m-0 text-sm text-[var(--ink-3)]">
        这类作品的内容不在本站，点下面的按钮会跳转到作者提供的地址。
      </p>
      <div>
        <Link
          to={`/preview/${encodeURIComponent(slug)}/`}
          target="_blank"
          rel="noreferrer"
          className={styles.pillLink}
        >
          打开作品
        </Link>
      </div>
    </section>
  );
}

/**
 * 下载入口。
 *
 * # 为什么用 downloadable 而不是自己按 demoType 判断
 *
 * 「能不能下」不是「类型是什么」的函数：外链作品没有本站文件、墓碑态不承载内容、
 * 渠道是 hidden 时作品对外不存在。这些判定只在服务端有一份（`GetDemoForDownload`），
 * 前端再推一遍就是第二份事实源，且推错的后果是「按钮点了 404」。
 *
 * # 为什么是 <a download> 而不是 fetch + Blob
 *
 * 服务端已经给了 `Content-Disposition: attachment`，浏览器会直接落盘。
 * 走 fetch 再 `URL.createObjectURL` 要多占一份内存（作品包可能有几十 MB），
 * 而且丢掉「下载进度」这个浏览器原生能力。
 */
export function DemoDownload({ slug }: { slug: string }) {
  return (
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
      <a href={`/download/${encodeURIComponent(slug)}`} download className={styles.pillLinkSm}>
        下载作品
      </a>
      <span className={styles.factNote}>原始上传包（单文件作品为原文件）</span>
    </div>
  );
}

/** 页头封面小纸：只有 coverUrl 非空时才渲染。 */
export function PaperThumb({ coverUrl }: { coverUrl: string }) {
  return (
    <div className={styles.paperThumb}>
      <img src={coverUrl} alt="" />
    </div>
  );
}

/** 作品信息附页里的单条事实行。 */
export function FactRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={styles.factRow}>
      <span className="text-[13px] font-medium text-[var(--ink-4)]">{label}</span>
      <div className="text-sm text-[var(--ink-2)]">{children}</div>
    </div>
  );
}

/**
 * 模型声明后面的版本标记。
 *
 * `checkpoint` 为 null 时显示「未固定」——这是 E06 的硬要求：没填不等于最新版，
 * 留空或写「最新」都是在替作者说一句他没说过的话。有值时给 label，日期放 title，
 * 不占版面（日期常常只到月份，甚至没有）。
 */
export function ModelVersion({
  checkpoint,
}: {
  checkpoint: DemoDetail['models'][number]['checkpoint'];
}) {
  if (!checkpoint) {
    return (
      <span className={'ml-1 ' + styles.factNote} title="作者没有说明用的是哪一版">
        未固定
      </span>
    );
  }
  return (
    <span
      className={'ml-1 ' + styles.factNote}
      title={checkpoint.releasedOn ? `发布于 ${checkpoint.releasedOn}` : '发布日期未知'}
    >
      {checkpoint.label} 版
    </span>
  );
}

/**
 * 模型声明是作者自述，不是平台核验过的结论——文案里说清楚，
 * 否则读者会把它当成「这个作品确实跑在这些模型上」的保证。
 */
export function ModelDeclaration({ models }: { models: DemoDetail['models'] }) {
  if (models.length === 0) return null;
  return (
    <div className={styles.factRow}>
      <p className="m-0 text-sm text-[var(--ink-2)]">
        模型声明：
        {models.map((m, i) => (
          <span key={m.slug}>
            {i > 0 ? '、' : ''}
            <Link className={styles.textLink} to={`/models/${m.slug}`}>
              {m.name}
            </Link>
            <ModelVersion checkpoint={m.checkpoint} />
          </span>
        ))}
        <span className={'ml-2 ' + styles.factNote}>（作者自述，未经核验）</span>
      </p>
    </div>
  );
}

// 审核态提示文案。**必须同时看 lifecycleState**：对外内容由 published_revision_id
// 决定、审核态只描述当前版本（迁移 0014 的版本分离），所以「已发布 + 待审」是
// 作者改稿的正常状态——那时作品还在库里、也还发布着，说「不会出现在作品库里、
// 也不能发布」两句都是假的，而作者的下一步很可能就是再去点一次发布。
export function moderationBanner(state: string, lifecycle: string): string {
  if (state === 'pending') {
    return lifecycle === 'published'
      ? '新版本审核中：线上仍是上一版，通过之前这次的改动不会对外生效。'
      : '审核中：通过之前，这条不会出现在作品库里，也不能发布。';
  }
  return lifecycle === 'published'
    ? '新版本未通过审核：线上仍是上一版，改好后重新提交会再次进入待审队列。'
    : '审核未通过：改好之后重新提交，会再次进入待审队列。';
}
