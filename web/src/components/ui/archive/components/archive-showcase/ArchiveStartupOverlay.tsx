import {
  useEffect,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type MouseEvent,
  type ReactElement,
} from 'react';
import { createPortal } from 'react-dom';
import { MistDissolveSurface, type MistDissolveBlockSpec } from '../../mist-dissolve-surface';
import {
  MIST_HIDE_DURATION_MS,
  MIST_RETURN_DURATION_MS,
  clamp01,
  easeOutQuad,
} from '../../mist-etch-dissolve';
import { Button } from '../ui';
import { ArchivePaperColumns } from './ArchivePaperColumns';
import styles from './ArchiveStartupOverlay.module.css';

export type StartupPhase = 'empty' | 'loading' | 'waiting' | 'started' | 'error';

export const STARTUP_REVEAL_DURATION_MS = MIST_RETURN_DURATION_MS;
export const STARTUP_HIDE_DURATION_MS = MIST_HIDE_DURATION_MS;

export interface ArchiveStartupOverlayProps {
  phase: StartupPhase;
  visible: boolean;
  fading: boolean;
  hideControls: boolean;
  reducedMotion: boolean;
  revealOnMount?: boolean;
  error?: unknown;
  onEnter: () => void;
  onReconnect?: () => void;
  onFadeComplete?: () => void;
  portalTarget?: HTMLElement | null;
}

export function ArchiveStartupOverlay({
  phase,
  visible,
  fading,
  hideControls,
  reducedMotion,
  revealOnMount = true,
  error,
  onEnter,
  onReconnect,
  onFadeComplete,
  portalTarget,
}: ArchiveStartupOverlayProps) {
  const inlineRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const headerRef = useRef<HTMLDivElement | null>(null);
  const barRef = useRef<HTMLElement | null>(null);
  const controlsRef = useRef<HTMLDivElement | null>(null);
  const surfaceRef = useRef<MistDissolveSurface | null>(null);
  const backdropRafRef = useRef(0);
  const onFadeCompleteRef = useRef(onFadeComplete);
  onFadeCompleteRef.current = onFadeComplete;
  const reducedMotionRef = useRef(reducedMotion);
  reducedMotionRef.current = reducedMotion;
  const revealOnMountRef = useRef(revealOnMount);
  revealOnMountRef.current = revealOnMount;
  const fadingRef = useRef(fading);
  fadingRef.current = fading;

  rootRef.current = portalTarget ?? inlineRef.current;

  const isStartupHeader = phase !== 'empty' && phase !== 'error';
  const showControls = isStartupHeader && !hideControls;

  useLayoutEffect(() => {
    const el = portalTarget;
    if (!el) return;
    el.hidden = !visible;
    el.inert = fading || !visible;
    if (!visible) return;
    const waiting = phase === 'waiting';
    const classes = [
      styles.loading,
      fading ? styles.loaded : '',
      fading ? 'loaded' : '',
      reducedMotion ? styles.reduceMotion : '',
    ]
      .filter(Boolean)
      .join(' ');
    el.className = classes;
    el.dataset.entry =
      phase === 'empty' ? 'empty' : phase === 'error' ? 'error' : waiting ? 'waiting' : 'loading';
    el.setAttribute('role', 'dialog');
    if (phase === 'empty') {
      el.setAttribute('aria-modal', 'false');
      el.setAttribute('aria-labelledby', 'empty-archive-title');
      el.removeAttribute('aria-describedby');
      el.removeAttribute('aria-label');
    } else if (phase === 'error') {
      el.setAttribute('aria-modal', 'true');
      el.setAttribute('aria-labelledby', 'startup-error-title');
      el.setAttribute('aria-describedby', 'startup-error-help');
      el.removeAttribute('aria-label');
    } else {
      el.setAttribute('aria-modal', 'true');
      el.setAttribute('aria-label', '进入 DeepDemos 档案终端');
      el.removeAttribute('aria-labelledby');
      el.removeAttribute('aria-describedby');
    }
  }, [portalTarget, phase, visible, fading, reducedMotion]);

  useLayoutEffect(() => {
    if (!visible || !isStartupHeader) {
      surfaceRef.current?.dispose();
      surfaceRef.current = null;
      return;
    }
    const header = headerRef.current;
    if (!header) return;

    const blocks: MistDissolveBlockSpec[] = [];
    if (barRef.current) {
      blocks.push({
        el: barRef.current,
        variant: 'text',
        cols: 10,
        rows: 2,
        delay: 0,
        span: 0.74,
        hideDelay: 0.14,
        hideSpan: 0.7,
      });
    }
    if (showControls && controlsRef.current) {
      blocks.push({
        el: controlsRef.current,
        variant: 'text',
        cols: 10,
        rows: 3,
        delay: 0.24,
        span: 0.74,
        hideDelay: 0.16,
        hideSpan: 0.74,
      });
    }

    const surface = new MistDissolveSurface({
      svgHost: header,
      blocks,
      revealDuration: STARTUP_REVEAL_DURATION_MS,
      hideDuration: STARTUP_HIDE_DURATION_MS,
      mode: 'state',
    });
    surfaceRef.current = surface;
    header.style.removeProperty('opacity');
    if (backdropRef.current) {
      backdropRef.current.style.removeProperty('opacity');
    }

    const root = portalTarget ?? inlineRef.current;
    if (revealOnMountRef.current && !reducedMotionRef.current && !fadingRef.current) {
      if (root) root.dataset.dissolving = 'true';
      surface.reveal(true, () => {
        if (root && !fadingRef.current) {
          root.dataset.dissolving = 'false';
        }
      });
    } else if (root) {
      root.dataset.dissolving = 'false';
    }

    return () => {
      if (backdropRafRef.current) {
        cancelAnimationFrame(backdropRafRef.current);
        backdropRafRef.current = 0;
      }
      surface.dispose();
      if (surfaceRef.current === surface) {
        surfaceRef.current = null;
      }
    };
  }, [visible, isStartupHeader, showControls, portalTarget]);

  useEffect(() => {
    const stopBackdropRaf = () => {
      if (backdropRafRef.current) {
        cancelAnimationFrame(backdropRafRef.current);
        backdropRafRef.current = 0;
      }
    };

    const root = portalTarget ?? inlineRef.current;
    const backdrop = backdropRef.current;
    const header = headerRef.current;
    const columns = backdrop?.querySelectorAll('span');

    if (!visible || !fading) {
      stopBackdropRaf();
      backdrop?.style.removeProperty('opacity');
      columns?.forEach((column) => column.style.removeProperty('opacity'));
      header?.style.removeProperty('opacity');
      return;
    }

    if (!isStartupHeader || reducedMotion || document.hidden) {
      stopBackdropRaf();
      surfaceRef.current?.cancel();
      if (root) root.dataset.dissolving = 'false';
      if (backdrop) backdrop.style.opacity = '0';
      if (header) header.style.opacity = '0';
      onFadeCompleteRef.current?.();
      return;
    }

    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      stopBackdropRaf();
      // 同步锁住最终透明态，避免 MistDissolveSurface.clearActiveStyles() 后到 React 卸载之间出现单帧回闪。
      if (header) header.style.opacity = '0';
      if (backdrop) backdrop.style.opacity = '0';
      if (root) root.dataset.dissolving = 'false';
      onFadeCompleteRef.current?.();
    };

    if (root) root.dataset.dissolving = 'true';
    const remaining = surfaceRef.current ? surfaceRef.current.hide(true, finish) : 0;
    if (remaining <= 0) {
      finish();
      return;
    }

    const duration = Math.max(1, remaining);
    const fadeStart = performance.now();
    const stepBackdrop = (now: number) => {
      backdropRafRef.current = 0;
      if (finished) return;
      const raw = clamp01((now - fadeStart) / duration);
      // 细线先蚀刻出 12% 轮廓，再随暖纸底幕一同消散，透出后方升起的三维档案。
      const veilProgress = clamp01((raw - 0.12) / 0.88);
      if (backdrop) {
        backdrop.style.opacity = (1 - veilProgress ** 3).toFixed(3);
        columns?.forEach((column, i) => {
          const delay = (columns.length - 1 - i) * 0.055;
          const progress = clamp01((veilProgress - delay) / 0.56);
          column.style.opacity = (1 - easeOutQuad(progress)).toFixed(3);
        });
      }
      if (raw < 1) {
        backdropRafRef.current = requestAnimationFrame(stepBackdrop);
      }
    };
    backdropRafRef.current = requestAnimationFrame(stepBackdrop);

    return () => {
      finished = true;
      stopBackdropRaf();
    };
  }, [visible, fading, isStartupHeader, reducedMotion, portalTarget]);

  useEffect(() => {
    if (!portalTarget || !visible) return;
    const waiting = phase === 'waiting';
    const onClick = (e: globalThis.MouseEvent) => {
      e.stopPropagation();
      if (waiting) onEnter();
    };
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === 'Enter' || e.key === ' ') {
        if (waiting) {
          e.preventDefault();
          onEnter();
        }
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        const btn = portalTarget.querySelector<HTMLButtonElement>('.entry-start');
        if (btn && !btn.disabled) btn.focus();
      }
    };
    portalTarget.addEventListener('click', onClick);
    portalTarget.addEventListener('keydown', onKeyDown);
    return () => {
      portalTarget.removeEventListener('click', onClick);
      portalTarget.removeEventListener('keydown', onKeyDown);
    };
  }, [portalTarget, visible, phase, onEnter]);

  useEffect(() => {
    const root = inlineRef.current;
    if (!root) return;
    root.inert = fading;
  }, [fading]);

  useEffect(() => {
    if (!visible) return;
    const root = portalTarget ?? inlineRef.current;
    if (!root) return;
    if (phase === 'waiting' && !fading) {
      root.querySelector<HTMLButtonElement>('.entry-start')?.focus({
        preventScroll: true,
      });
    } else if (phase === 'error') {
      root.querySelector<HTMLButtonElement>('.error-state .entry-start')?.focus({
        preventScroll: true,
      });
    }
  }, [portalTarget, phase, fading, visible]);

  if (!visible) return null;

  let body: ReactElement;
  if (phase === 'empty') {
    body = (
      <>
        <div ref={backdropRef} className={styles.loadingBackdrop} aria-hidden="true" />
        <div className={styles.emptyState} role="status">
          <h1 id="empty-archive-title">暂无档案</h1>
          <p>当前没有可浏览的作品。</p>
        </div>
      </>
    );
  } else if (phase === 'error') {
    const reason =
      error instanceof Error && error.message ? error.message : String(error ?? '未知错误');
    body = (
      <>
        <div ref={backdropRef} className={styles.loadingBackdrop} aria-hidden="true" />
        <i className={styles.loadingBar} hidden aria-hidden="true" />
        <div className={`error-state ${styles.errorState}`}>
          <strong id="startup-error-title">CONNECTION INTERRUPTED</strong>
          <p id="startup-error-help">
            档案终端未能载入。请检查网络和浏览器硬件加速设置，然后重新连接。
          </p>
          <p className={`error-detail ${styles.errorDetail}`}>{reason}</p>
          <Button
            className={`entry-start ${styles.errorReconnect}`}
            onClick={() => {
              if (onReconnect) onReconnect();
              else location.reload();
            }}
          >
            RECONNECT →
          </Button>
        </div>
      </>
    );
  } else {
    const waiting = phase === 'waiting';
    body = (
      <>
        <div
          ref={backdropRef}
          className={`${styles.loadingBackdrop} ${styles.waveBackdrop}`}
          aria-hidden="true"
        >
          <ArchivePaperColumns />
        </div>
        <div ref={headerRef} className={`loading-header ${styles.loadingHeader}`}>
          <i ref={barRef} className={styles.loadingBar} aria-hidden="true" />
          {showControls ? (
            <div ref={controlsRef} className={`entry-controls ${styles.entryControls}`}>
              <Button
                className={`entry-start ${styles.entryStart}`}
                disabled={!waiting}
                onClick={(e) => {
                  e.stopPropagation();
                  if (waiting) onEnter();
                }}
              >
                {waiting ? '点击进入 →' : '正在准备终端…'}
              </Button>
              <p className={`entry-status ${styles.entryStatus}`} role="status">
                {waiting ? '轻触屏幕或按 Enter 开始' : '资源就绪后即可进入'}
              </p>
            </div>
          ) : null}
        </div>
      </>
    );
  }

  if (portalTarget) {
    return createPortal(body, portalTarget);
  }

  const waiting = phase === 'waiting';
  const classes = [
    styles.loading,
    fading ? styles.loaded : '',
    fading ? 'loaded' : '',
    reducedMotion ? styles.reduceMotion : '',
  ]
    .filter(Boolean)
    .join(' ');

  if (phase === 'empty') {
    return (
      <div
        id="loading"
        ref={inlineRef}
        className={classes}
        data-entry="empty"
        aria-labelledby="empty-archive-title"
      >
        {body}
      </div>
    );
  }

  if (phase === 'error') {
    return (
      <div
        id="loading"
        ref={inlineRef}
        className={classes}
        data-entry="error"
        role="dialog"
        aria-modal="true"
        aria-labelledby="startup-error-title"
        aria-describedby="startup-error-help"
      >
        {body}
      </div>
    );
  }

  return (
    <div
      id="loading"
      ref={inlineRef}
      className={classes}
      role={showControls ? 'dialog' : 'status'}
      aria-modal={showControls ? 'true' : undefined}
      aria-label={showControls ? '进入 DeepDemos 档案终端' : '正在加载档案场景'}
      data-entry={waiting ? 'waiting' : 'loading'}
      onClick={(e: MouseEvent<HTMLDivElement>) => {
        e.stopPropagation();
        if (waiting) onEnter();
      }}
      onKeyDown={(e: KeyboardEvent<HTMLDivElement>) => {
        e.stopPropagation();
        if (e.key === 'Enter' || e.key === ' ') {
          if (waiting) {
            e.preventDefault();
            onEnter();
          }
          return;
        }
        if (e.key === 'Tab') {
          e.preventDefault();
          const btn = inlineRef.current?.querySelector<HTMLButtonElement>('.entry-start');
          if (btn && !btn.disabled) btn.focus();
        }
      }}
    >
      {body}
    </div>
  );
}
