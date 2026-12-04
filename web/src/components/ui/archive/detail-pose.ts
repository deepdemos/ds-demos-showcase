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
  targetWidth: number,
  targetHeight: number,
  paperZ = 0,
): number {
  const verticalSlope = Math.tan((fovDegrees * Math.PI) / 360);
  if (
    !(distance > 0) ||
    !(verticalSlope > 0) ||
    !(aspect > 0) ||
    !(targetWidth > 0) ||
    !(targetHeight > 0) ||
    !Number.isFinite(paperZ)
  ) {
    return 1;
  }
  const horizontalSlope = verticalSlope * aspect;
  // 纸面位于卡片中心前方 paperZ 时，放大后的有效相机距离为 distance - scale * paperZ，
  // 闭式求解保证正面取景下纸面四角严格落在视口 DETAIL_VIEW_FILL 内且不越界。
  const heightDenom = targetHeight + 2 * paperZ * verticalSlope * DETAIL_VIEW_FILL;
  const widthDenom = targetWidth + 2 * paperZ * horizontalSlope * DETAIL_VIEW_FILL;
  if (!(heightDenom > 0) || !(widthDenom > 0)) return 1;
  const byHeight = (2 * distance * verticalSlope * DETAIL_VIEW_FILL) / heightDenom;
  const byWidth = (2 * distance * horizontalSlope * DETAIL_VIEW_FILL) / widthDenom;
  const maxSafeScale = paperZ > 0 ? (distance * 0.9) / paperZ : Number.POSITIVE_INFINITY;
  return Math.max(0.1, Math.min(byHeight, byWidth, maxSafeScale));
}

export interface DetailOffset {
  x: number;
  y: number;
}

/**
 * 详情取景时把偏心纸面中心平移回视口正中；进度为 0 时归零，不改变外部姿态。
 */
export function solveDetailOffset(
  paperX: number,
  paperY: number,
  scale: number,
  progress: number,
): DetailOffset {
  if (!Number.isFinite(paperX) || !Number.isFinite(paperY) || !Number.isFinite(scale)) {
    return { x: 0, y: 0 };
  }
  const amount = Math.max(0, Math.min(1, progress));
  return {
    x: -paperX * scale * amount || 0,
    y: -paperY * scale * amount || 0,
  };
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
