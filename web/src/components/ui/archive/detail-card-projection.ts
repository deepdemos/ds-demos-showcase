export const DETAIL_DOM_WIDTH = 560;
export const DETAIL_DOM_HEIGHT = 291;

/**
 * 阅读层按 2 倍尺寸求解投影、再用 CSS 缩回卡片尺寸：矩阵在小数像素上仍有足够精度，
 * 放大的正文不会因为矩阵量化而抖动。
 */
export const DETAIL_OVERLAY_SUPERSAMPLE = 2;

export interface ProjectedCorner2D {
  x: number;
  y: number;
}

export interface DetailCardProjectionState {
  visible: boolean;
  matrix3d: string;
  opacity: number;
  interactive: boolean;
}

/** 投影层每帧向下游发布的载荷。 */
export interface ArchiveProjectionFrame {
  /** 卡片纸面在屏幕上的单应矩阵（输入坐标已按 renderScale 放大）。 */
  matrix3d: string;
  /** 阅读层矩阵使用的超采样倍数，DOM 尺寸为 DETAIL_DOM_* × renderScale。 */
  renderScale: number;
  /** 详情镜头进度：0 为外部姿态，1 为详情取景。 */
  detailProgress: number;
}

/**
 * 求解从矩形 `[0..width, 0..height]` 到屏幕四边形 `[tl, tr, bl, br]` 的 2D 透视单应矩阵，
 * 返回精确贴合的 CSS `matrix3d(...)` 字符串；若背面朝向、退化或分母过零则返回 `null`。
 * 公开源码基线为 deepdemos/ds-demos-showcase@e17a0e32cd52329f8a35162aa3b7abe09de60d80，
 * 文件路径为 web/src/components/ui/archive/detail-card-projection.ts（#635 初版）。
 * 主站合入版本 858503d5 复制了该版本的单应矩阵求解，补充有限值校验，
 * 并将系数格式化改为直接序列化，以保留极端尺寸下的指数精度。
 */
export function computeQuadHomographyMatrix3d(
  width: number,
  height: number,
  tl: ProjectedCorner2D,
  tr: ProjectedCorner2D,
  bl: ProjectedCorner2D,
  br: ProjectedCorner2D,
): string | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return null;
  }
  // 屏幕坐标 Y 向下。两倍有向面积低于 1 CSS 像素平方时，拒绝背面或接近塌缩的投影。
  const area2 = (tr.x - tl.x) * (bl.y - tl.y) - (tr.y - tl.y) * (bl.x - tl.x);
  if (!Number.isFinite(area2) || area2 <= 1) return null;

  const dx1 = tr.x - br.x;
  const dy1 = tr.y - br.y;
  const dx2 = bl.x - br.x;
  const dy2 = bl.y - br.y;
  const dx3 = tl.x - tr.x + br.x - bl.x;
  const dy3 = tl.y - tr.y + br.y - bl.y;
  const det = dx1 * dy2 - dx2 * dy1;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-6) return null;

  const g = (dx3 * dy2 - dx2 * dy3) / det;
  const h = (dx1 * dy3 - dx3 * dy1) / det;
  // 0.05 给齐次分母留出余量，避免极斜视角下除数趋近零。该值未经实景校准。
  if (
    !Number.isFinite(g) ||
    !Number.isFinite(h) ||
    g + 1 <= 0.05 ||
    h + 1 <= 0.05 ||
    g + h + 1 <= 0.05
  ) {
    return null;
  }

  const a = (tr.x - tl.x + g * tr.x) / width;
  const d = (tr.y - tl.y + g * tr.y) / width;
  const gw = g / width;

  const b = (bl.x - tl.x + h * bl.x) / height;
  const e = (bl.y - tl.y + h * bl.y) / height;
  const hw = h / height;

  const c = tl.x;
  const f = tl.y;
  if (![a, d, gw, b, e, hw, c, f].every(Number.isFinite)) return null;

  return `matrix3d(${a}, ${d}, 0, ${gw}, ${b}, ${e}, 0, ${hw}, 0, 0, 1, 0, ${c}, ${f}, 0, 1)`;
}
