import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { surfaceName, surfaceRole, type SurfaceRole } from './archive-surfaces';
import { canAutoLoadExploreMedia, claimCassette, forgetCassette } from './cassette-preload';
import type { ArchiveCardStats } from './data';
import { COLUMN_SPACING, ROW_SPACING, type ArchiveCell } from './archive-loop';

export interface MistDissolveShaderUniforms {
  uProgress: { value: number };
  uHiding: { value: number };
  uActive: { value: number };
  uModeSwitch: { value: number };
  uSeed: { value: number };
  uTexelSize: { value: THREE.Vector2 };
}

export type OverviewSlotLightUniforms = {
  direct: { value: number };
  reflection: { value: number };
  lateral: { value: number };
  topRail: { value: number };
};

export type SelectionWavePulse = { row: number; lane: number; time: number };
export type FrozenSelectionWavePulse = SelectionWavePulse & { stoppedAt: number };

export type RearrangeOverrides = {
  photos: Map<number, string | null>;
  stats: Map<number, ArchiveCardStats | null>;
};

export type ArchiveFieldSnapshot = {
  kind: 'intro' | 'rearrange';
  elapsed: number;
  startTerrace: number;
  releaseT: number;
  cell: ArchiveCell;
  previous?: ArchiveFieldSnapshot | null;
  previousBlend?: number;
};

export type FixedDetailCameraPose = {
  aim: THREE.Vector3;
  azimuth: number;
  elevation: number;
  distance: number;
  roll: number;
  fov: number;
  projectionScaleX: number;
  projectionScaleY: number;
  focusDepth: number;
};

export type FixedDetailCameraBasis = {
  index: number;
  x: number;
  y: number;
  z: number;
  aspect: number;
  height: number;
  drawer: number;
  portraitSheet: boolean;
};

export function glslFloat(value: number) {
  const text = String(value);
  return /[.eE]/.test(text) ? text : `${text}.0`;
}

export function snapSpring(
  spring: { value: number; velocity: number },
  target: number,
  valueEps = 0.0005,
  velEps = 0.002,
) {
  if (Math.abs(spring.value - target) < valueEps && Math.abs(spring.velocity) < velEps) {
    spring.value = target;
    spring.velocity = 0;
  }
}

export const ease = (t: number) => {
  t = THREE.MathUtils.clamp(t, 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
};

/**
 * 为 GLB 内嵌 bufferView 的 PNG/JPEG 贴图改用 TextureLoader（<img>，走 img-src 'self' data: blob:），
 * 避免 Three.js 默认 ImageBitmapLoader 调用 fetch(blob:) 被严格 CSP connect-src 'self' 拦截，
 * 导致 REF_CardPrint 烘焙贴图丢失并进而关闭退场卡匣池与着色器预热。
 * 本插件只覆盖核心 textures[].source → images[].bufferView 路径；Three 内置的
 * KHR_texture_basisu / EXT_texture_webp / EXT_texture_avif 扩展插件注册在本插件之前、
 * 优先级更高，仍走各自加载器；当前真实资产 archive-cassette.glb 不含这些扩展。
 */
export function createArchiveGltfLoader(): GLTFLoader {
  const loader = new GLTFLoader();
  loader.register((parser) => {
    let imgTextureLoader: THREE.TextureLoader | null = null;
    return {
      name: 'ARCHIVE_CSP_SAFE_BUFFER_IMAGE',
      loadTexture(textureIndex: number) {
        const textureDef = parser.json.textures?.[textureIndex] as { source?: number } | undefined;
        const sourceIndex = textureDef?.source;
        const sourceDef =
          sourceIndex !== undefined
            ? (parser.json.images?.[sourceIndex] as { bufferView?: number } | undefined)
            : undefined;
        if (sourceIndex === undefined || !sourceDef || sourceDef.bufferView === undefined) {
          return null;
        }
        if (!imgTextureLoader) {
          imgTextureLoader = new THREE.TextureLoader(parser.options.manager);
          imgTextureLoader.setCrossOrigin(parser.options.crossOrigin);
          imgTextureLoader.setRequestHeader(parser.options.requestHeader);
        }
        return parser.loadTextureImage(textureIndex, sourceIndex, imgTextureLoader);
      },
    };
  });
  return loader;
}

/** 判定模型是否含独立 card 卡面层。只认表面角色，不依赖烘焙贴图是否解码成功。 */
export function hasBakedCardSurface(root: THREE.Object3D): boolean {
  let found = false;
  root.traverse((object) => {
    if (found || !(object instanceof THREE.Mesh)) return;
    const material = object.material as THREE.Material | THREE.Material[];
    const materials = Array.isArray(material) ? material : [material];
    found = materials.some((entry) => surfaceRole(surfaceName(entry.name)) === 'card');
  });
  return found;
}

/**
 * 自动加载守卫不满足时（后台页签、省流、离线或弱网）不发起模型下载/场景接管/自动重试；
 * 以明确错误退出交给现有场景 fallback，恢复后由用户点击重试或重新挂载继续加载，且不缓存失败。
 */
function assertAutoLoadAllowed(url: string) {
  if (canAutoLoadExploreMedia()) return;
  // 守卫不满足时中止未被接管的默认投机预加载（含定制 URL），避免把预加载任务带入场景或在后台继续下载。
  void claimCassette(url);
  throw new Error('当前后台、弱网或省流状态下已暂停探索模型自动加载');
}

/** GLB 首次加载可能撞上开发服务器重启或瞬时网络抖动；重试 3 次后再交给启动兜底页。 */
export async function loadGltfWithRetry(url: string, attempts = 3) {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    let parsedPreloaded = false;
    try {
      assertAutoLoadAllowed(url);
      const loader = createArchiveGltfLoader();
      if (attempt === 0) {
        const pending = claimCassette(url);
        if (pending) {
          // 预加载字节与回退加载都必须走 #812 的严格 CSP 兼容 loader（bufferView 贴图改走 <img>，不 fetch blob:）。
          const bytes = await pending;
          assertAutoLoadAllowed(url);
          if (bytes) {
            parsedPreloaded = true;
            return await loader.parseAsync(bytes, THREE.LoaderUtils.extractUrlBase(url));
          }
          throw new Error('预加载的档案模型不可用');
        }
      }
      return await loader.loadAsync(url);
    } catch (error) {
      if (parsedPreloaded) forgetCassette(url);
      lastError = error;
      if (attempt < attempts - 1) {
        if (!canAutoLoadExploreMedia()) break;
        await new Promise((resolve) => window.setTimeout(resolve, 400 * (attempt + 1)));
      }
    }
  }
  throw lastError;
}

/** Blender 导出的最新 REF 资产把物体原点留在左侧；生产相机按模型居中构图。
 *  加载时把 X 归中、Y 落到 0，避免模型在阵列和详情里整体偏出画面。 */
export function normalizeArchiveScene(scene: THREE.Object3D) {
  scene.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(scene);
  const size = bounds.getSize(new THREE.Vector3());
  return {
    offset: new THREE.Vector3(-(bounds.min.x + bounds.max.x) / 2, -bounds.min.y, 0),
    centerY: size.y / 2,
  };
}

export const ARCHIVE_CANVAS_ARIA_LABEL =
  '三维研究档案阵列，点击选择，左右拖动切列，上下拖动或滚轮切换列内档案';
export const DETAIL_CANVAS_ARIA_LABEL =
  '当前档案三维特写，拖动旋转卡匣，按 Tab 查看详情文本，按 Esc 返回阵列';

/** The reference is a single warm ivory family; structure is separated by
 *  value and soft shadow instead of a contrasting mint outline. */
export const WARM = {
  field: '#f3eee5',
  floor: '#e8ddd2',
  shell: '#f7efe7',
  frame: '#e2d2c3',
  frameInner: '#d6c4b3',
  frameInk: '#b8a68e',
  ruler: '#c8b8a1',
  edge: '#f5eee3',
  arrayEdge: '#e2d5c3',
  card: '#f8f2e8',
  label: '#faf5ec',
  diffuser: '#e4d6c8',
  ceramic: '#e3d6c4',
  glass: '#fffaf2',
  glassAttenuation: '#f1e3cf',
  acrylicAttenuation: '#f0e2cf',
  opticsBody: '#d9cbb8',
  opticsEdge: '#e8dccb',
  accent: '#c9b69e',
  fastener: '#8c7b67',
  slot: '#d8c8b1',
  ink: '#2b2823',
  mutedInk: '#8c7a63',
} as const;

export const OVERVIEW_MIST = new THREE.Color('#f3eee8');
export const LIGHT_OVERVIEW_KEY_POSITION = new THREE.Vector3(-23, 21, 5);
export const LIGHT_OVERVIEW_KEY_TARGET = new THREE.Vector3(-2.0, -1.0, -3.5);
export const LIGHT_OVERVIEW_KEY_COLOR = new THREE.Color('#ffead6');
export const LIGHT_OVERVIEW_FILL_POSITION = new THREE.Vector3(16, 14, 24);
export const LIGHT_OVERVIEW_FILL_COLOR = new THREE.Color('#ffead8');
export const UNSELECTED_OVERVIEW_BASE_GAIN = 0.84;
export const OVERVIEW_AZIMUTH = THREE.MathUtils.degToRad(60.5);
export const OVERVIEW_ELEVATION = THREE.MathUtils.degToRad(21);
export const OVERVIEW_LIFT = 0.4;
export const OVERVIEW_VISUAL_LIFT = 0.4;
export const HOVER_PREVIEW_LIFT = 0.38;
export const LIGHT_OVERVIEW_ROLL = THREE.MathUtils.degToRad(1.25);
export const LIGHT_OVERVIEW_HORIZONTAL_SCALE = 0.97;
export const LIGHT_OVERVIEW_VERTICAL_SCALE = 1.02;
export const SELECTED_ROW_ANCHOR_Z = -2.17;
export const LIGHT_OVERVIEW_FOCUS_HEIGHT = 3.45;
export const DETAIL_FRAME_HEIGHT = 0.72;
export const DETAIL_FRAME_ABSOLUTE_MAX_WIDTH = 0.84;
export const DETAIL_FRAME_EDGE_SAFE = 0.08;
export const DETAIL_FRAME_CENTER_X = 0.42;
export const DETAIL_FRAME_CENTER_Y = 0.47;
export const DETAIL_TARGET_AZIMUTH = THREE.MathUtils.degToRad(28);
export const DETAIL_TARGET_ELEVATION = THREE.MathUtils.degToRad(11);
export const DETAIL_CAMERA_LEAD_START = OVERVIEW_LIFT + 0.02;
export const DETAIL_CAMERA_LEAD_END = OVERVIEW_LIFT + 0.34;
export const DETAIL_CAMERA_AIM_OPEN_RATE = 4.5;
export const DETAIL_CAMERA_ORBIT_OPEN_RATE = 4.3;
export const DETAIL_CAMERA_CLOSE_RATE = 4.6;
export const DETAIL_LIFT_OPEN_RATE = 3.8;
export const OVERVIEW_APERTURE = 0.0003;
export const LIGHT_OVERVIEW_APERTURE_DELTA = 0.00006;
export const OVERVIEW_RECT_LIGHT_WIDTH = 36;
export const OVERVIEW_RECT_LIGHT_HEIGHT = 0.29;
export const OVERVIEW_RECT_LIGHT_Y = -3.35;
export const OVERVIEW_RECT_LIGHT_Z_OFFSET = 0.12;
export const OVERVIEW_RECT_LIGHT_INTENSITY = 30;
export const REFERENCE_ROW_SPACING = 0.43;
export const MAX_OUTGOING_POOL = 4;
export const OUTGOING_NORMAL_RETURN_COUNT = 3;
export const OUTGOING_CATCH_UP_RATE = 18;
export const MIN_OUTGOING_SPAWN_LIFT = 0.035;
export const OUTGOING_FINISH_LIFT = 0.002;

export const UNDERLIGHT_SLOT_STRENGTH: Partial<Record<SurfaceRole, number>> = {
  acrylic: 0.03,
  glass: 0.024,
  frame: 0.026,
  shell: 0.019,
  edge: 0.024,
  card: 0.012,
  diffuser: 0.016,
  index: 0.015,
};
/** Constant low strip. Acceptance gain never multiplies this term. */
export const UNDERLIGHT_BASE_STRENGTH = 0.125;
export const UNDERLIGHT_ACTIVE_STRENGTH: Partial<Record<SurfaceRole, number>> = {
  acrylic: 0.48,
  glass: 0.276,
  frame: 0.34,
  shell: 0.18,
  edge: 0.15,
  card: 0.08,
  diffuser: 0.06,
  index: 0.04,
  engrave: 0.26,
};
export const UNDERLIGHT_END_STRENGTH: Partial<Record<SurfaceRole, number>> = {
  acrylic: 1.32,
  glass: 0.56,
  frame: 0.92,
  shell: 0.32,
  edge: 0.275,
  engrave: 0.68,
};
export const UNDERLIGHT_REFLECTION_STRENGTH: Partial<Record<SurfaceRole, number>> = {
  acrylic: 0.38,
  glass: 0.2,
  frame: 0.32,
  shell: 0.14,
  edge: 0.26,
  card: 0.04,
  diffuser: 0.04,
  index: 0.02,
};
export const UNDERLIGHT_LATERAL_STRENGTH: Partial<Record<SurfaceRole, number>> = {
  acrylic: 0.44,
  glass: 0.32,
  frame: 0.34,
  shell: 0.22,
  card: 0.16,
  edge: 0.12,
};

/** Matches the platform double-click window closely enough to feel native. */
export const DOUBLE_PRESS_MS = 300;
export const SELECTION_WAVE_STOP_FADE_SECONDS = 0.24;
export const MAX_FROZEN_SELECTION_PULSES = 12;
export const COLUMN_SWITCH_WAVE_START = 7.4;
export const COLUMN_SWITCH_WAVE_SPEED = 11.5;
export const COLUMN_SWITCH_WAVE_WIDTH = 2.1;
export const COLUMN_SWITCH_WAVE_AMPLITUDE = 0.85;
export const OVERVIEW_RIGHT_X = Math.cos(OVERVIEW_AZIMUTH);
export const OVERVIEW_RIGHT_Z = Math.sin(OVERVIEW_AZIMUTH);

// 4-stage overview entrance: flat hold -> right-to-left wave raising the
// terrace -> amber bar glide from left-back -> direct full lift unlock once
// the bar reaches the selected slot (no pre-select half-lift stage).
export const INTRO_FLAT_HOLD = 0.5;
export const INTRO_WAVE_START = 9.5;
export const INTRO_WAVE_SPEED = 13.0;
export const INTRO_WAVE_WIDTH = 2.2;
export const INTRO_WAVE_AMPLITUDE = 1.05;
export const INTRO_TERRACE_FALLBACK_START = 1.85;
export const INTRO_TERRACE_FALLBACK_SECONDS = 0.55;
export const INTRO_LIGHT_START = 1.35;
export const INTRO_LIGHT_DURATION = 0.85;
export const INTRO_BAR_START_OFFSET = 22;
export const INTRO_FULL_LIFT_THRESHOLD = 0.35;
export const INTRO_TOTAL_DURATION = 3.2;
export const INTRO_RELEASE_DURATION = 0.35;
export const REARRANGE_LIGHT_EXIT_DURATION = 0.76;
export const REARRANGE_LIGHT_EXIT_OFFSET = 24;
export const REARRANGE_LIGHT_EXIT_FADE_START = 0.46;
export const REARRANGE_LIGHT_EXIT_FADE_DURATION = 0.3;
export const REARRANGE_LIFT_RETURN_START = 0.12;
export const REARRANGE_LIFT_RETURN_DURATION = 0.5;
export const REARRANGE_FOLD_START = 0.64;
export const REARRANGE_FOLD_START_ROW = -18;
export const REARRANGE_FOLD_END_ROW = 18;
export const REARRANGE_FOLD_SWEEP = 1.2;
export const REARRANGE_FOLD_CARD_DURATION = 0.38;
export const REARRANGE_PRESS_DURATION = 2.22;
export const REARRANGE_BADGE_CLEAR_TIME = 1.66;
export const REARRANGE_SWAP_START = 2.36;
export const REARRANGE_SWAP_DURATION = 1.2;
export const REARRANGE_SWAP_STAGGER = 0.32;
export const REARRANGE_RISE_START = 3.46;
export const REARRANGE_LIGHT_START = REARRANGE_RISE_START + (INTRO_LIGHT_START - INTRO_FLAT_HOLD);
export const REARRANGE_LIGHT_DURATION = INTRO_LIGHT_DURATION;
export const REARRANGE_LIGHT_FADE_IN = 0.16;
export const REARRANGE_BAR_START_OFFSET = INTRO_BAR_START_OFFSET;
export const REARRANGE_TOTAL_DURATION =
  REARRANGE_RISE_START + (INTRO_TOTAL_DURATION - INTRO_FLAT_HOLD);
export const REARRANGE_RELEASE_DURATION = 0.42;
export const OVERVIEW_WARMUP_BUDGET_MS = 1500;

/** Terrace weight and transient crest for one cell during the intro. */
export function introField(rightOffset: number, t: number, terraceTarget: number) {
  const waveAge = t - INTRO_FLAT_HOLD;
  if (waveAge <= 0) return { crest: 0, terrace: 0 };
  const front = INTRO_WAVE_START - waveAge * INTRO_WAVE_SPEED;
  const delta = rightOffset - front;
  const enter = ease(waveAge / 0.18);
  const fallback = ease((t - INTRO_TERRACE_FALLBACK_START) / INTRO_TERRACE_FALLBACK_SECONDS);
  const wake = ease((delta + INTRO_WAVE_WIDTH * 1.65) / (INTRO_WAVE_WIDTH * 1.85)) * enter;
  const terrace = Math.max(wake, fallback);
  const overshootScale = 1 - 0.6 * Math.max(0, Math.min(1, terraceTarget / 2.15));
  const crest =
    INTRO_WAVE_AMPLITUDE *
    overshootScale *
    enter *
    (1 - fallback) *
    Math.exp(-0.5 * (delta / INTRO_WAVE_WIDTH) ** 2);
  return { crest, terrace };
}

/** Row-alternating horizontal pass-through offset during model rearrangement. */
export function rearrangeSwapOffset(row: number, originRow: number, t: number) {
  if (t < REARRANGE_SWAP_START || t >= REARRANGE_SWAP_START + REARRANGE_SWAP_DURATION) {
    return 0;
  }
  const dir = ((row - originRow) & 1) === 0 ? 1 : -1;
  const rowDist = Math.abs(row - originRow);
  const stagger = THREE.MathUtils.clamp(rowDist / 14, 0, 1) * REARRANGE_SWAP_STAGGER;
  const rowSpan = REARRANGE_SWAP_DURATION - REARRANGE_SWAP_STAGGER;
  const u = ease((t - REARRANGE_SWAP_START - stagger) / rowSpan);
  return dir * COLUMN_SPACING * (1 - u);
}

/** Terrace flattening & boot-intro finale field for model rearrangement. */
export function rearrangeField(
  rightOffset: number,
  row: number,
  originRow: number,
  t: number,
  terraceTarget: number,
  startTerrace: number,
) {
  if (t < REARRANGE_PRESS_DURATION) {
    const pos = THREE.MathUtils.clamp(
      (row - originRow - REARRANGE_FOLD_START_ROW) /
        (REARRANGE_FOLD_END_ROW - REARRANGE_FOLD_START_ROW),
      0,
      1,
    );
    const stagger = pos * REARRANGE_FOLD_SWEEP;
    const u = ease((t - REARRANGE_FOLD_START - stagger) / REARRANGE_FOLD_CARD_DURATION);
    return { crest: 0, terrace: startTerrace * (1 - u) };
  }
  if (t < REARRANGE_RISE_START) {
    return { crest: 0, terrace: 0 };
  }
  return introField(rightOffset, INTRO_FLAT_HOLD + (t - REARRANGE_RISE_START), terraceTarget);
}

export function sampleArchiveField(
  snapshot: ArchiveFieldSnapshot,
  row: number,
  lane: number,
  terraceTarget: number,
): { crest: number; terrace: number } {
  const rightOffset =
    (lane - snapshot.cell.lane) * COLUMN_SPACING * OVERVIEW_RIGHT_X +
    (row - snapshot.cell.row) * ROW_SPACING * OVERVIEW_RIGHT_Z;
  let sample =
    snapshot.kind === 'intro'
      ? introField(rightOffset, snapshot.elapsed, terraceTarget)
      : rearrangeField(
          rightOffset,
          row,
          snapshot.cell.row,
          snapshot.elapsed,
          terraceTarget,
          snapshot.startTerrace,
        );
  if (snapshot.previous && (snapshot.previousBlend ?? 1) < 1) {
    const previous = sampleArchiveField(snapshot.previous, row, lane, terraceTarget);
    const blend = snapshot.previousBlend ?? 1;
    sample = {
      crest: THREE.MathUtils.lerp(previous.crest, sample.crest, blend),
      terrace: THREE.MathUtils.lerp(previous.terrace, sample.terrace, blend),
    };
  }
  return {
    crest: sample.crest * (1 - snapshot.releaseT),
    terrace: THREE.MathUtils.lerp(sample.terrace, 1, snapshot.releaseT),
  };
}

export function shiftArchiveField(
  snapshot: ArchiveFieldSnapshot | null,
  lane: number,
  row: number,
) {
  for (let current = snapshot; current; current = current.previous ?? null) {
    current.cell.lane += lane;
    current.cell.row += row;
  }
}

/** Right-to-left sweeping swell for cross-column switches. */
export function columnSwitchWave(
  row: number,
  lane: number,
  originRow: number,
  originLane: number,
  age: number,
) {
  if (age <= 0 || age > 2.4) return 0;
  const rightOffset =
    (lane - originLane) * COLUMN_SPACING * OVERVIEW_RIGHT_X +
    (row - originRow) * ROW_SPACING * OVERVIEW_RIGHT_Z;
  const front = COLUMN_SWITCH_WAVE_START - age * COLUMN_SWITCH_WAVE_SPEED;
  const delta = rightOffset - front;
  const enter = ease(age / 0.14);
  const decay = Math.exp(-age * 0.72);
  const crest = Math.exp(-0.5 * (delta / COLUMN_SWITCH_WAVE_WIDTH) ** 2);
  return COLUMN_SWITCH_WAVE_AMPLITUDE * enter * decay * crest;
}
