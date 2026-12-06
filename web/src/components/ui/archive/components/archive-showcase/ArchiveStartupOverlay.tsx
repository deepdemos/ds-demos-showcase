import {
  useEffect,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type MouseEvent,
  type ReactElement,
} from 'react';
import { createPortal } from 'react-dom';
import { Button } from '../ui';
import styles from './ArchiveStartupOverlay.module.css';

export type StartupPhase = 'empty' | 'loading' | 'waiting' | 'started' | 'error';

export interface ArchiveStartupOverlayProps {
  phase: StartupPhase;
  visible: boolean;
  fading: boolean;
  hideControls: boolean;
  reducedMotion: boolean;
  error?: unknown;
  onEnter: () => void;
  onReconnect?: () => void;
  portalTarget?: HTMLElement | null;
}

export function ArchiveStartupOverlay({
  phase,
  visible,
  fading,
  hideControls,
  reducedMotion,
  error,
  onEnter,
  onReconnect,
  portalTarget,
}: ArchiveStartupOverlayProps) {
  const inlineRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLElement | null>(null);
  rootRef.current = portalTarget ?? inlineRef.current;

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
      <div className={styles.emptyState} role="status">
        <h1 id="empty-archive-title">暂无档案</h1>
        <p>当前没有可浏览的作品。</p>
      </div>
    );
  } else if (phase === 'error') {
    const reason =
      error instanceof Error && error.message ? error.message : String(error ?? '未知错误');
    body = (
      <>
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
          className={`loading-mark ${styles.loadingMark}`}
          role="img"
          aria-label="DeepDemos — AI Demo Archive"
        >
          <span className={`loading-wordmark ${styles.loadingWordmark}`}>DEEPDEMOS</span>
          <span className={`loading-subtitle ${styles.loadingSubtitle}`}>AI DEMO ARCHIVE</span>
        </div>
        <span className={styles.loadingLabel}>
          {waiting ? 'DEEPDEMOS / READY' : 'CONNECTING TO DEEPDEMOS'}
        </span>
        <i className={styles.loadingBar} aria-hidden="true" />
        <div
          className={`entry-controls ${styles.entryControls}`}
          style={hideControls ? { visibility: 'hidden' } : undefined}
        >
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
      role="dialog"
      aria-modal="true"
      aria-label="进入 DeepDemos 档案终端"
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
