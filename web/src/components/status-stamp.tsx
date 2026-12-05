import { useEffect, useRef, useState } from 'react';
import styles from './status-stamp.module.css';

export type StatusTone = 'success' | 'warn' | 'danger' | 'neutral';

export interface StatusStampProps {
  /**
   * 状态键（「生命周期:审核态」这类）。挂载之后它真的变了，才重新盖一次章；
   * 首次挂载与无关的重渲染都只是静静显示——列表每次重渲染都重放一遍就成了噪音。
   */
  stateKey: string;
  /** 印章上的字：两三个字最像章，「待审」「驳回」「已上线」。 */
  label: string;
  tone?: StatusTone;
  /** 骑在纸沿上：向上探出父容器的上沿（父容器自己留出上方的空隙）。 */
  straddle?: boolean;
  className?: string;
}

const TONE_CLASS: Record<StatusTone, string> = {
  success: styles.success,
  warn: styles.warn,
  danger: styles.danger,
  neutral: styles.neutral,
};

/**
 * 状态章（M-07「盖章」）：审核、上下架这类状态变更落在纸上时盖的印。
 *
 * 与徽章的分工：徽章是「贴上去的标签」，章是「事后盖上去的结论」——所以它带倾角、
 * 墨色不匀，并且**只在状态真的变了的时候落一次**。
 * 章上的字本身就是可读文本；另有一个只在变化时才出声的 status 区域负责播报。
 */
export function StatusStamp({
  stateKey,
  label,
  tone = 'neutral',
  straddle = false,
  className = '',
}: StatusStampProps) {
  const lastKey = useRef(stateKey);
  // 落过章的那一个状态键。用 state 而不是每次渲染时现算：播报会触发一次重渲染，
  // 现算的结果会在那一帧就翻回去，章还没落就被撤了
  const [landed, setLanded] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');

  useEffect(() => {
    if (stateKey !== lastKey.current) {
      setLanded(stateKey);
      setAnnouncement(`状态已更新：${label}`);
    }
    lastKey.current = stateKey;
  }, [stateKey, label]);

  const stamped = landed !== null && landed === stateKey;
  const classes =
    styles.stamp +
    ' ' +
    TONE_CLASS[tone] +
    (stamped ? ' ' + styles.stamped : '') +
    (straddle ? ' ' + styles.straddle : '') +
    (className ? ' ' + className : '');

  return (
    <>
      <span key={stateKey} className={classes} data-stamp={stamped ? 'true' : undefined}>
        {label}
      </span>
      <span role="status" className="sr-only">
        {announcement}
      </span>
    </>
  );
}
