import type { DetailTextSelection, SelectableTextLine } from './detail-card-selection';

export type DetailFaceHotspot =
  'note' | 'copy-prompt' | 'toggle-detail' | 'cover' | 'rating' | 'downloads' | 'comments';

export type PulloutCardHotspot =
  'card-close' | 'card-copy-prompt' | 'card-open-source' | 'card-copy-selection' | 'card-body';

export type DetailHotspot = DetailFaceHotspot | PulloutCardHotspot;

export interface RectBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ShowcaseStatRects {
  rating?: RectBox;
  downloads?: RectBox;
  comments?: RectBox;
}

export interface DetailSurfaceState {
  hovered: DetailHotspot | null;
  drawerOpen: boolean;
  copied: boolean;
  scrollY: number;
  interactive: boolean;
  selection?: DetailTextSelection | null;
  selectionCopied?: boolean;
}

export interface PulloutCardLayout {
  maxScroll: number;
  closeRect: RectBox | null;
  copyPromptRect: RectBox | null;
  openSourceRect: RectBox | null;
  copySelectionRect: RectBox | null;
  bodyRect: RectBox;
  lines: SelectableTextLine[];
  clampedScroll: number;
}

export const FACE_NOTE_RECT: RectBox = { x: 1116, y: 18, w: 880, h: 282 };
export const FACE_TOGGLE_BTN_RECT: RectBox = { x: 1708, y: 312, w: 288, h: 56 };
export const FACE_COVER_RECT: RectBox = { x: 48, y: 386, w: 1952, h: 1032 };

export const COVER_CANVAS_W = FACE_COVER_RECT.w;
export const COVER_CANVAS_H = FACE_COVER_RECT.h;
export const COVER_W = (FACE_COVER_RECT.w / 2048) * 4.724;
export const COVER_H = (FACE_COVER_RECT.h / 1485) * 3.426;
export const COVER_SHADOW_PAD = 0.15;
export const COVER_SHADOW_W = COVER_W + COVER_SHADOW_PAD * 2;
export const COVER_SHADOW_H = COVER_H + COVER_SHADOW_PAD * 2;
export const COVER_LOCAL_X = -2.362 + ((FACE_COVER_RECT.x + FACE_COVER_RECT.w / 2) / 2048) * 4.724;
export const COVER_LOCAL_Y = 3.565 - ((FACE_COVER_RECT.y + FACE_COVER_RECT.h / 2) / 1485) * 3.426;
export const COVER_DIE_CUT_INSET = 3;
export const COVER_OUTER_RADIUS = 19;
export const COVER_PAD = 18;
export const COVER_INNER_RADIUS = 8;

export const TOGGLE_BADGE_X = 1524;
export const TOGGLE_BADGE_Y = 276;
export const TOGGLE_BADGE_W = 512;
export const TOGGLE_BADGE_H = 128;
export const TOGGLE_CANVAS_SCALE = 2;
export const TOGGLE_CANVAS_W = TOGGLE_BADGE_W * TOGGLE_CANVAS_SCALE;
export const TOGGLE_CANVAS_H = TOGGLE_BADGE_H * TOGGLE_CANVAS_SCALE;
export const TOGGLE_PLANE_W = (TOGGLE_BADGE_W / 2048) * 4.724;
export const TOGGLE_PLANE_H = (TOGGLE_BADGE_H / 1485) * 3.426;
export const TOGGLE_LOCAL_X = -2.362 + ((TOGGLE_BADGE_X + TOGGLE_BADGE_W / 2) / 2048) * 4.724;
export const TOGGLE_LOCAL_Y = 3.565 - ((TOGGLE_BADGE_Y + TOGGLE_BADGE_H / 2) / 1485) * 3.426;

export const STICKER_CANVAS_W = 1120;
export const STICKER_CANVAS_H = 364;
export const STICKER_W = 2.04;
export const STICKER_H = 0.66;
export const STICKER_SHADOW_PAD = 0.16;
export const STICKER_SHADOW_W = STICKER_W + STICKER_SHADOW_PAD * 2;
export const STICKER_SHADOW_H = STICKER_H + STICKER_SHADOW_PAD * 2;
export const STICKER_LOCAL_X = 1.23;
export const STICKER_LOCAL_Y = 3.22;
export const STICKER_TILT_Z = -0.007;

export const STICKER_PAD = 16;
export const STICKER_CONTENT_INSET = 26;
export const STICKER_TEXT_X = STICKER_PAD + STICKER_CONTENT_INSET;
export const STICKER_TEXT_RIGHT = STICKER_CANVAS_W - STICKER_PAD - STICKER_CONTENT_INSET;
export const STICKER_TEXT_W = STICKER_TEXT_RIGHT - STICKER_TEXT_X;
export const STICKER_HEADER_H = 46;
export const STICKER_CATEGORY_MICRO = '分类';
export const STICKER_CATEGORY_GAP = 8;
export const STICKER_CATEGORY_MICRO_INK = 'rgba(58, 48, 38, 0.86)';
export const STICKER_CATEGORY_VALUE_INK = '#4e3416';
export const STICKER_STAMP_VALUE_SIZE = 44;
export const STICKER_STAMP_MICRO_FONT = '600 26px MiSans, sans-serif';
export const STICKER_STAMP_VALUE_FONT = `700 ${STICKER_STAMP_VALUE_SIZE}px MiSans, sans-serif`;
export const CARD_META_MICRO_FONT = '600 20px MiSans, sans-serif';
export const CARD_META_VALUE_FONT = '700 27px MiSans, sans-serif';
export const CARD_META_CATEGORY_MAX_W = 420;
export const STICKER_DESC_TITLE_Y = 106;
export const STICKER_DESC_BODY_Y = 168;
export const STICKER_BODY_LINE_H = 80;
export const STICKER_DIVIDER_Y = 286;
export const STICKER_FOOTER_Y = 331;
export const STICKER_COPY_BTN_W = 264;
export const STICKER_COPY_HIT_TOP = 289;
export const STICKER_COPY_UNDERLINE_Y = STICKER_FOOTER_Y + 5;
export const STICKER_COPY_UNDERLINE_H = 2.5;
export const STICKER_COPY_HIT_BOTTOM = STICKER_COPY_UNDERLINE_Y + STICKER_COPY_UNDERLINE_H + 5;
export const STICKER_COPY_BTN_RECT: RectBox = {
  x: STICKER_TEXT_RIGHT - STICKER_COPY_BTN_W,
  y: STICKER_COPY_HIT_TOP,
  w: STICKER_COPY_BTN_W,
  h: STICKER_COPY_HIT_BOTTOM - STICKER_COPY_HIT_TOP,
};
export const STICKER_CATEGORY_RIGHT_RESERVE = 40;
export const STICKER_CATEGORY_MAX_CHARS = 8;
export const STICKER_CATEGORY_MAX_W = Math.min(
  STICKER_STAMP_VALUE_SIZE * STICKER_CATEGORY_MAX_CHARS,
  STICKER_COPY_BTN_RECT.x - STICKER_TEXT_X - STICKER_CATEGORY_RIGHT_RESERVE,
);

export function inRect(x: number, y: number, r: RectBox | null | undefined, pad = 0): boolean {
  if (!r) return false;
  return x >= r.x - pad && x <= r.x + r.w + pad && y >= r.y - pad && y <= r.y + r.h + pad;
}
