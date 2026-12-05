/**
 * 首页 3D 档案叠堆与探索页「本周一件」的几何唯一事实源。
 * 移植自原型 ds-demos-showcase-front/style-showcase/js/00-geometry.js，
 * 保证卡片升出比例、前盖微倾角度与点击热区完全贴合、不穿模。
 */

const RAD = Math.PI / 180;

export const BOX = { w: 336, h: 246 } as const;
export const TAB = { h: 30, w: 108, min: 76, max: 112 } as const;

export const PARTS = {
  back: { x0: 0, y0: -TAB.h, x1: BOX.w, y1: BOX.h, z: -4 },
  flap: { h: 0.88 },
  card: { x0: 120, x1: BOX.w - 34, y0: 36, y1: BOX.h - 26 },
} as const;

export interface StackBreakpoint {
  name: string;
  maxWidth: number;
  stage: { w: number; h: number; perspective: number; origin: [number, number] };
  stack: { ty: number; rx: number; ry: number; rz: number; scale: number };
  front: [number, number, number];
  step: [number, number, number];
  pull: [number, number, number];
  folder: { ry: number; rz: number; qry: number; qrz: number; ds: number };
  flap: { closed: number; open: number; z: number; zo: number };
  card: { closed: [number, number, number]; open: [number, number, number] };
  leave: [number, number, number];
  tilt: { x: number; y: number };
}

export const BREAKPOINTS: readonly StackBreakpoint[] = [
  {
    name: 'desktop',
    maxWidth: Infinity,
    stage: { w: 620, h: 470, perspective: 2200, origin: [50, 38] },
    stack: { ty: 44, rx: 15, ry: -7, rz: 0.5, scale: 1.1 },
    front: [96, -8, 92],
    step: [-26, -17, -28],
    pull: [0, 6, 82],
    folder: { ry: 3, rz: -0.3, qry: -1.1, qrz: 0.7, ds: 0.004 },
    flap: { closed: -4, open: -19, z: 10, zo: 14 },
    card: { closed: [0, 0, 5], open: [4, -108, 10] },
    leave: [10, -120, 40],
    tilt: { x: 2.5, y: 3 },
  },
  {
    name: 'laptop',
    maxWidth: 1279,
    stage: { w: 620, h: 440, perspective: 2200, origin: [50, 38] },
    stack: { ty: 40, rx: 15, ry: -7, rz: 0.5, scale: 1.02 },
    front: [84, -8, 92],
    step: [-24, -16, -26],
    pull: [0, 6, 82],
    folder: { ry: 3, rz: -0.3, qry: -1.1, qrz: 0.7, ds: 0.004 },
    flap: { closed: -4, open: -19, z: 10, zo: 14 },
    card: { closed: [0, 0, 5], open: [4, -108, 10] },
    leave: [10, -110, 40],
    tilt: { x: 2.5, y: 3 },
  },
  {
    name: 'tablet',
    maxWidth: 1080,
    stage: { w: 620, h: 420, perspective: 2200, origin: [50, 38] },
    stack: { ty: 46, rx: 15, ry: -7, rz: 0.5, scale: 1.04 },
    front: [96, -8, 92],
    step: [-26, -17, -28],
    pull: [0, 6, 82],
    folder: { ry: 3, rz: -0.3, qry: -1.1, qrz: 0.7, ds: 0.004 },
    flap: { closed: -4, open: -19, z: 10, zo: 14 },
    card: { closed: [0, 0, 5], open: [4, -108, 10] },
    leave: [10, -104, 40],
    tilt: { x: 2.5, y: 3 },
  },
  {
    name: 'mobile',
    maxWidth: 720,
    stage: { w: 358, h: 320, perspective: 1900, origin: [50, 36] },
    stack: { ty: 48, rx: 15, ry: -7, rz: 0.5, scale: 0.7 },
    front: [62, -6, 70],
    step: [-22, -14, -24],
    pull: [0, 6, 66],
    folder: { ry: 3, rz: -0.3, qry: -1.1, qrz: 0.7, ds: 0.004 },
    flap: { closed: -4, open: -19, z: 10, zo: 14 },
    card: { closed: [0, 0, 5], open: [4, -108, 10] },
    leave: [8, -96, 34],
    tilt: { x: 0, y: 0 },
  },
  {
    name: 'phone',
    maxWidth: 480,
    stage: { w: 358, h: 330, perspective: 1900, origin: [50, 36] },
    stack: { ty: 52, rx: 15, ry: -7, rz: 0.5, scale: 0.78 },
    front: [46, -6, 70],
    step: [-20, -13, -22],
    pull: [0, 6, 66],
    folder: { ry: 3, rz: -0.3, qry: -1.1, qrz: 0.7, ds: 0.004 },
    flap: { closed: -4, open: -19, z: 10, zo: 14 },
    card: { closed: [0, 0, 5], open: [4, -96, 10] },
    leave: [8, -84, 34],
    tilt: { x: 0, y: 0 },
  },
  {
    name: 'tiny',
    maxWidth: 350,
    stage: { w: 358, h: 300, perspective: 1900, origin: [50, 36] },
    stack: { ty: 48, rx: 15, ry: -7, rz: 0.5, scale: 0.62 },
    front: [42, -6, 64],
    step: [-18, -12, -20],
    pull: [0, 6, 60],
    folder: { ry: 3, rz: -0.3, qry: -1.1, qrz: 0.7, ds: 0.004 },
    flap: { closed: -4, open: -19, z: 10, zo: 14 },
    card: { closed: [0, 0, 5], open: [4, -96, 10] },
    leave: [8, -76, 30],
    tilt: { x: 0, y: 0 },
  },
];

export function breakpointFor(width: number): StackBreakpoint {
  return (
    BREAKPOINTS.filter((b) => width <= b.maxWidth).sort((a, b) => a.maxWidth - b.maxWidth)[0] ??
    BREAKPOINTS[0]
  );
}

type Mat4 = number[][];
type Vec3 = [number, number, number];
type Vec2 = [number, number];

const mul = (a: Mat4, b: Mat4): Mat4 =>
  a.map((row) => b[0].map((_, j) => row.reduce((s, v, k) => s + v * b[k][j], 0)));
const translate = (x: number, y: number, z: number): Mat4 => [
  [1, 0, 0, x],
  [0, 1, 0, y],
  [0, 0, 1, z],
  [0, 0, 0, 1],
];
const scaleM = (s: number): Mat4 => [
  [s, 0, 0, 0],
  [0, s, 0, 0],
  [0, 0, s, 0],
  [0, 0, 0, 1],
];
const rotX = (a: number): Mat4 => {
  const c = Math.cos(a * RAD);
  const s = Math.sin(a * RAD);
  return [
    [1, 0, 0, 0],
    [0, c, -s, 0],
    [0, s, c, 0],
    [0, 0, 0, 1],
  ];
};
const rotY = (a: number): Mat4 => {
  const c = Math.cos(a * RAD);
  const s = Math.sin(a * RAD);
  return [
    [c, 0, s, 0],
    [0, 1, 0, 0],
    [-s, 0, c, 0],
    [0, 0, 0, 1],
  ];
};
const rotZ = (a: number): Mat4 => {
  const c = Math.cos(a * RAD);
  const s = Math.sin(a * RAD);
  return [
    [c, -s, 0, 0],
    [s, c, 0, 0],
    [0, 0, 1, 0],
    [0, 0, 0, 1],
  ];
};
const apply = (m: Mat4, p: Vec3): Vec3 => [
  m[0][0] * p[0] + m[0][1] * p[1] + m[0][2] * p[2] + m[0][3],
  m[1][0] * p[0] + m[1][1] * p[1] + m[1][2] * p[2] + m[1][3],
  m[2][0] * p[0] + m[2][1] * p[1] + m[2][2] * p[2] + m[2][3],
];
const chain = (...ms: Mat4[]): Mat4 => ms.reduce(mul);

function folderMatrix(bp: StackBreakpoint, slot: number): Mat4 {
  const c: Vec2 = [BOX.w / 2, BOX.h / 2];
  const at = (m: Mat4) => chain(translate(c[0], c[1], 0), m, translate(-c[0], -c[1], 0));
  const f = bp.folder;
  const st = bp.stack;
  const pos = bp.front.map((v, i) => v + slot * bp.step[i] + (slot === 0 ? bp.pull[i] : 0));
  const mFolder = at(
    chain(
      translate(pos[0], pos[1], pos[2]),
      rotY(f.ry + slot * f.qry),
      rotZ(f.rz + slot * f.qrz),
      scaleM(1 - slot * f.ds),
    ),
  );
  const mStack = at(
    chain(translate(0, st.ty, 0), rotX(st.rx), rotY(st.ry), rotZ(st.rz), scaleM(st.scale)),
  );
  return chain(mStack, mFolder);
}

function project(bp: StackBreakpoint, stageW: number, stageH: number, p: Vec3): Vec2 {
  const d = bp.stage.perspective;
  const po: Vec2 = [(stageW * bp.stage.origin[0]) / 100, (stageH * bp.stage.origin[1]) / 100];
  const off: Vec2 = [(stageW - BOX.w) / 2, (stageH - BOX.h) / 2];
  const q: Vec3 = [p[0] + off[0], p[1] + off[1], p[2]];
  const k = d / (d - q[2]);
  return [po[0] + (q[0] - po[0]) * k, po[1] + (q[1] - po[1]) * k];
}

function partPoints(
  bp: StackBreakpoint,
  part: 'back' | 'flap' | 'card',
  pose: 'open' | 'closed',
): Record<string, Vec3> {
  if (part === 'back') {
    const b = PARTS.back;
    return {
      TL: [b.x0, b.y0, b.z],
      TR: [b.x1, b.y0, b.z],
      BL: [b.x0, b.y1, b.z],
      BR: [b.x1, b.y1, b.z],
    };
  }
  if (part === 'flap') {
    const a = (pose === 'open' ? bp.flap.open : bp.flap.closed) * RAD;
    const zf = pose === 'open' ? bp.flap.zo : bp.flap.z;
    const fh = BOX.h * PARTS.flap.h;
    const pt = (x: number, yTop: number): Vec3 => {
      const yr = yTop - BOX.h;
      return [x, BOX.h + yr * Math.cos(a), zf + yr * Math.sin(a)];
    };
    return {
      TL: pt(0, BOX.h - fh),
      TR: pt(BOX.w, BOX.h - fh),
      BL: pt(0, BOX.h),
      BR: pt(BOX.w, BOX.h),
    };
  }
  const o = pose === 'open' ? bp.card.open : bp.card.closed;
  const c = PARTS.card;
  return {
    TL: [c.x0 + o[0], c.y0 + o[1], o[2]],
    TR: [c.x1 + o[0], c.y0 + o[1], o[2]],
    BL: [c.x0 + o[0], c.y1 + o[1], o[2]],
    BR: [c.x1 + o[0], c.y1 + o[1], o[2]],
  };
}

function corners(
  bp: StackBreakpoint,
  slot: number,
  part: 'back' | 'flap' | 'card',
  pose: 'open' | 'closed',
  stageW: number,
  stageH: number,
): Record<string, Vec2> {
  const m = folderMatrix(bp, slot);
  const out: Record<string, Vec2> = {};
  for (const [k, p] of Object.entries(partPoints(bp, part, pose))) {
    out[k] = project(bp, stageW, stageH, apply(m, p));
  }
  return out;
}

const yAt = (a: Vec2, b: Vec2, x: number): number =>
  a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0]);

export function shownRatio(bp: StackBreakpoint, stageW: number, stageH: number): [number, number] {
  const flap = corners(bp, 0, 'flap', 'open', stageW, stageH);
  const card = corners(bp, 0, 'card', 'open', stageW, stageH);
  const at = (x: number) => yAt(flap.TL, flap.TR, x);
  return [
    (at(card.TL[0]) - card.TL[1]) / (card.BL[1] - card.TL[1]),
    (at(card.TR[0]) - card.TR[1]) / (card.BR[1] - card.TR[1]),
  ];
}

export function frontRect(
  bp: StackBreakpoint,
  stageW: number,
  stageH: number,
): { left: number; top: number; width: number; height: number } {
  const pts: Vec2[] = [];
  for (const pose of ['open', 'closed'] as const) {
    for (const part of ['back', 'flap', 'card'] as const) {
      Object.values(corners(bp, 0, part, pose, stageW, stageH)).forEach((p) => pts.push(p));
    }
  }
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return {
    left: Math.min(...xs),
    top: Math.min(...ys),
    width: Math.max(...xs) - Math.min(...xs),
    height: Math.max(...ys) - Math.min(...ys),
  };
}

export function stackCssVars(
  bp: StackBreakpoint,
  stageW?: number,
  stageH?: number,
): Record<string, string> {
  const px = (v: number) => `${v}px`;
  const dg = (v: number) => `${v}deg`;
  const w = stageW || bp.stage.w;
  const h = stageH || bp.stage.h;
  const shown = Math.max(0, Math.min(0.8, Math.min(...shownRatio(bp, w, h))));
  return {
    '--g-stage-w': px(bp.stage.w),
    '--g-stage-h': px(bp.stage.h),
    '--g-box-w': px(BOX.w),
    '--g-box-h': px(BOX.h),
    '--g-tab-w': px(TAB.w),
    '--g-tab-h': px(TAB.h),
    '--g-tab-min': px(TAB.min),
    '--g-tab-max': px(TAB.max),
    '--g-card-x0': px(PARTS.card.x0),
    '--g-card-x1': px(PARTS.card.x1),
    '--g-card-y0': px(PARTS.card.y0),
    '--g-card-y1': px(PARTS.card.y1),
    '--g-crisp': `${(shown * 100).toFixed(1)}%`,
    '--g-perspective': px(bp.stage.perspective),
    '--g-origin': `${bp.stage.origin[0]}% ${bp.stage.origin[1]}%`,
    '--g-ty': px(bp.stack.ty),
    '--g-rx': dg(bp.stack.rx),
    '--g-ry': dg(bp.stack.ry),
    '--g-rz': dg(bp.stack.rz),
    '--g-scale': String(bp.stack.scale),
    '--g-fx': px(bp.front[0]),
    '--g-fy': px(bp.front[1]),
    '--g-fz': px(bp.front[2]),
    '--g-qx': px(bp.step[0]),
    '--g-qy': px(bp.step[1]),
    '--g-qz': px(bp.step[2]),
    '--g-pull-dy': px(bp.pull[1]),
    '--g-pull-dz': px(bp.pull[2]),
    '--g-leave-x': px(bp.leave[0]),
    '--g-leave-y': px(bp.leave[1]),
    '--g-leave-z': px(bp.leave[2]),
    '--g-fry': dg(bp.folder.ry),
    '--g-frz': dg(bp.folder.rz),
    '--g-qry': dg(bp.folder.qry),
    '--g-qrz': dg(bp.folder.qrz),
    '--g-ds': String(bp.folder.ds),
    '--g-flap-closed': dg(bp.flap.closed),
    '--g-flap-open': dg(bp.flap.open),
    '--g-flap-z': px(bp.flap.z),
    '--g-flap-zo': px(bp.flap.zo),
    '--g-card-cx': px(bp.card.closed[0]),
    '--g-card-cy': px(bp.card.closed[1]),
    '--g-card-cz': px(bp.card.closed[2]),
    '--g-card-ox': px(bp.card.open[0]),
    '--g-card-oy': px(bp.card.open[1]),
    '--g-card-oz': px(bp.card.open[2]),
    '--g-tilt-x': dg(bp.tilt.x),
    '--g-tilt-y': dg(bp.tilt.y),
  };
}
