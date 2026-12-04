import { forwardRef, useEffect, useId, useImperativeHandle, useRef } from 'react';
import { Button } from '../button';
import {
  DETAIL_DOM_HEIGHT,
  DETAIL_DOM_WIDTH,
  type ArchiveProjectionFrame,
} from '../archive/detail-card-projection';
import styles from './DetailCardOverlay.module.css';

export interface DetailCardOverlayProps {
  title: string;
  description: string;
  author?: string;
  /** 正文默认取 description，详情可给更长的正文。 */
  body?: string;
  /** 详情内容是否在展示：展开中与收起过程中都为 true。 */
  detailVisible: boolean;
  /** 三维场景不可用时，阅读层退化为文档流里的普通正文。 */
  fallback?: boolean;
  onOpen: () => void;
  onClose: () => void;
}

export interface DetailCardOverlayHandle {
  /** 逐帧写入投影；null 表示投影失效（回退或上下文丢失）。 */
  applyProjection(frame: ArchiveProjectionFrame | null): void;
}

const READING_VARIABLES = [
  '--archive-reading-transform',
  '--archive-render-scale',
  '--archive-reading-visibility',
  '--archive-reading-detail',
] as const;

/**
 * 卡面上的阅读层：直接渲染原生 DOM，投影矩阵由场景逐帧写入 CSS 变量。
 * 摘要与详情共用一层，靠 detailProgress 交叉淡入淡出，收起完成后才卸载正文。
 */
export const DetailCardOverlay = forwardRef<DetailCardOverlayHandle, DetailCardOverlayProps>(
  function DetailCardOverlay(
    {
      title,
      description,
      author,
      body = description,
      detailVisible,
      fallback = false,
      onOpen,
      onClose,
    },
    ref,
  ) {
    const rootRef = useRef<HTMLElement>(null);
    const bodyRef = useRef<HTMLDivElement>(null);
    const detailVisibleRef = useRef(detailVisible);
    const focusPending = useRef(detailVisible);
    const openButtonId = useId();

    useImperativeHandle(
      ref,
      () => ({
        applyProjection(frame) {
          const root = rootRef.current;
          if (!root) return;
          if (frame === null) {
            for (const property of READING_VARIABLES) root.style.removeProperty(property);
            return;
          }
          root.style.setProperty('--archive-reading-transform', frame.matrix3d);
          root.style.setProperty('--archive-render-scale', String(frame.renderScale));
          root.style.setProperty('--archive-reading-visibility', 'visible');
          root.style.setProperty('--archive-reading-detail', String(frame.detailProgress));
          if (focusPending.current && bodyRef.current) {
            bodyRef.current.focus();
            focusPending.current = false;
          }
        },
      }),
      [],
    );

    // 展开时焦点进入正文，收起完成后回到「查看详情」，键盘用户不会掉到页面顶部。
    useEffect(() => {
      const wasVisible = detailVisibleRef.current;
      detailVisibleRef.current = detailVisible;
      if (detailVisible) {
        focusPending.current =
          !fallback && !rootRef.current?.style.getPropertyValue('--archive-reading-visibility');
        if (!focusPending.current) bodyRef.current?.focus();
      } else if (wasVisible) {
        focusPending.current = false;
        const document = rootRef.current?.ownerDocument;
        document?.getElementById(openButtonId)?.focus();
      }
    }, [detailVisible, fallback, openButtonId]);

    return (
      <article
        ref={rootRef}
        onKeyDown={(event) => {
          if (!detailVisible || event.key !== 'Escape' || event.defaultPrevented) return;
          event.preventDefault();
          onClose();
        }}
        className={fallback ? styles.fallback : styles.reading}
        style={fallback ? undefined : { width: DETAIL_DOM_WIDTH, height: DETAIL_DOM_HEIGHT }}
      >
        <div
          className={styles.summary}
          data-inactive={detailVisible}
          aria-hidden={detailVisible || undefined}
        >
          <h3 className={styles.title}>{title}</h3>
          <p className={styles.description}>{description}</p>
          <div className={styles.actions}>
            <Button id={openButtonId} onClick={onOpen} tabIndex={detailVisible ? -1 : undefined}>
              查看详情
            </Button>
          </div>
        </div>
        {detailVisible && (
          <div className={styles.detail}>
            <header className={styles.header}>
              <h3 className={styles.title}>{title}</h3>
              {author && <p className={styles.author}>{author}</p>}
            </header>
            <div
              ref={bodyRef}
              className={styles.body}
              role="group"
              aria-label="档案正文"
              tabIndex={0}
            >
              {body}
            </div>
            <div className={styles.actions}>
              <Button onClick={onClose}>返回</Button>
            </div>
          </div>
        )}
      </article>
    );
  },
);
