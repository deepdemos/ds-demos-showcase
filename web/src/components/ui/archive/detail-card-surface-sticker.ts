import { resolveRecordPrompt } from './data-store';
import type { ArchiveRecord } from './data-types';
import {
  COVER_CANVAS_H,
  COVER_CANVAS_W,
  COVER_DIE_CUT_INSET,
  COVER_H,
  COVER_OUTER_RADIUS,
  COVER_SHADOW_H,
  COVER_SHADOW_PAD,
  COVER_SHADOW_W,
  COVER_W,
  FACE_TOGGLE_BTN_RECT,
  STICKER_BODY_LINE_H,
  STICKER_CANVAS_H,
  STICKER_CANVAS_W,
  STICKER_COPY_BTN_RECT,
  STICKER_COPY_UNDERLINE_H,
  STICKER_COPY_UNDERLINE_Y,
  STICKER_DESC_BODY_Y,
  STICKER_DESC_TITLE_Y,
  STICKER_DIVIDER_Y,
  STICKER_FOOTER_Y,
  STICKER_H,
  STICKER_HEADER_H,
  STICKER_PAD,
  STICKER_SHADOW_H,
  STICKER_SHADOW_PAD,
  STICKER_SHADOW_W,
  STICKER_TEXT_RIGHT,
  STICKER_TEXT_W,
  STICKER_TEXT_X,
  STICKER_W,
  inRect,
  type DetailFaceHotspot,
  type DetailSurfaceState,
  type ShowcaseStatRects,
  type RectBox,
} from './detail-card-surface-model';
import { getPaperGrainCanvas, roundedRectPath } from './detail-card-surface-primitives';
import {
  drawStickerCategoryStamp,
  measureStickerCategoryStamp,
  resolveStickerCategory,
  wrapStickerTextLines,
} from './detail-card-surface-text';

/**
 * Draws the Plan B 3D industrial die-cut archive sticker (white die-cut rim,
 * rounded corners, subtle matte alabaster paper grain, industrial index strip,
 * Abstract + First-Turn Prompt with borderless Copy trigger).
 */
export function drawIndustrialDieCutSticker(
  canvas: HTMLCanvasElement,
  record: ArchiveRecord | undefined,
  state: DetailSurfaceState,
  scale = 1,
) {
  const c = canvas.getContext('2d', { willReadFrequently: true });
  if (!c) return;

  const w = STICKER_CANVAS_W;
  const h = STICKER_CANVAS_H;
  const hoveredNote = state.interactive && state.hovered === 'note';
  const hoveredCopy = state.interactive && state.hovered === 'copy-prompt';
  const lifted = hoveredNote || hoveredCopy;

  c.save();
  c.setTransform(scale, 0, 0, scale, 0, 0);
  // Pre-fill entire canvas with bright die-cut base color before applying
  // destination-in mask so anti-aliased transparent edge pixels carry ivory
  // RGB rather than transparent black (eliminates dark bilinear edge fringes).
  c.fillStyle = lifted ? '#ffffff' : '#fcfaf5';
  c.fillRect(0, 0, w, h);

  // Subtle die-cut edge hairline & inner bevel catchlight aligned to mask
  roundedRectPath(c, 5, 5, w - 10, h - 10, 21);
  c.strokeStyle = lifted ? 'rgba(43, 40, 35, 0.36)' : 'rgba(88, 76, 62, 0.28)';
  c.lineWidth = 2;
  c.stroke();

  roundedRectPath(c, 7, 7, w - 14, h - 14, 19);
  c.strokeStyle = 'rgba(255, 255, 255, 0.92)';
  c.lineWidth = 1.5;
  c.stroke();

  // Inner printed label plate (16px white die-cut margin for clear vinyl framing)
  const pad = STICKER_PAD;
  const innerW = w - pad * 2;
  const innerH = h - pad * 2;
  roundedRectPath(c, pad, pad, innerW, innerH, 10);
  c.fillStyle = lifted ? '#f4efe5' : '#efe9dd';
  c.fill();

  // Subtle paper-tooth texture clipped inside the inner plate
  const grain = getPaperGrainCanvas();
  if (grain) {
    const pattern = c.createPattern(grain, 'repeat');
    if (pattern) {
      c.save();
      roundedRectPath(c, pad, pad, innerW, innerH, 10);
      c.clip();
      c.fillStyle = pattern;
      c.fillRect(pad, pad, innerW, innerH);
      c.restore();
    }
  }

  c.strokeStyle = 'rgba(82, 68, 52, 0.22)';
  c.lineWidth = 1.5;
  roundedRectPath(c, pad, pad, innerW, innerH, 10);
  c.stroke();

  // Industrial archival header strip (clipped to top corners of inner plate)
  c.save();
  roundedRectPath(c, pad, pad, innerW, innerH, 10);
  c.clip();
  const stripH = STICKER_HEADER_H;
  c.fillStyle = '#e4dccd';
  c.fillRect(pad, pad, innerW, stripH);

  // Short charcoal-amber index bar at far left
  c.fillStyle = '#8c6d46';
  c.fillRect(pad, pad, 8, stripH);

  // Micro monospace label tag
  c.textAlign = 'left';
  c.textBaseline = 'middle';
  c.fillStyle = '#5a4e41';
  c.font = '600 26px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  c.fillText(`ARCHIVE LABEL  ·  ${record?.id || 'X-000'}`, STICKER_TEXT_X, pad + stripH / 2 + 1);

  // Fine technical registration cross on right of strip
  const rx = STICKER_TEXT_RIGHT;
  const ry = pad + stripH / 2;
  c.strokeStyle = 'rgba(90, 78, 65, 0.52)';
  c.lineWidth = 1.5;
  c.beginPath();
  c.moveTo(rx - 6, ry);
  c.lineTo(rx + 6, ry);
  c.moveTo(rx, ry - 6);
  c.lineTo(rx, ry + 6);
  c.stroke();

  // Bottom border of header strip
  c.strokeStyle = 'rgba(82, 68, 52, 0.18)';
  c.lineWidth = 1.5;
  c.beginPath();
  c.moveTo(pad, pad + stripH);
  c.lineTo(w - pad, pad + stripH);
  c.stroke();
  c.restore();

  const textX = STICKER_TEXT_X;
  const textW = STICKER_TEXT_W;

  // Section 1: description preview
  c.textAlign = 'left';
  c.textBaseline = 'alphabetic';
  c.fillStyle = '#4a4038';
  c.font = '600 36px MiSans, sans-serif';
  c.fillText('描述', textX, STICKER_DESC_TITLE_Y);

  c.fillStyle = '#171410';
  c.font = '600 58px MiSans, sans-serif';
  const abstractText = record?.abstract?.trim() || '暂无作品简介。';
  const abstractLines = wrapStickerTextLines(c, abstractText, textW, 2);
  abstractLines.forEach((line, idx) => {
    c.fillText(line, textX, STICKER_DESC_BODY_Y + idx * STICKER_BODY_LINE_H);
  });

  // Fine dashed industrial divider
  c.save();
  c.setLineDash([6, 4]);
  c.strokeStyle = 'rgba(82, 68, 52, 0.24)';
  c.lineWidth = 1.5;
  c.beginPath();
  c.moveTo(textX, STICKER_DIVIDER_Y);
  c.lineTo(STICKER_TEXT_RIGHT, STICKER_DIVIDER_Y);
  c.stroke();
  c.restore();

  // Footer row: classification stamp on the left, copy trigger on the right.
  c.textAlign = 'left';
  c.textBaseline = 'alphabetic';
  const stamp = measureStickerCategoryStamp(c, resolveStickerCategory(record));
  if (stamp) {
    drawStickerCategoryStamp(c, stamp, textX, STICKER_FOOTER_Y);
  }

  if (state.interactive && resolveRecordPrompt(record)) {
    const copyLabel = state.copied ? '已复制 ✓' : '复制提示词';
    c.textAlign = 'right';
    c.fillStyle = state.copied ? '#2f523c' : hoveredCopy ? '#171410' : '#3d352c';
    c.font =
      hoveredCopy || state.copied ? '700 43px MiSans, sans-serif' : '600 42px MiSans, sans-serif';
    const copyRight = STICKER_TEXT_RIGHT;
    c.fillText(copyLabel, copyRight, STICKER_FOOTER_Y);
    if (hoveredCopy && !state.copied) {
      const cw = c.measureText(copyLabel).width;
      c.fillRect(copyRight - cw, STICKER_COPY_UNDERLINE_Y, cw, STICKER_COPY_UNDERLINE_H);
    }
  }

  // Smooth anti-aliased rounded die-cut silhouette mask (preserves warm ivory RGB)
  c.save();
  c.globalCompositeOperation = 'destination-in';
  roundedRectPath(c, 4, 4, w - 8, h - 8, 22);
  c.fillStyle = '#000000';
  c.fill();
  c.restore();

  c.restore();
}

/**
 * Renders the solid matte off-white adhesive paper backing matching the exact
 * die-cut rounded silhouette (prevents mirrored text bleeding on BackSide).
 */
export function drawStickerBackMask(canvas: HTMLCanvasElement) {
  canvas.width = 560;
  canvas.height = 182;
  const c = canvas.getContext('2d');
  if (!c) return;
  const w = canvas.width;
  const h = canvas.height;
  c.fillStyle = '#ece7dc';
  c.fillRect(0, 0, w, h);
  c.save();
  c.globalCompositeOperation = 'destination-in';
  roundedRectPath(c, 2, 2, w - 4, h - 4, 11);
  c.fillStyle = '#000000';
  c.fill();
  c.restore();
}

/**
 * Renders the independent soft perimeter contact shadow beneath the 3D sticker
 * plane on an isotropic 1:1 world-pixel canvas, using pure off-canvas Gaussian
 * shadow casting so zero hard edges or aspect-ratio seams appear around any
 * corner. The dynamic peeling-corner shadow wedge is composited analytically
 * in the sticker shadow shader driven by live peel deformation.
 */
export function drawStickerContactShadow(canvas: HTMLCanvasElement) {
  const pxPerUnit = 320;
  const w = Math.round(STICKER_SHADOW_W * pxPerUnit);
  const h = Math.round(STICKER_SHADOW_H * pxPerUnit);
  canvas.width = w;
  canvas.height = h;
  const c = canvas.getContext('2d');
  if (!c) return;
  c.clearRect(0, 0, w, h);

  const insetX = (4 / STICKER_CANVAS_W) * STICKER_W;
  const insetY = (4 / STICKER_CANVAS_H) * STICKER_H;
  const sx = (STICKER_SHADOW_PAD + insetX) * pxPerUnit;
  const sy = (STICKER_SHADOW_PAD + insetY) * pxPerUnit;
  const sw = (STICKER_W - insetX * 2) * pxPerUnit;
  const sh = (STICKER_H - insetY * 2) * pxPerUnit;
  const sr = (22 / STICKER_CANVAS_W) * STICKER_W * pxPerUnit;

  const offscreen = w + 256;

  // 1. Tight perimeter contact shadow hugging all four die-cut edges & corners
  c.save();
  c.translate(-offscreen, 0);
  c.shadowColor = 'rgba(26, 20, 14, 0.18)';
  c.shadowBlur = 4.5;
  c.shadowOffsetX = offscreen + 0.8;
  c.shadowOffsetY = 2.0;
  c.fillStyle = '#000000';
  roundedRectPath(c, sx + 1, sy + 1, sw - 2, sh - 2, Math.max(2, sr - 1));
  c.fill();
  c.restore();

  // 2. Soft ambient elevation shadow
  c.save();
  c.translate(-offscreen, 0);
  c.shadowColor = 'rgba(26, 20, 14, 0.10)';
  c.shadowBlur = 13;
  c.shadowOffsetX = offscreen + 1.6;
  c.shadowOffsetY = 5.0;
  c.fillStyle = '#000000';
  roundedRectPath(c, sx + 1.5, sy + 1.5, sw - 3, sh - 3, Math.max(2, sr - 1.5));
  c.fill();
  c.restore();
}

/**
 * Renders the solid matte off-white adhesive paper backing for the flat
 * die-cut showcase photo print (matches exact outer rounded silhouette).
 */
export function drawCoverBackMask(canvas: HTMLCanvasElement) {
  canvas.width = 488;
  canvas.height = 258;
  const c = canvas.getContext('2d');
  if (!c) return;
  const w = canvas.width;
  const h = canvas.height;
  const scale = w / COVER_CANVAS_W;
  const inset = COVER_DIE_CUT_INSET * scale;
  const radius = COVER_OUTER_RADIUS * scale;
  c.fillStyle = '#ece7dc';
  c.fillRect(0, 0, w, h);
  c.save();
  c.globalCompositeOperation = 'destination-in';
  roundedRectPath(c, inset, inset, w - inset * 2, h - inset * 2, radius);
  c.fillStyle = '#000000';
  c.fill();
  c.restore();
}

/**
 * Renders the soft perimeter contact shadow beneath the flat 3D die-cut
 * showcase photo print on an isotropic 1:1 world-pixel canvas, matching the
 * shadow language of the top-right archival sticker.
 */
export function drawCoverContactShadow(canvas: HTMLCanvasElement) {
  const pxPerUnit = 240;
  const w = Math.round(COVER_SHADOW_W * pxPerUnit);
  const h = Math.round(COVER_SHADOW_H * pxPerUnit);
  canvas.width = w;
  canvas.height = h;
  const c = canvas.getContext('2d');
  if (!c) return;
  c.clearRect(0, 0, w, h);

  const insetX = (COVER_DIE_CUT_INSET / COVER_CANVAS_W) * COVER_W;
  const insetY = (COVER_DIE_CUT_INSET / COVER_CANVAS_H) * COVER_H;
  const sx = (COVER_SHADOW_PAD + insetX) * pxPerUnit;
  const sy = (COVER_SHADOW_PAD + insetY) * pxPerUnit;
  const sw = (COVER_W - insetX * 2) * pxPerUnit;
  const sh = (COVER_H - insetY * 2) * pxPerUnit;
  const sr = (COVER_OUTER_RADIUS / COVER_CANVAS_W) * COVER_W * pxPerUnit;

  const offscreen = w + 256;

  // 1. Tight perimeter contact shadow hugging all four die-cut edges & corners
  c.save();
  c.translate(-offscreen, 0);
  c.shadowColor = 'rgba(26, 20, 14, 0.24)';
  c.shadowBlur = 4.2;
  c.shadowOffsetX = offscreen + 1.0;
  c.shadowOffsetY = 2.4;
  c.fillStyle = '#000000';
  roundedRectPath(c, sx + 1, sy + 1, sw - 2, sh - 2, Math.max(2, sr - 1));
  c.fill();
  c.restore();

  // 2. Soft ambient elevation shadow
  c.save();
  c.translate(-offscreen, 0);
  c.shadowColor = 'rgba(26, 20, 14, 0.13)';
  c.shadowBlur = 12.5;
  c.shadowOffsetX = offscreen + 1.8;
  c.shadowOffsetY = 5.2;
  c.fillStyle = '#000000';
  roundedRectPath(c, sx + 1.5, sy + 1.5, sw - 3, sh - 3, Math.max(2, sr - 1.5));
  c.fill();
  c.restore();
}

export function hitTestCoverFace(
  cx: number,
  cy: number,
  statsRects: ShowcaseStatRects,
): DetailFaceHotspot | null {
  if (
    cx < COVER_DIE_CUT_INSET ||
    cx > COVER_CANVAS_W - COVER_DIE_CUT_INSET ||
    cy < COVER_DIE_CUT_INSET ||
    cy > COVER_CANVAS_H - COVER_DIE_CUT_INSET
  ) {
    return null;
  }
  if (inRect(cx, cy, statsRects.rating, 14)) return 'rating';
  if (inRect(cx, cy, statsRects.downloads, 14)) return 'downloads';
  if (inRect(cx, cy, statsRects.comments, 14)) return 'comments';
  return 'cover';
}

export function hitTestStickerFace(
  sx: number,
  sy: number,
  hasPrompt: boolean,
): DetailFaceHotspot | null {
  if (sx < 0 || sx > STICKER_CANVAS_W || sy < 0 || sy > STICKER_CANVAS_H) {
    return null;
  }
  if (hasPrompt && inRect(sx, sy, STICKER_COPY_BTN_RECT)) return 'copy-prompt';
  return 'note';
}

/**
 * Draws subtle borderless hover feedback across interactive elements on the
 * cassette front plate during detail inspection.
 */
export function drawFaceHoverAccents(
  c: CanvasRenderingContext2D,
  state: DetailSurfaceState,
  coverRect: RectBox,
  statsRects: ShowcaseStatRects,
  hasPhoto: boolean,
) {
  if (!state.interactive || !state.hovered) return;
  c.save();

  if (state.hovered === 'cover') {
    const label = '打开原作品 ↗';
    c.font = '600 26px MiSans, sans-serif';
    c.textAlign = 'right';
    c.textBaseline = 'middle';
    const lx = coverRect.x + coverRect.w - 44;
    const ly = coverRect.y + coverRect.h - 48;
    if (hasPhoto) {
      c.lineWidth = 4;
      c.strokeStyle = 'rgba(23, 16, 10, 0.82)';
      c.strokeText(label, lx, ly);
      c.fillStyle = '#ebe3d6';
    } else {
      c.fillStyle = '#2b2823';
    }
    c.fillText(label, lx, ly);
  } else if (
    state.hovered === 'rating' ||
    state.hovered === 'downloads' ||
    state.hovered === 'comments'
  ) {
    const r = statsRects[state.hovered];
    if (r) {
      c.fillStyle = hasPhoto ? '#ebe3d6' : '#2b2823';
      c.fillRect(r.x, r.y + r.h + 4, r.w, 2.5);
    }
  }

  c.restore();
}

export function hitTestDetailFace(
  px: number,
  py: number,
  statsRects?: ShowcaseStatRects,
): DetailFaceHotspot | null {
  void statsRects;
  if (inRect(px, py, FACE_TOGGLE_BTN_RECT, 8)) return 'toggle-detail';
  return null;
}
