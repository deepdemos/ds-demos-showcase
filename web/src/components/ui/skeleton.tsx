import type { CSSProperties } from 'react';
import styles from './skeleton.module.css';

export interface SkeletonProps {
  /** 要画几行占位条；取档形态下是夹里露出的几张纸（最多 5 张）。默认 3。 */
  lines?: number;
  /** 单行高度，用 Tailwind 的 h-* 类表达，例如 `h-4`。只对细条形态有效。 */
  lineHeight?: string;
  /**
   * 形态。`archive`（M-10「取档」）= 空文件夹轮廓描边 + 耳签滑入，整块内容在取时用；
   * `lines` = 细条。不传时：3 行及以上默认取档，1–2 行是行内小占位，仍是细条。
   * 贴在面板、弹层、附页正文这类小地方里的，显式传 `lines`。
   */
  variant?: 'lines' | 'archive';
  /** 取档时读给读屏的一句话。默认「正在取档」。 */
  label?: string;
}

/**
 * 骨架屏。只在「首屏还没拿到数据」时用；已经有数据再刷新时不要换成骨架，
 * 那会让页面闪一下，比不动更难受（列表页用 isFetching 做淡出更合适）。
 */
export function Skeleton({
  lines = 3,
  lineHeight = 'h-4',
  variant,
  label = '正在取档',
}: SkeletonProps) {
  if ((variant ?? (lines >= 3 ? 'archive' : 'lines')) === 'archive') {
    return <ArchiveSkeleton lines={lines} label={label} />;
  }
  return (
    <div aria-hidden className={styles.root}>
      {Array.from({ length: lines }, (_, i) => (
        <div
          key={i}
          className={`${styles.line} ${lineHeight} ${i === lines - 1 ? 'w-3/5' : 'w-full'}`}
        />
      ))}
    </div>
  );
}

/* 夹体：上沿在 y=36；耳签从同一高度起，贴在左上角 */
const BODY_PATH = 'M8 46 Q8 36 18 36 H342 Q352 36 352 46 V172 Q352 182 342 182 H18 Q8 182 8 172 Z';
const EAR_PATH = 'M8 36 V16 Q8 4 20 4 H112 Q122 4 128 11 L136 28 Q141 36 150 36';

/** M-10「取档」：整块内容在取时，画一只还没装东西的空文件夹。 */
function ArchiveSkeleton({ lines, label }: { lines: number; label: string }) {
  const sheets = Math.min(Math.max(Math.trunc(lines) || 1, 1), 5);
  return (
    <div
      className={styles.archive}
      aria-busy="true"
      // 夹子的高度跟着行数走，封顶 240px：6 行的列表与 3 行的小节取出来的夹子不一样大
      style={{ '--archive-h': `${Math.min(240, 72 + lines * 20)}px` } as CSSProperties}
    >
      <svg
        className={styles.folder}
        viewBox="0 0 360 190"
        preserveAspectRatio="none"
        aria-hidden="true"
        focusable="false"
      >
        <path className={styles.outline} pathLength={100} d={BODY_PATH} />
        <path className={styles.trace} pathLength={100} d={BODY_PATH} />
        <path className={styles.ear} pathLength={100} d={EAR_PATH} />
        {Array.from({ length: sheets }, (_, i) => (
          <rect
            key={i}
            className={styles.sheet}
            x={40 + i * 7}
            y={160 - i * 24}
            width={240 - i * 24}
            height={12}
            rx={6}
          />
        ))}
      </svg>
      <span className={styles.srOnly}>{label}</span>
    </div>
  );
}
