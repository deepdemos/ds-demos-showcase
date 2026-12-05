/**
 * JS 侧的动效工具。CSS 动画与过渡的降级由 base.css 的全局 prefers-reduced-motion 规则兜底，
 * 这里只给 JS 驱动的动效（定时器编排、离场覆盖层）用——动效词典 D.0「只用令牌、必须有降级」。
 */

/** 用户是否要求减少动态效果：JS 驱动的位移与循环在这时一律不做。 */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * 从令牌读一个时长（ms）：JS 的节奏要跟 CSS 里的过渡时长对得上时，两处只留一份事实源。
 * 测试环境没有样式表，读到空串就用兜底值。
 */
export function motionMs(token: string, fallback: number): number {
  if (typeof window === 'undefined' || typeof document === 'undefined') return fallback;
  const raw = window.getComputedStyle(document.documentElement).getPropertyValue(token).trim();
  const value = raw.endsWith('ms')
    ? Number.parseFloat(raw)
    : raw.endsWith('s')
      ? Number.parseFloat(raw) * 1000
      : Number.NaN;
  return Number.isFinite(value) && value > 0 ? value : fallback;
}
