import type { ReactNode } from 'react';
import styles from './empty-state.module.css';

export interface EmptyStateProps {
  /** 一句话说清「这里为什么是空的」。不要写成「暂无数据」。 */
  title: string;
  /** 可选的补充说明：怎么才会有数据。 */
  description?: string;
  /** 可选的操作，例如「去发布」。 */
  action?: ReactNode;
}

/**
 * 空状态。区分「还没有内容」和「筛选后没有结果」是调用方的事——
 * 这个组件只负责把这句话说清楚，以及给一个下一步动作的位置。
 */
export function EmptyState({ title, description, action }: EmptyStateProps) {
  return (
    <div className={styles.card}>
      {/* M-11「空夹」：一只打开的文件夹，里面只有一张虚线画出来的缺页轮廓。
          入场时前袋抬起 6px——夹子是「打开给你看的」，不是一张静止的插图 */}
      <svg className={styles.art} viewBox="0 0 96 84" fill="none" aria-hidden="true">
        <ellipse cx="48" cy="74.5" rx="31" ry="4.5" fill="rgba(104, 84, 54, 0.1)" />
        <path
          d="M18 68H78Q82 68 82 64V26Q82 22 78 22H45Q42 22 42 19V17Q42 14 39 14H17Q14 14 14 17V64Q14 68 18 68Z"
          fill="#f1e9d9"
          stroke="rgba(146, 118, 76, 0.42)"
          strokeWidth="1.3"
          strokeLinejoin="round"
        />
        <path d="M20 26H76Q78 26 78 28V64H18V28Q18 26 20 26Z" fill="#e6dbc6" />
        <path d="M19 26.5H77V36H19Z" fill="rgba(120, 98, 66, 0.1)" />
        <rect
          className={styles.missingSheet}
          x="31"
          y="31"
          width="34"
          height="30"
          rx="2"
          stroke="rgba(60, 50, 36, 0.26)"
          strokeWidth="1.3"
          strokeDasharray="3 4"
        />
        <path
          className={styles.pencilLine}
          d="M37 40H59M37 46H55M37 52H50"
          stroke="rgba(60, 50, 36, 0.2)"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
        <path
          d="M19 18.5H31"
          stroke="rgba(60, 50, 36, 0.32)"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
        <g className={styles.pocket}>
          <path
            d="M12 52Q12 48 16 48H80Q84 48 84 52V66Q84 70 80 70H16Q12 70 12 66Z"
            fill="#f8f1e3"
            stroke="rgba(146, 118, 76, 0.42)"
            strokeWidth="1.3"
            strokeLinejoin="round"
          />
          <path
            d="M15 50.2H81"
            stroke="rgba(255, 255, 255, 0.95)"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
        </g>
      </svg>
      <p className={styles.title}>{title}</p>
      {description && <p className={styles.description}>{description}</p>}
      {action && <div className={styles.actions}>{action}</div>}
    </div>
  );
}
