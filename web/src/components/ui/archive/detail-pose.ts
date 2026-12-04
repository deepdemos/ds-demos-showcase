/**
 * 详情镜头的取景只依赖当前相机与卡片尺寸：卡片保持正面朝向，按视口短边放大到接近满幅。
 * 关闭时回到调用方给定的旋转与缩放，因此详情状态不改变外部姿态。
 */
export const DETAIL_VIEW_FILL = 0.94;
export const DETAIL_EASE_TIME_CONSTANT_MS = 110;

export interface DetailPose {
  scale: number;
  rotation: number;
}

export function solveDetailScale(
  fovDegrees: number,
  aspect: number,
  distance: number,
  cardWidth: number,
  cardHeight: number,
): number {
  const visibleHalfHeight = distance * Math.tan((fovDegrees * Math.PI) / 360);
  if (!(visibleHalfHeight > 0) || !(aspect > 0) || !(cardWidth > 0) || !(cardHeight > 0)) {
    return 1;
  }
  const byHeight = (visibleHalfHeight * 2 * DETAIL_VIEW_FILL) / cardHeight;
  const byWidth = (visibleHalfHeight * 2 * aspect * DETAIL_VIEW_FILL) / cardWidth;
  return Math.max(0.1, Math.min(byHeight, byWidth));
}

/**
 * 指数逼近目标进度，帧间隔按 64ms 封顶，避免切回标签页时一步跳完。
 * 减弱动效时直接落到目标值。
 */
export function approachDetailProgress(
  current: number,
  target: number,
  elapsedMs: number,
  reducedMotion: boolean,
): number {
  if (reducedMotion) return target;
  const elapsed = Math.max(0, Math.min(elapsedMs, 64));
  const next =
    current + (target - current) * (1 - Math.exp(-elapsed / DETAIL_EASE_TIME_CONSTANT_MS));
  return Math.abs(target - next) <= 0.001 ? target : next;
}

export function mixDetailPose(
  baseScale: number,
  baseRotation: number,
  detailScale: number,
  progress: number,
): DetailPose {
  const amount = Math.max(0, Math.min(1, progress));
  return {
    scale: baseScale + (detailScale - baseScale) * amount,
    rotation: baseRotation * (1 - amount),
  };
}
