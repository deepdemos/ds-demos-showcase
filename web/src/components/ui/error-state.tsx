import { Button } from './button';
import styles from './error-state.module.css';

export interface ErrorStateProps {
  /** 一句话说清发生了什么，不要贴原始错误信息。 */
  title: string;
  /** 可选的排查提示或错误码。 */
  description?: string;
  /** 有就显示「重试」按钮。 */
  onRetry?: () => void;
  /** 重试进行中。 */
  retrying?: boolean;
}

/**
 * 错误状态。
 *
 * 注意两点：
 * 1. **不要把后端错误原文直接展示**——它可能带着路径、SQL 片段甚至连接串。
 *    调用方负责翻译成人话，这个组件只负责排版。
 * 2. 错误态要有出路：能重试就给重试，不能重试就说清去哪儿。
 */
export function ErrorState({ title, description, onRetry, retrying = false }: ErrorStateProps) {
  return (
    <div role="alert" className={styles.card}>
      <svg className={styles.art} viewBox="0 0 96 84" fill="none" aria-hidden="true">
        <ellipse cx="48" cy="74.5" rx="31" ry="4.5" fill="rgba(178, 56, 42, 0.1)" />
        <path
          d="M18 68H78Q82 68 82 64V26Q82 22 78 22H45Q42 22 42 19V17Q42 14 39 14H17Q14 14 14 17V64Q14 68 18 68Z"
          fill="#f1e9d9"
          stroke="rgba(146, 118, 76, 0.42)"
          strokeWidth="1.3"
          strokeLinejoin="round"
        />
        <path d="M20 26H76Q78 26 78 28V64H18V28Q18 26 20 26Z" fill="#e6dbc6" />
        <path
          d="M19 18.5H31"
          stroke="rgba(60, 50, 36, 0.32)"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
        <rect
          x="25"
          y="20"
          width="46"
          height="38"
          rx="3"
          fill="#fffdf9"
          stroke="rgba(150, 128, 92, 0.4)"
          strokeWidth="1.2"
        />
        <circle cx="70" cy="21" r="9" fill="#fbebe8" stroke="#d9a79f" strokeWidth="1.4" />
        <path
          d="M70 16.5v5.5M70 25.2v.4"
          stroke="#b2382a"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
        <path
          d="M12 46Q12 42 16 42H80Q84 42 84 46V66Q84 70 80 70H16Q12 70 12 66Z"
          fill="#f8f1e3"
          stroke="rgba(146, 118, 76, 0.42)"
          strokeWidth="1.3"
          strokeLinejoin="round"
        />
        <path
          d="M15 44.2H81"
          stroke="rgba(255, 255, 255, 0.95)"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
      </svg>
      <p className={styles.title}>{title}</p>
      {description && <p className={styles.description}>{description}</p>}
      {onRetry && (
        <div className={styles.actions}>
          <Button disabled={retrying} loader={retrying} onClick={onRetry}>
            {retrying ? '重试中…' : '重试'}
          </Button>
        </div>
      )}
    </div>
  );
}
