import { useEffect, useRef, useState } from 'react';
import { useSystemReducedMotion } from './use-reduced-motion';
import styles from './ArchiveStartupOverlay.module.css';

// 与三维总览的九列一一对应，右侧先起波。
export function ArchivePaperColumns({ entering = false }: { entering?: boolean }) {
  const systemReducedMotion = useSystemReducedMotion();
  // 系统偏好一开始就要求减少动效时直接锁存结束，之后切回 no-preference 也不重播入场。
  const [finished, setFinished] = useState(() => entering && systemReducedMotion);
  const firstColumnRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    if (!entering || finished) return;
    if (systemReducedMotion) {
      setFinished(true);
      return;
    }
    const firstColumn = firstColumnRef.current;
    if (!firstColumn) return;
    const finish = () => setFinished(true);
    // React 18 不代理 animationcancel；动画被取消时也必须收口，避免九列节点留在 DOM。
    firstColumn.addEventListener('animationcancel', finish);
    firstColumn.addEventListener('webkitAnimationCancel', finish);
    return () => {
      firstColumn.removeEventListener('animationcancel', finish);
      firstColumn.removeEventListener('webkitAnimationCancel', finish);
    };
  }, [entering, finished, systemReducedMotion]);

  if (entering && (finished || systemReducedMotion || document.hidden)) return null;
  return (
    <div className={entering ? styles.paperEntry : styles.paperVeil} aria-hidden="true">
      {Array.from({ length: 9 }, (_, i) => (
        <span
          key={i}
          ref={i === 0 ? firstColumnRef : undefined}
          onAnimationEnd={entering && i === 0 ? () => setFinished(true) : undefined}
          style={entering ? { animationDelay: (8 - i) * 40 + 'ms' } : undefined}
        />
      ))}
    </div>
  );
}
