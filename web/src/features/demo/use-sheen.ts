import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';

/** 折射层最多偏转的角度：指针从卡的一端走到另一端。再大虹彩会明显「转过去」，不像折射像反光板。 */
const MAX_DEG = 24;

type Host = HTMLElement;
type HostPointerEvent = ReactPointerEvent<Host>;

/** 悬停可用且没要求减少动态效果时才跟指针；触屏与 reduce 下一律不动。 */
function sheenEnabled(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(hover: hover) and (prefers-reduced-motion: no-preference)').matches;
}

/**
 * PP 彩虹折射的角度跟着指针慢慢偏——真 PP 袋转动时虹彩会走。
 * 纯装饰，全站只此一处跟指针的动效（动效词典 D.0：纯装饰不超过两处）。
 *
 * - 卡的位置只在指针进入时量一次并缓存，pointermove 里不量（D.5 红线）
 * - 写样式统一走 requestAnimationFrame，一帧最多写一次
 * - 只写一个 `--irid` 自定义属性，折射层自己用 transform 转（不重绘渐变）
 */
export function useSheen() {
  const rectRef = useRef<DOMRect | null>(null);
  const frameRef = useRef<number | null>(null);
  const ratioRef = useRef(0.5);

  useEffect(
    () => () => {
      if (frameRef.current !== null) window.cancelAnimationFrame(frameRef.current);
    },
    [],
  );

  const onPointerEnter = useCallback((event: HostPointerEvent) => {
    if (!sheenEnabled()) return;
    rectRef.current = event.currentTarget.getBoundingClientRect();
  }, []);

  const onPointerMove = useCallback((event: HostPointerEvent) => {
    const rect = rectRef.current;
    if (!rect || rect.width <= 0) return;
    ratioRef.current = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    if (frameRef.current !== null) return;
    const host = event.currentTarget;
    frameRef.current = window.requestAnimationFrame(() => {
      frameRef.current = null;
      const deg = (ratioRef.current - 0.5) * 2 * MAX_DEG;
      host.style.setProperty('--irid', `${deg.toFixed(1)}deg`);
    });
  }, []);

  const onPointerLeave = useCallback((event: HostPointerEvent) => {
    if (frameRef.current !== null) {
      window.cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
    rectRef.current = null;
    event.currentTarget.style.removeProperty('--irid');
  }, []);

  return { onPointerEnter, onPointerMove, onPointerLeave };
}
