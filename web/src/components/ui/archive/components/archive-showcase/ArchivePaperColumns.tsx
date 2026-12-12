import { useState } from 'react';
import styles from './ArchiveStartupOverlay.module.css';

// 与三维总览的九列一一对应，右侧先起波。
export function ArchivePaperColumns({ entering = false }: { entering?: boolean }) {
  const [finished, setFinished] = useState(false);
  if (entering && (finished || document.hidden)) return null;
  return (
    <div className={entering ? styles.paperEntry : styles.paperVeil} aria-hidden="true">
      {Array.from({ length: 9 }, (_, i) => (
        <span
          key={i}
          onAnimationEnd={entering && i === 0 ? () => setFinished(true) : undefined}
          style={entering ? { animationDelay: (8 - i) * 40 + 'ms' } : undefined}
        />
      ))}
    </div>
  );
}
