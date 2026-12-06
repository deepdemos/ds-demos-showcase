import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import {
  MIST_HIDE_DURATION_MS,
  MIST_RETURN_DURATION_MS,
  applyMistEtchDissolve,
  bindEtchMask,
  clamp01,
  clearMistEtchStyles,
  easeMistReveal,
  easeOutQuad,
} from '../../mist-etch-dissolve';
import { EtchMaskDefs } from './EtchMaskDefs';
import { useEtchMaskHandle } from './shared';

export interface ArchiveToastHandle {
  show: (message: string, animated?: boolean) => void;
  hide: (animated?: boolean) => void;
}

export interface ArchiveToastProps {
  shouldAnimate: () => boolean;
  holdMs?: number;
}

type ToastMode = 'hidden' | 'revealing' | 'visible' | 'hiding';

export const ArchiveToast = forwardRef<ArchiveToastHandle, ArchiveToastProps>(function ArchiveToast(
  { shouldAnimate, holdMs = 2400 },
  ref,
) {
  const uid = useId().replace(/:/g, '');
  const rootRef = useRef<HTMLDivElement | null>(null);
  const textRef = useRef<HTMLSpanElement | null>(null);
  const mask = useEtchMaskHandle(`toast-mist-${uid}`, 10, 4, 389);

  const [message, setMessage] = useState('');
  const [visibleClass, setVisibleClass] = useState(false);
  const [visibilityAttr, setVisibilityAttr] = useState<'hidden' | 'visible' | 'hiding'>('hidden');
  const [dissolving, setDissolving] = useState(false);

  const modeRef = useRef<ToastMode>('hidden');
  const rafRef = useRef(0);
  const animStartRef = useRef(0);
  const animDurationRef = useRef(MIST_RETURN_DURATION_MS);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const shouldAnimateRef = useRef(shouldAnimate);
  shouldAnimateRef.current = shouldAnimate;

  const stopRaf = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
  }, []);

  const clearTimer = useCallback(() => {
    if (hideTimerRef.current !== undefined) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = undefined;
    }
  }, []);

  const finishHidden = useCallback(() => {
    stopRaf();
    clearMistEtchStyles(textRef.current ?? undefined);
    modeRef.current = 'hidden';
    setMessage('');
    setVisibleClass(false);
    setVisibilityAttr('hidden');
    setDissolving(false);
  }, [stopRaf]);

  const hideImplRef = useRef<(animated?: boolean) => void>(() => {});

  const scheduleHide = useCallback(
    (useDynamicMotion: boolean) => {
      clearTimer();
      hideTimerRef.current = setTimeout(() => {
        hideTimerRef.current = undefined;
        hideImplRef.current(useDynamicMotion ? shouldAnimateRef.current() : false);
      }, holdMs);
    },
    [clearTimer, holdMs],
  );

  const step = useCallback(
    (now: number) => {
      rafRef.current = 0;
      const textEl = textRef.current ?? undefined;
      const handle = mask.getHandle();
      const raw = clamp01((now - animStartRef.current) / animDurationRef.current);

      if (modeRef.current === 'revealing') {
        applyMistEtchDissolve(textEl, handle, easeMistReveal(raw), false, 'text');
        if (raw >= 1) {
          clearMistEtchStyles(textEl);
          modeRef.current = 'visible';
          setDissolving(false);
          scheduleHide(true);
          return;
        }
        rafRef.current = requestAnimationFrame(step);
        return;
      }

      if (modeRef.current === 'hiding') {
        applyMistEtchDissolve(textEl, handle, easeOutQuad(raw), true, 'text');
        if (raw >= 1) {
          finishHidden();
          return;
        }
        rafRef.current = requestAnimationFrame(step);
      }
    },
    [finishHidden, mask, scheduleHide],
  );

  const hide = useCallback(
    (animated = shouldAnimateRef.current()) => {
      clearTimer();
      if (modeRef.current === 'hidden') return;

      if (!animated || document.hidden) {
        finishHidden();
        return;
      }
      if (modeRef.current === 'hiding') return;

      stopRaf();
      modeRef.current = 'hiding';
      animDurationRef.current = MIST_HIDE_DURATION_MS;
      animStartRef.current = performance.now();
      setVisibilityAttr('hiding');
      setDissolving(true);
      const textEl = textRef.current ?? undefined;
      const handle = mask.getHandle();
      bindEtchMask(textEl, handle);
      applyMistEtchDissolve(textEl, handle, 0, true, 'text');
      rafRef.current = requestAnimationFrame(step);
    },
    [clearTimer, finishHidden, mask, step, stopRaf],
  );

  hideImplRef.current = hide;

  const show = useCallback(
    (nextMessage: string, animated = shouldAnimateRef.current()) => {
      clearTimer();
      stopRaf();
      const textEl = textRef.current ?? undefined;
      clearMistEtchStyles(textEl);

      setMessage(nextMessage);
      setVisibleClass(true);
      setVisibilityAttr('visible');

      if (!animated || document.hidden) {
        modeRef.current = 'visible';
        setDissolving(false);
        scheduleHide(false);
        return;
      }

      modeRef.current = 'revealing';
      animDurationRef.current = MIST_RETURN_DURATION_MS;
      animStartRef.current = performance.now();
      setDissolving(true);
      const handle = mask.getHandle();
      bindEtchMask(textEl, handle);
      applyMistEtchDissolve(textEl, handle, 0, false, 'text');
      rafRef.current = requestAnimationFrame(step);
    },
    [clearTimer, mask, scheduleHide, step, stopRaf],
  );

  useImperativeHandle(ref, () => ({ show, hide }), [show, hide]);

  useEffect(() => {
    const textEl = textRef.current ?? undefined;
    return () => {
      clearTimer();
      stopRaf();
      clearMistEtchStyles(textEl);
    };
  }, [clearTimer, stopRaf]);

  return (
    <div
      id="toast"
      ref={rootRef}
      className={visibleClass ? 'toast visible' : 'toast'}
      role="status"
      data-visibility={visibilityAttr}
      data-dissolving={String(dissolving)}
    >
      <EtchMaskDefs masks={[mask]} />
      <span ref={textRef} className="toast-text">
        {message}
      </span>
    </div>
  );
});
