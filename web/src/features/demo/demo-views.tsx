import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Link } from 'react-router';
import { Button } from '@/components/ui';
import type { DemoSummary } from '@/api';
import { BandDot, DemoCard, authorLabel, cardMetaParts, formatArchiveNo } from './demo-card';
import { motionMs, prefersReducedMotion } from './motion';
import { useOpenDemo } from './use-open-demo';
import styles from '@/routes/demos-views.module.css';

/** 作品库的三种摆放方式：架上（文件夹网格）/ 索引卡（目录柜）/ 目录（清单行）。同一批作品，只换摆法。 */
export const DEMO_VIEWS = ['grid', 'index', 'list'] as const;
export type DemoView = (typeof DEMO_VIEWS)[number];

const VIEW_LABELS: Record<DemoView, string> = {
  grid: '架上',
  index: '索引卡',
  list: '目录',
};

/** URL 里的 view 只认这三种，其余一律回「架上」——URL 是用户能改的。 */
export function readDemoView(raw: string | null): DemoView {
  return (DEMO_VIEWS as readonly string[]).includes(raw ?? '') ? (raw as DemoView) : 'grid';
}

export function DemoViewSwitcher({
  value,
  onChange,
  className = '',
}: {
  value: DemoView;
  onChange: (next: DemoView) => void;
  className?: string;
}) {
  return (
    <div
      className={styles.viewSwitcher + (className ? ' ' + className : '')}
      role="group"
      aria-label="作品的摆放方式"
    >
      {DEMO_VIEWS.map((view) => (
        <Button
          key={view}
          type="button"
          inline
          className={styles.viewBtn}
          aria-pressed={value === view}
          onClick={() => onChange(view)}
        >
          {VIEW_LABELS[view]}
        </Button>
      ))}
    </div>
  );
}

/** 点索引卡 / 目录行同样先把详情备好再做过场（整层淡入淡出，它们不是夹体，不参与共享元素）。 */
function useDemoLink(demo: DemoSummary) {
  return useOpenDemo(demo.slug, '/demos/' + demo.slug);
}

function IndexCard({ demo }: { demo: DemoSummary }) {
  const open = useDemoLink(demo);
  const no = formatArchiveNo(demo.no);
  return (
    <Link
      to={'/demos/' + demo.slug}
      viewTransition
      className={styles.indexCard}
      onClick={open.onClick}
      onPointerEnter={open.onPointerEnter}
      onFocus={open.onFocus}
      aria-busy={open.pending || undefined}
    >
      <span className={styles.indexCardEar}>
        {no ? (
          <>
            <span className={styles.mono}>{no}</span>
            <span aria-hidden="true"> · </span>
          </>
        ) : null}
        <span className={styles.bandCell}>
          <BandDot dimension={demo.classifications?.[0]?.dimension} />
          {(demo.classifications ?? [])[0]?.label ?? '未分类'}
        </span>
      </span>
      <span className={styles.indexCardTitle}>{demo.title ?? '（无标题）'}</span>
      <span className={styles.indexCardMeta}>{cardMetaParts(demo).join(' · ')}</span>
    </Link>
  );
}

function CatalogRow({ demo }: { demo: DemoSummary }) {
  const open = useDemoLink(demo);
  const no = formatArchiveNo(demo.no);
  return (
    <tr>
      <td className={styles.mono}>{no ?? '—'}</td>
      <td>
        <Link
          to={'/demos/' + demo.slug}
          viewTransition
          className={styles.catalogTitle}
          onClick={open.onClick}
          onPointerEnter={open.onPointerEnter}
          onFocus={open.onFocus}
          aria-busy={open.pending || undefined}
        >
          {demo.title ?? '（无标题）'}
        </Link>
      </td>
      <td data-secondary>{demo.author ? authorLabel(demo.author) : '—'}</td>
      <td data-secondary>
        <span className={styles.bandCell}>
          <BandDot dimension={demo.classifications?.[0]?.dimension} />
          {(demo.classifications ?? [])[0]?.label ?? '未分类'}
        </span>
      </td>
      <td className={styles.mono}>
        {demo.rating && demo.rating.count > 0 ? demo.rating.average.toFixed(1) : '—'}
      </td>
      <td data-secondary className={styles.mono}>
        {new Date(demo.createdAt).toLocaleDateString('zh-CN')}
      </td>
    </tr>
  );
}

/** 目录视图：单列紧凑清单，核对筛选结果用。窄屏只留编号 / 题名 / 评分三列。 */
export function DemoCatalogTable({ items }: { items: readonly DemoSummary[] }) {
  return (
    <table className={styles.catalog}>
      <thead>
        <tr>
          <th scope="col">编号</th>
          <th scope="col">题名</th>
          <th scope="col" data-secondary>
            作者
          </th>
          <th scope="col" data-secondary>
            分类
          </th>
          <th scope="col">评分</th>
          <th scope="col" data-secondary>
            日期
          </th>
        </tr>
      </thead>
      <tbody>
        {items.map((demo) => (
          <CatalogRow key={demo.slug} demo={demo} />
        ))}
      </tbody>
    </table>
  );
}

/** 旧卡离场的时长跟 CSS 的 --dur-base 走：覆盖层多留一刻会挡住新卡的悬停。 */
const EXIT_MS = motionMs('--dur-base', 220);

interface Leaving {
  items: readonly DemoSummary[];
  /** 离场那一批的指纹，兼作 React key：同一时刻只留最近一批的余影。 */
  key: string;
}

export interface DemoResultListProps {
  items: readonly DemoSummary[];
  /** 结果集的指纹（页码 / 搜索词 / 筛选 / 排序）。它一变就是「换了一批」，归档动效由此触发；换摆放方式不算。 */
  signature: string;
  view: DemoView;
  /** 加载中 / 出错 / 没有结果时由页面自己画骨架屏或空态，这里只留离场的旧卡。 */
  hidden?: boolean;
}

/**
 * 作品结果区：三种摆放方式 + M-04「归档」。
 *
 * 换一批结果时，旧卡在原地下沉淡出（覆盖在新内容上，不占布局），新卡自下升起、错峰 30ms（最多 8 张）。
 * 减少动态效果时不做离场，入场由 base.css 的全局降级收成瞬变。
 */
export function DemoResultList({ items, signature, view, hidden = false }: DemoResultListProps) {
  const [leaving, setLeaving] = useState<Leaving | null>(null);
  const seenRef = useRef<{ items: readonly DemoSummary[]; signature: string } | null>(null);
  const exitTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const seen = seenRef.current;
    seenRef.current = { items, signature };
    if (!seen || seen.signature === signature || seen.items.length === 0) return;
    if (prefersReducedMotion()) return;
    setLeaving({ items: seen.items, key: 'leaving:' + seen.signature });
    if (exitTimerRef.current !== null) window.clearTimeout(exitTimerRef.current);
    exitTimerRef.current = window.setTimeout(() => {
      exitTimerRef.current = null;
      setLeaving(null);
    }, EXIT_MS);
  }, [items, signature]);

  useEffect(
    () => () => {
      if (exitTimerRef.current !== null) window.clearTimeout(exitTimerRef.current);
    },
    [],
  );

  const stagger = (index: number) => ({ '--enter-i': index }) as CSSProperties;

  return (
    <div className={styles.results} data-testid="demo-results">
      {leaving ? (
        // 离场的旧卡只是余影：不进无障碍树、不可聚焦、不响应指针
        <ul
          key={leaving.key}
          className={styles.gridLeaving}
          aria-hidden="true"
          {...({ inert: '' } as Record<string, string>)}
        >
          {leaving.items.map((demo) => (
            <li key={demo.slug}>
              <DemoCard demo={demo} />
            </li>
          ))}
        </ul>
      ) : null}

      {hidden ? null : view === 'grid' ? (
        <ul key={signature} className={styles.grid}>
          {items.map((demo, index) => (
            <li key={demo.slug} style={stagger(index)}>
              <DemoCard demo={demo} />
            </li>
          ))}
        </ul>
      ) : view === 'index' ? (
        <ul key={signature} className={styles.indexDrawer} aria-label="作品索引卡">
          {items.map((demo, index) => (
            <li key={demo.slug} style={stagger(index)}>
              <IndexCard demo={demo} />
            </li>
          ))}
        </ul>
      ) : (
        <div key={signature} className={styles.catalogWrap}>
          <DemoCatalogTable items={items} />
        </div>
      )}
    </div>
  );
}
