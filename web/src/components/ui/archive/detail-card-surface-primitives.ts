import {
  FACE_NOTE_RECT,
  FACE_TOGGLE_BTN_RECT,
  TOGGLE_BADGE_H,
  TOGGLE_BADGE_W,
  TOGGLE_BADGE_X,
  TOGGLE_BADGE_Y,
  TOGGLE_CANVAS_H,
  TOGGLE_CANVAS_SCALE,
  TOGGLE_CANVAS_W,
  type DetailSurfaceState,
} from './detail-card-surface-model';

let cachedGrainCanvas: HTMLCanvasElement | null = null;

export function getPaperGrainCanvas(): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  if (cachedGrainCanvas) return cachedGrainCanvas;
  const tile = document.createElement('canvas');
  tile.width = 96;
  tile.height = 96;
  const tc = tile.getContext('2d');
  if (!tc) return null;
  const img = tc.createImageData(96, 96);
  const d = img.data;
  let seed = 1337;
  const nextRand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < d.length; i += 4) {
    const v = nextRand();
    if (v > 0.78) {
      d[i] = 128;
      d[i + 1] = 114;
      d[i + 2] = 94;
      d[i + 3] = Math.round((v - 0.78) * 48);
    } else if (v < 0.14) {
      d[i] = 255;
      d[i + 1] = 250;
      d[i + 2] = 240;
      d[i + 3] = Math.round((0.14 - v) * 52);
    }
  }
  tc.putImageData(img, 0, 0);
  cachedGrainCanvas = tile;
  return tile;
}

export function roundedRectPath(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const rad = Math.min(r, w / 2, h / 2);
  c.beginPath();
  c.moveTo(x + rad, y);
  c.lineTo(x + w - rad, y);
  c.quadraticCurveTo(x + w, y, x + w, y + rad);
  c.lineTo(x + w, y + h - rad);
  c.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  c.lineTo(x + rad, y + h);
  c.quadraticCurveTo(x, y + h, x, y + h - rad);
  c.lineTo(x, y + rad);
  c.quadraticCurveTo(x, y, x + rad, y);
  c.closePath();
}

/**
 * Reserves the frosted glass plate region beneath the 3D top-right sticker for
 * the standalone 3D "查看详情 →" / "收起详情 ↗" toggle mesh (detail mode only).
 */
export function drawDetailToggleTrigger(
  _c: CanvasRenderingContext2D,
  state: DetailSurfaceState,
): number {
  if (!state.interactive) {
    return FACE_NOTE_RECT.y + FACE_NOTE_RECT.h;
  }
  return FACE_TOGGLE_BTN_RECT.y + FACE_TOGGLE_BTN_RECT.h;
}

/**
 * Renders the borderless "查看详情 →" / "收起详情 ↗" trigger onto its dedicated
 * HiDPI transparent canvas so entrance, exit, and switch mist dissolves animate
 * independently without redrawing the full cassette face canvas.
 */
export function drawStandaloneDetailToggle(
  canvas: HTMLCanvasElement,
  options: { drawerOpen: boolean; hovered: boolean },
) {
  if (canvas.width !== TOGGLE_CANVAS_W) canvas.width = TOGGLE_CANVAS_W;
  if (canvas.height !== TOGGLE_CANVAS_H) canvas.height = TOGGLE_CANVAS_H;
  const c = canvas.getContext('2d');
  if (!c) return;

  const hoveredToggle = options.hovered;
  const toggleLabel = options.drawerOpen ? '收起详情 ↗' : '查看详情 →';
  const toggleShift = hoveredToggle ? (options.drawerOpen ? -6 : 6) : 0;
  const toggleRight = FACE_NOTE_RECT.x + FACE_NOTE_RECT.w - TOGGLE_BADGE_X + toggleShift;
  const toggleBaselineY = FACE_TOGGLE_BTN_RECT.y + 40 - TOGGLE_BADGE_Y;

  c.save();
  c.setTransform(TOGGLE_CANVAS_SCALE, 0, 0, TOGGLE_CANVAS_SCALE, 0, 0);
  c.clearRect(0, 0, TOGGLE_BADGE_W, TOGGLE_BADGE_H);
  c.textAlign = 'right';
  c.textBaseline = 'alphabetic';
  c.fillStyle = '#ffffff';
  c.font = hoveredToggle ? '700 41px MiSans, sans-serif' : '600 40px MiSans, sans-serif';
  c.fillText(toggleLabel, toggleRight, toggleBaselineY);
  if (hoveredToggle) {
    const tw = c.measureText(toggleLabel).width;
    c.fillRect(toggleRight - tw, toggleBaselineY + 8, tw, 2.5);
  }
  c.restore();
}
