import type { ArchiveCardStats, ArchiveRecord } from './data';
import { resolveArchiveCardStats } from './data-stats';
import {
  COVER_CANVAS_H,
  COVER_CANVAS_W,
  COVER_DIE_CUT_INSET,
  COVER_INNER_RADIUS,
  COVER_OUTER_RADIUS,
  COVER_PAD,
  FACE_COVER_RECT,
  FACE_NOTE_RECT,
  drawDetailToggleTrigger,
  drawFaceHoverAccents,
  getPaperGrainCanvas,
  roundedRectPath,
  type DetailSurfaceState,
  type RectBox,
  type ShowcaseStatRects,
} from './detail-card-surface';
import { WARM } from './scene-fields';

/** Authored label layout; the canvas is this size multiplied by LABEL_SCALE. */
export const LABEL_WIDTH = 1024;
export const LABEL_HEIGHT = 440;
export const LABEL_SCALE = 2;

/** Full-face RGBA plate mapped to REF_Glass (x: -2.362..2.362, y: 0.139..3.565). */
export const OVERVIEW_BADGE_WIDTH = 2048;
export const OVERVIEW_BADGE_HEIGHT = 1485;
export const OVERVIEW_BADGE_SCALE = 1;
export const OVERVIEW_SETTLE_SCALE = 0.5;
export const OVERVIEW_HEADER_SCALE = 0.5;
export const OVERVIEW_HEADER_HEIGHT = 386;
export const OVERVIEW_HEADER_FRACTION = OVERVIEW_HEADER_HEIGHT / OVERVIEW_BADGE_HEIGHT;
export const MAX_OVERVIEW_HEADER_CACHE = 12;
export const MAX_OVERVIEW_FULL_CACHE = 12;
export const OVERVIEW_BADGE_SETTLE_SECONDS = 0.42;
export const HOVER_BADGE_HEIGHT = OVERVIEW_HEADER_HEIGHT;
export const HOVER_BADGE_SCALE = 0.5;
export const MAX_HOVER_BADGE_CACHE = 24;
export const ARCHIVAL_NOTE_GAP = 48;

/** Wrap a label string into at most two lines that fit the column. */
export function wrapLabelText(
  context: CanvasRenderingContext2D,
  value: string,
  maxWidth: number,
  maxLines = 2,
) {
  const text = value.trim().replace(/\s+/g, ' ');
  if (!text) return [] as string[];
  if (context.measureText(text).width <= maxWidth) return [text];
  const words = text.split(' ');
  const lines: string[] = [];
  let line = '';
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const candidate = line ? line + ' ' + word : word;
    if (context.measureText(candidate).width <= maxWidth) {
      line = candidate;
      continue;
    }
    if (line) {
      if (lines.length === maxLines - 1) {
        lines.push([line, ...words.slice(i)].join(' '));
        return lines;
      }
      lines.push(line);
    }
    line = word;
  }
  if (line && lines.length < maxLines) lines.push(line);
  return lines.slice(0, maxLines);
}

/** Fit one line to the column without leaving a clip state behind. */
export function fitOneLine(
  context: CanvasRenderingContext2D,
  value: string,
  maxWidth: number,
  minSize?: number,
) {
  const text = value.trim();
  if (!text || context.measureText(text).width <= maxWidth) return text;
  const size = parseFloat(context.font.match(/(\d+(?:\.\d+)?)px/)?.[1] ?? '0');
  if (size > 0) {
    const scaled = Math.max(
      minSize ?? size * 0.5,
      size * (maxWidth / context.measureText(text).width),
    );
    context.font = context.font.replace(/(\d+(?:\.\d+)?)px/, `${Math.floor(scaled)}px`);
    if (context.measureText(text).width <= maxWidth) return text;
  }
  let end = text.length;
  while (end > 1 && context.measureText(text.slice(0, end) + '…').width > maxWidth) end--;
  return end > 1 ? text.slice(0, end).trimEnd() + '…' : '…';
}

/** Draw wrapped lines with the last line anchored to the given baseline. */
export function fillLabelLines(
  context: CanvasRenderingContext2D,
  lines: string[],
  x: number,
  lastBaseline: number,
  lineHeight: number,
) {
  const firstBaseline = lastBaseline - (lines.length - 1) * lineHeight;
  lines.forEach((line, i) => context.fillText(line, x, firstBaseline + i * lineHeight));
}

export function paintCassetteLabel(
  canvas: HTMLCanvasElement,
  record: ArchiveRecord | undefined,
  index: number,
  labelMark: HTMLImageElement,
): boolean {
  const title = (record?.en || record?.title || '').trim();
  const fallback = String(Math.max(0, Math.floor(index)) + 1).padStart(3, '0');
  const code = (record?.id || 'X-' + fallback).replace(/^X-/, '').trim();
  const c = canvas.getContext('2d');
  if (!c) return false;
  c.save();
  c.setTransform(LABEL_SCALE, 0, 0, LABEL_SCALE, 0, 0);
  c.fillStyle = WARM.label;
  c.fillRect(0, 0, LABEL_WIDTH, LABEL_HEIGHT);
  c.fillStyle = WARM.ink;
  c.fillRect(12, 12, 1000, 6);
  c.fillRect(12, 419, 1000, 3);
  c.font = 'bold 81px MiSans';
  let titleLines = wrapLabelText(c, title, 700);
  if (titleLines.length > 1) {
    c.font = 'bold 68px MiSans';
    titleLines = wrapLabelText(c, title, 700);
  }
  fillLabelLines(
    c,
    titleLines,
    22,
    titleLines.length > 1 ? 146 : 116,
    titleLines.length > 1 ? 56 : 78,
  );
  c.font = '32px MiSans';
  c.fillStyle = WARM.mutedInk;
  c.fillText(
    fitOneLine(c, record?.department || record?.category || '', 700),
    25,
    titleLines.length > 1 ? 202 : 174,
  );
  c.fillStyle = WARM.ink;
  c.font = 'bold 130px MiSans';
  c.fillText(fitOneLine(c, 'NO.' + code, 700), 22, 360);
  c.fillRect(782, 32, 221, 39);
  c.fillStyle = WARM.label;
  c.font = '24px MiSans';
  c.fillText('R L / I S', 809, 61);
  c.fillStyle = WARM.ink;
  c.font = 'bold 64px MiSans';
  c.fillText('INFO', 830, 143);
  if (labelMark.complete && labelMark.naturalWidth > 0) c.drawImage(labelMark, 790, 242, 210, 98);
  c.restore();
  return true;
}

export function drawMetricIcon(
  c: CanvasRenderingContext2D,
  kind: 'download' | 'comment',
  cx: number,
  cy: number,
  size: number,
  outlined: boolean,
) {
  c.save();
  c.lineCap = 'round';
  c.lineJoin = 'round';
  const drawShape = () => {
    if (kind === 'download') {
      const top = cy - size * 0.42;
      const arrowTip = cy + size * 0.15;
      const trayY = cy + size * 0.4;
      c.beginPath();
      c.moveTo(cx, top);
      c.lineTo(cx, arrowTip);
      c.moveTo(cx - size * 0.27, arrowTip - size * 0.25);
      c.lineTo(cx, arrowTip);
      c.lineTo(cx + size * 0.27, arrowTip - size * 0.25);
      c.moveTo(cx - size * 0.36, trayY);
      c.lineTo(cx + size * 0.36, trayY);
      c.stroke();
    } else {
      const w = size * 0.86;
      const h = size * 0.62;
      const left = cx - w / 2;
      const top = cy - size * 0.38;
      const bottom = top + h;
      c.beginPath();
      c.moveTo(left, top);
      c.lineTo(left + w, top);
      c.lineTo(left + w, bottom);
      c.lineTo(left + w * 0.35, bottom);
      c.lineTo(left + w * 0.14, bottom + size * 0.22);
      c.lineTo(left + w * 0.14, bottom);
      c.lineTo(left, bottom);
      c.closePath();
      c.stroke();
    }
  };
  if (outlined) {
    c.strokeStyle = '#302720';
    c.lineWidth = Math.max(8, size * 0.28);
    drawShape();
  }
  c.strokeStyle = c.fillStyle;
  c.lineWidth = Math.max(4.5, size * 0.14);
  drawShape();
  c.restore();
}

export function paintShowcaseStats(
  c: CanvasRenderingContext2D,
  recordStats: ArchiveCardStats | undefined,
  overrideStats: ArchiveCardStats | undefined,
  left: number,
  right: number,
  sampleY: number,
  metricsY: number,
  hasPhoto: boolean,
): ShowcaseStatRects {
  const stats = resolveArchiveCardStats({
    ...recordStats,
    ...overrideStats,
  });
  const iconSize = 40;
  const iconGap = 14;
  const metricGap = 36;
  const metrics = [
    ['download', stats.downloads],
    ['comment', stats.comments],
  ] as const;
  const iconWidth = iconSize + iconGap;
  const gaps = metricGap * (metrics.length - 1);
  const maxMetricText = ((right - left) * 0.62 - gaps) / metrics.length - iconWidth;
  const labels = metrics.map(([kind, count]) => {
    c.font = '600 46px MiSans, sans-serif';
    const text = fitOneLine(c, String(count), maxMetricText);
    return {
      kind,
      text,
      font: c.font,
      width: iconWidth + c.measureText(text).width,
    };
  });
  let x = right - gaps - labels.reduce((sum, label) => sum + label.width, 0);

  c.textAlign = 'left';
  c.textBaseline = 'middle';
  c.fillStyle = hasPhoto ? '#fff8ee' : WARM.ink;
  c.strokeStyle = '#302720';
  c.lineWidth = 5;
  c.lineJoin = 'round';
  if (hasPhoto) {
    c.shadowColor = 'rgba(23, 16, 10, 0.9)';
    c.shadowBlur = 7;
    c.shadowOffsetY = 1;
  }
  c.font = '500 44px MiSans, sans-serif';
  const sample = fitOneLine(c, stats.sample, (right - left) * 0.54);
  const sampleWidth = c.measureText(sample).width;
  if (hasPhoto) c.strokeText(sample, left, sampleY);
  c.fillText(sample, left, sampleY);
  const statRects: ShowcaseStatRects = {
    rating: { x: left, y: sampleY - 26, w: sampleWidth, h: 52 },
  };
  for (const label of labels) {
    drawMetricIcon(c, label.kind, x + iconSize / 2, metricsY, iconSize, hasPhoto);
    c.font = label.font;
    const textX = x + iconWidth;
    if (hasPhoto) c.strokeText(label.text, textX, metricsY);
    c.fillText(label.text, textX, metricsY);
    const box: RectBox = {
      x,
      y: metricsY - 26,
      w: label.width,
      h: 52,
    };
    if (label.kind === 'download') statRects.downloads = box;
    else statRects.comments = box;
    x += label.width + metricGap;
  }
  return statRects;
}

export function paintOverviewHeading(
  c: CanvasRenderingContext2D,
  record: ArchiveRecord | undefined,
  showModel: boolean,
  getProviderLogo: (model: string) => HTMLImageElement | undefined,
) {
  const title = record?.title?.trim() || '未命名作品';
  c.textAlign = 'left';
  c.textBaseline = 'alphabetic';

  const textX = 139;
  const textWidth = FACE_NOTE_RECT.x - ARCHIVAL_NOTE_GAP - textX;
  const titleTop = 44;
  c.fillStyle = WARM.ink;
  c.font = 'bold 92px MiSans, sans-serif';
  const fittedTitle = fitOneLine(c, title, textWidth, 58);
  const titleMetrics = c.measureText(fittedTitle);
  const titleBaseline = titleTop + titleMetrics.actualBoundingBoxAscent;
  c.fillText(fittedTitle, textX, titleBaseline);
  const titleBottom = titleBaseline + titleMetrics.actualBoundingBoxDescent;
  if (!showModel) return titleBottom;

  c.font = '500 44px MiSans, sans-serif';
  const modelName = record?.en?.trim() || '未标注模型';
  const model = fitOneLine(c, modelName, textWidth);
  const modelMetrics = c.measureText(model);
  const modelTop = titleBottom + 28;
  const modelBaseline = modelTop + modelMetrics.actualBoundingBoxAscent;
  c.fillText(model, textX, modelBaseline);
  const modelBottom = modelBaseline + modelMetrics.actualBoundingBoxDescent;

  let headingBottom = modelBottom;
  const logo = getProviderLogo(modelName);
  if (logo) {
    const logoTop = modelBottom + 24;
    const scale = Math.min(248 / logo.naturalWidth, 120 / logo.naturalHeight);
    const logoHeight = logo.naturalHeight * scale;
    c.drawImage(logo, textX, logoTop, logo.naturalWidth * scale, logoHeight);
    headingBottom = logoTop + logoHeight;
  }
  return headingBottom;
}

/**
 * Renders the top-left cassette heading onto the frosted glass badge plate.
 * The lower showcase artwork is rendered on its own physical 3D die-cut paper
 * print (`paintCoverStickerCanvas` + `DetailCoverSticker`).
 */
export function paintFullBadgeCanvas(params: {
  canvas: HTMLCanvasElement;
  record: ArchiveRecord | undefined;
  scale: number;
  surfaceState: DetailSurfaceState;
  getProviderLogo: (model: string) => HTMLImageElement | undefined;
}): { headingEdgeNormalized: number } | null {
  const { canvas, record, scale, surfaceState, getProviderLogo } = params;
  const c = canvas.getContext('2d', { willReadFrequently: true });
  if (!c) return null;
  c.save();
  c.setTransform(scale, 0, 0, scale, 0, 0);
  c.clearRect(0, 0, OVERVIEW_BADGE_WIDTH, OVERVIEW_BADGE_HEIGHT);
  const headingBottom = paintOverviewHeading(c, record, true, getProviderLogo);
  const noteBottom = drawDetailToggleTrigger(c, surfaceState);
  c.restore();

  const headingEdge = Math.min(
    FACE_COVER_RECT.y - 2,
    Math.max(headingBottom + 20, noteBottom + 16),
  );
  const headingEdgeNormalized = 1 - headingEdge / OVERVIEW_BADGE_HEIGHT;
  return { headingEdgeNormalized };
}

/**
 * Renders the flat 3D die-cut archival photo print (Plan A: warm ivory
 * die-cut paper border, subtle bevel catchlight, matte paper-tooth grain,
 * crisp showcase photo or architectural grid fallback, in-frame stats, and
 * borderless detail hover hints).
 */
export function paintCoverStickerCanvas(params: {
  canvas: HTMLCanvasElement;
  record: ArchiveRecord | undefined;
  scale: number;
  photo: HTMLImageElement | null | undefined;
  overrideStats: ArchiveCardStats | undefined;
  surfaceState: DetailSurfaceState;
}): { statRects: ShowcaseStatRects } | null {
  const { canvas, record, scale, photo, overrideStats, surfaceState } = params;
  const c = canvas.getContext('2d', { willReadFrequently: true });
  if (!c) return null;

  const w = COVER_CANVAS_W;
  const h = COVER_CANVAS_H;
  const pad = COVER_PAD;
  const innerX = pad;
  const innerY = pad;
  const innerW = w - pad * 2;
  const innerH = h - pad * 2;
  const innerRect: RectBox = { x: innerX, y: innerY, w: innerW, h: innerH };
  const hasPhoto = Boolean(photo?.naturalWidth && photo.naturalHeight);
  const grain = getPaperGrainCanvas();
  const grainPattern = grain ? c.createPattern(grain, 'repeat') : null;

  c.save();
  c.setTransform(scale, 0, 0, scale, 0, 0);

  // Pre-fill entire canvas with warm ivory paper stock before masking so
  // anti-aliased edges keep bright paper RGB with zero dark bilinear fringe.
  c.fillStyle = '#fcfaf5';
  c.fillRect(0, 0, w, h);

  // Subtle paper tooth across the warm white die-cut border
  if (grainPattern) {
    c.save();
    c.globalAlpha = 0.72;
    c.fillStyle = grainPattern;
    c.fillRect(0, 0, w, h);
    c.restore();
  }

  // Die-cut outer hairline & inner bevel catchlight aligned to the sticker mask
  const edge = COVER_DIE_CUT_INSET + 1;
  roundedRectPath(c, edge, edge, w - edge * 2, h - edge * 2, COVER_OUTER_RADIUS - 1);
  c.strokeStyle = 'rgba(88, 76, 62, 0.28)';
  c.lineWidth = 1.6;
  c.stroke();

  roundedRectPath(
    c,
    edge + 1.5,
    edge + 1.5,
    w - (edge + 1.5) * 2,
    h - (edge + 1.5) * 2,
    COVER_OUTER_RADIUS - 2.5,
  );
  c.strokeStyle = 'rgba(255, 255, 255, 0.90)';
  c.lineWidth = 1.25;
  c.stroke();

  // Inner printed photo well clipped to rounded corners
  c.save();
  roundedRectPath(c, innerX, innerY, innerW, innerH, COVER_INNER_RADIUS);
  c.clip();
  if (photo && hasPhoto) {
    const fitScale = Math.max(innerW / photo.naturalWidth, innerH / photo.naturalHeight);
    const dw = photo.naturalWidth * fitScale;
    const dh = photo.naturalHeight * fitScale;
    c.imageSmoothingEnabled = true;
    c.imageSmoothingQuality = 'high';
    c.drawImage(photo, innerX + (innerW - dw) / 2, innerY + (innerH - dh) / 2, dw, dh);
    // Warm matte photo-paper ink absorption wash (very subtle, keeps crisp color)
    c.fillStyle = 'rgba(244, 236, 222, 0.045)';
    c.fillRect(innerX, innerY, innerW, innerH);
  } else {
    const grad = c.createLinearGradient(innerX, innerY, innerX, innerY + innerH);
    grad.addColorStop(0, '#f4efe5');
    grad.addColorStop(1, '#eae2d5');
    c.fillStyle = grad;
    c.fillRect(innerX, innerY, innerW, innerH);

    c.strokeStyle = 'rgba(43, 40, 35, 0.055)';
    c.lineWidth = 2;
    for (let gx = innerX + 115; gx < innerX + innerW; gx += 115) {
      c.beginPath();
      c.moveTo(gx, innerY);
      c.lineTo(gx, innerY + innerH);
      c.stroke();
    }
    for (let gy = innerY + 111; gy < innerY + innerH; gy += 111) {
      c.beginPath();
      c.moveTo(innerX, gy);
      c.lineTo(innerX + innerW, gy);
      c.stroke();
    }

    const cm = 36;
    const cl = 38;
    c.strokeStyle = 'rgba(104, 92, 78, 0.45)';
    c.lineWidth = 3;
    const corners: [number, number, number, number][] = [
      [innerX + cm, innerY + cm, 1, 1],
      [innerX + innerW - cm, innerY + cm, -1, 1],
      [innerX + cm, innerY + innerH - cm, 1, -1],
      [innerX + innerW - cm, innerY + innerH - cm, -1, -1],
    ];
    for (const [cx0, cy0, sx, sy] of corners) {
      c.beginPath();
      c.moveTo(cx0, cy0 + sy * cl);
      c.lineTo(cx0, cy0);
      c.lineTo(cx0 + sx * cl, cy0);
      c.stroke();
    }

    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillStyle = '#7a6f62';
    c.font = '500 28px MiSans, sans-serif';
    c.fillText('SHOWCASE PHOTO  ·  可替换展示照片', innerX + innerW / 2, innerY + innerH * 0.46);
  }

  // Fine matte archival paper tooth over the printed surface
  if (grainPattern) {
    c.save();
    c.globalAlpha = hasPhoto ? 0.62 : 0.9;
    c.fillStyle = grainPattern;
    c.fillRect(innerX, innerY, innerW, innerH);
    c.restore();
  }

  const statInset = 52;
  const statRects = paintShowcaseStats(
    c,
    record?.stats,
    overrideStats,
    innerX + statInset,
    innerX + innerW - statInset,
    innerY + innerH - statInset,
    innerY + statInset,
    hasPhoto,
  );
  c.restore();

  // Hairline ink-well border separating the printed image from the white rim
  roundedRectPath(c, innerX, innerY, innerW, innerH, COVER_INNER_RADIUS);
  c.strokeStyle = 'rgba(82, 68, 52, 0.22)';
  c.lineWidth = 1.5;
  c.stroke();

  drawFaceHoverAccents(c, surfaceState, innerRect, statRects, hasPhoto);

  // Smooth anti-aliased rounded die-cut silhouette mask
  c.save();
  c.globalCompositeOperation = 'destination-in';
  roundedRectPath(
    c,
    COVER_DIE_CUT_INSET,
    COVER_DIE_CUT_INSET,
    w - COVER_DIE_CUT_INSET * 2,
    h - COVER_DIE_CUT_INSET * 2,
    COVER_OUTER_RADIUS,
  );
  c.fillStyle = '#000000';
  c.fill();
  c.restore();

  c.restore();
  return { statRects };
}
