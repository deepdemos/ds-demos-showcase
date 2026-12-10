import { Fragment, useEffect, useRef, useState, type CSSProperties } from 'react';
import { Link } from 'react-router';
import { Icon } from '@/components/ui';
import type { DemoSummary } from '@/api';
import { FolderShell } from './folder-shape';
import { useOpenDemo } from './use-open-demo';
import { useSheen } from './use-sheen';

export type DemoCardData = Pick<
  DemoSummary,
  'slug' | 'title' | 'coverUrl' | 'createdAt' | 'matchedIn'
> &
  Partial<Pick<DemoSummary, 'classifications' | 'no' | 'author' | 'rating' | 'demoType'>>;

const UNCLASSIFIED = '未分类';

/** 作品类型的短名，与 `GET /api/v1/demo-types` 的 name 保持一致；类型目录里新增一种时补一行。 */
const DEMO_TYPE_LABEL: Record<string, string> = {
  web: '网页作品',
  zip: '压缩包作品',
  link: '外部链接',
  godot: 'Godot 游戏',
  image: '图片作品',
  model: '三维模型',
};

/** 分类维度 → 色带（tokens.css 的 --band-*）。维度之外的取值不配色带。 */
const BAND_VAR: Record<string, string> = {
  genre: 'var(--band-genre)',
  technique: 'var(--band-technique)',
  subject: 'var(--band-subject)',
};

/**
 * 把分类维度折成一个 `--band` 自定义属性：卡片耳签左缘的竖条、素封面色带、分类签、
 * 筛选标签上的圆点、详情编号水印都从它取色——同一维度在全站是同一个色相。
 * 没有维度（未分类）或维度不在色带表里时返回 undefined，由样式各自回落。
 */
export function bandStyle(dimension: string | null | undefined): CSSProperties | undefined {
  const band = BAND_VAR[dimension ?? ''];
  return band ? ({ '--band': band } as CSSProperties) : undefined;
}

/** 作品主分类的色带（卡片、索引卡、水印用）：取第一个分类的维度。 */
export function primaryBand(classifications: DemoSummary['classifications'] | undefined) {
  return bandStyle(classifications?.[0]?.dimension);
}

/**
 * 分类色带的圆点：分类签、索引卡、目录行上跟在文字前的那一点，色相与耳签左缘的竖条同源。
 * 纯装饰；维度不在色带表里（未分类）时不画——灰色圆点会和「题材」分不清。
 */
export function BandDot({
  dimension,
  className,
}: {
  dimension: string | null | undefined;
  className?: string;
}) {
  const band = bandStyle(dimension);
  if (!band) return null;
  return (
    <span
      aria-hidden="true"
      className={'pp-band-dot' + (className ? ' ' + className : '')}
      style={band}
    />
  );
}

/** 档案编号 `NO.033`。没有编号（老服务端）时返回 null——不要拿列表下标顶替，下标会随筛选跳号。 */
export function formatArchiveNo(no: number | null | undefined): string | null {
  if (typeof no !== 'number' || !Number.isFinite(no) || no < 1) return null;
  return 'NO.' + String(Math.floor(no)).padStart(3, '0');
}

/** 作者的显示名。作者注销后 username 与 displayName 都是空串，回退成「匿名作者」。 */
export function authorLabel(author: DemoCardData['author']): string {
  if (!author) return '';
  return author.displayName || author.username || '匿名作者';
}

/** 作品类型的中文短名。类型目录之外的新类型显示原码，不替它编一个名字。 */
export function demoTypeLabel(type: string | null | undefined): string {
  if (!type) return '';
  return DEMO_TYPE_LABEL[type] ?? type;
}

/** 能在站内直接跑起来的作品类型：详情页给的是运行台，其余类型给的是图片、模型或外跳入口。 */
const RUNNABLE_TYPES: readonly string[] = ['web', 'zip', 'godot'];

export function isRunnable(type: string | null | undefined): boolean {
  return typeof type === 'string' && RUNNABLE_TYPES.includes(type);
}

/** 摘要行只用到这几列：索引卡、目录行这类不发整张卡的地方也能复用。 */
export type CardMetaSource = Pick<DemoCardData, 'createdAt'> &
  Partial<Pick<DemoSummary, 'classifications' | 'author' | 'rating' | 'demoType'>>;

/**
 * 卡片第二行：作者 · 类型 · 评分（设计风格 §5）。
 * 老服务端不带这些字段时逐项省略；一项都没有就退回「日期 · 其余分类」。
 */
export function cardMetaParts(demo: CardMetaSource): string[] {
  const parts = [
    authorLabel(demo.author),
    demo.demoType ? demoTypeLabel(demo.demoType) : '',
    demo.rating && demo.rating.count > 0 ? demo.rating.average.toFixed(1) + ' 分' : '',
  ].filter(Boolean);
  if (parts.length > 0) return parts;
  return [
    new Date(demo.createdAt).toLocaleDateString('zh-CN'),
    ...(demo.classifications ?? []).slice(1, 3).map((item) => item.label),
  ];
}

/** 题名首字：素封面上的大字。按码点取，不会把表情切成半个；没有题名时用「档」。 */
export function titleGlyph(title: string | null | undefined): string {
  return Array.from((title ?? '').trim())[0] ?? '档';
}

/** 磨砂 PP 一体式档案夹作品卡：作品库、首页、探索与搜索共用。 */
export function DemoCard({ demo }: { demo: DemoCardData }) {
  const hitLabel =
    demo.matchedIn === 'description'
      ? '简介命中'
      : demo.matchedIn === 'classification'
        ? '分类命中'
        : null;
  const hostRef = useRef<HTMLAnchorElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const to = '/demos/' + demo.slug;
  // 被点的这一张与详情页的运行台外框共用一个名字：卡片在原位放大成外框（M-02「翻开」）
  const open = useOpenDemo(demo.slug, to, { named: bodyRef, marked: hostRef });
  // 前袋的彩虹折射跟着指针慢慢偏（纯装饰）
  const sheen = useSheen();
  const [coverFailed, setCoverFailed] = useState(false);
  useEffect(() => {
    setCoverFailed(false);
  }, [demo.coverUrl]);
  const displayTitle = demo.title ?? '（无标题）';
  const classifications = demo.classifications ?? [];
  const primaryTag = classifications[0]?.label ?? UNCLASSIFIED;
  const noText = formatArchiveNo(demo.no);
  // 耳签写「编号 · 短分类」；没有编号时题签位置让给分类名
  const tabLabel = noText ?? primaryTag;
  const tabAside = noText ? primaryTag : undefined;
  const metaParts = cardMetaParts(demo);
  const metaText = metaParts.join(' · ');
  const band = primaryBand(classifications);

  return (
    <Link
      ref={hostRef}
      to={to}
      viewTransition
      className="pp-folder-card"
      style={band}
      onClick={open.onClick}
      onPointerEnter={(event) => {
        open.onPointerEnter();
        sheen.onPointerEnter(event);
      }}
      onPointerMove={sheen.onPointerMove}
      onPointerLeave={sheen.onPointerLeave}
      onFocus={open.onFocus}
      aria-busy={open.pending || undefined}
      data-pending={open.pending ? '' : undefined}
    >
      <div ref={bodyRef} className="pp-folder-card__body">
        <div className="pp-folder-card__shape-wrap">
          <FolderShell
            preset="card"
            tabLabel={tabLabel}
            tabAside={tabAside}
            tabTitle={noText ? noText + ' · ' + primaryTag : primaryTag}
            tabClassName={band ? 'pp-tab--band' : undefined}
            hostRef={hostRef}
            className="pp-folder-card__shape"
          >
            <div className="pp-folder-card__art">
              {demo.coverUrl && !coverFailed ? (
                <img
                  src={demo.coverUrl}
                  alt=""
                  decoding="async"
                  onError={() => setCoverFailed(true)}
                />
              ) : (
                // 素封面：编号、题名首字与分类色带排成一张档案封面，装饰性的，对辅助技术隐藏
                <>
                  <div className="pp-folder-card__plaincover" aria-hidden="true">
                    <span className="pp-folder-card__plaincover-no">{noText ?? UNCLASSIFIED}</span>
                    <span className="pp-folder-card__plaincover-glyph">
                      {titleGlyph(demo.title)}
                    </span>
                    <span className="pp-folder-card__plaincover-band" />
                  </div>
                  <span className="sr-only">无封面</span>
                </>
              )}
            </div>

            <div className="pp-folder-card__pocket">
              <h2 className="pp-folder-card__title" title={displayTitle}>
                {displayTitle}
              </h2>
              <p className="pp-folder-card__meta" title={metaText}>
                {metaParts.map((part, index) => (
                  <Fragment key={index}>
                    {index > 0 ? <span className="pp-folder-card__sep"> · </span> : null}
                    {part}
                  </Fragment>
                ))}
              </p>
            </div>
          </FolderShell>
        </div>

        {hitLabel ? <span className="pp-folder-card__top-meta">{hitLabel}</span> : null}

        <span className="pp-folder-card__callout" aria-hidden="true">
          <span>{open.pending ? '正在打开…' : '查看作品'}</span>
          <Icon name="arrowUpRight" size={13} />
        </span>
      </div>
    </Link>
  );
}
