import * as THREE from 'three';
import {
  COVER_CANVAS_H,
  COVER_CANVAS_W,
  COVER_H,
  COVER_PAD,
  COVER_SHADOW_H,
  COVER_SHADOW_W,
  COVER_W,
  STICKER_CANVAS_H,
  STICKER_CANVAS_W,
  STICKER_H,
  STICKER_SHADOW_H,
  STICKER_SHADOW_W,
  STICKER_W,
  TOGGLE_CANVAS_H,
  TOGGLE_CANVAS_W,
  TOGGLE_PLANE_H,
  TOGGLE_PLANE_W,
  drawCoverBackMask,
  drawCoverContactShadow,
  drawStickerBackMask,
  drawStickerContactShadow,
} from './detail-card-surface';
import type { MistDissolveShaderUniforms } from './scene-fields';

/** 贴纸组沿玻璃法线抬离 `glassFrontZ` 的距离（局部单位），贴纸正面据此贴附在
 *  玻璃外侧。 */
export const STICKER_PLATE_LIFT = 0.01;
/** 接触投影层相对贴纸组原点的局部 z；负值表示位于贴纸正面之后，取值范围必须
 *  落在 (-STICKER_PLATE_LIFT, 0) 之内，才能既压住正面片又留在玻璃前表面之前。 */
export const STICKER_CONTACT_SHADOW_LOCAL_Z = -0.0025;
/** 卷翘角顺序，与着色器 uPeel 的 x/y/z/w 分量及顶点变形一致：右上、右下、左下、左上。 */
export const STICKER_CORNERS: ReadonlyArray<readonly [number, number]> = [
  [1, 1],
  [1, -1],
  [-1, -1],
  [-1, 1],
];
/** 静置时唯一保留轻卷的角（右下）；其余三个角一开始必须完全平整。 */
export const STICKER_REST_CORNER = 1;
/** 指针停在贴纸上时，离指针最近的角掀起到的幅度。 */
export const STICKER_HOVER_PEEL = 0.78;
export const HOVER_STICKER_SCALE = 0.5;
export const MAX_HOVER_STICKER_CACHE = 16;
export const HOVER_STICKER_SHADED_COLOR = new THREE.Color('#a89179');
export const HOVER_STICKER_LIT_COLOR = new THREE.Color('#ebe7df');
export const HOVER_STICKER_SHADED_EMISSIVE = new THREE.Color('#7f664d');
export const HOVER_STICKER_LIT_EMISSIVE = new THREE.Color('#f7f4ec');
export const COVER_LIT_COLOR = new THREE.Color('#f2efe9');
export const COVER_LIT_EMISSIVE = new THREE.Color('#faf7f2');
export const OVERVIEW_COVER_SCALE = 0.5;
export const MAX_OVERVIEW_COVER_CACHE = 12;
export const DETAIL_TOGGLE_INK_COLOR = new THREE.Color('#4c4338');
export const DETAIL_TOGGLE_HOVER_COLOR = new THREE.Color('#221d17');

/** 卷翘抬升幅度：0.028 的常数项在 p→0 时会让角部残留一整块抬升，用 0.1 的
 *  包络把起落拉回零；p >= 0.1 的静置/掀起外观与旧实现完全一致。 */
export function stickerPeelLift(peel: number) {
  const p = THREE.MathUtils.clamp(peel, 0, 1);
  return (0.028 + p * 0.082) * THREE.MathUtils.smoothstep(p, 0, 0.1);
}

export function deformStickerGeometry(
  geom: THREE.PlaneGeometry,
  base: Float32Array,
  peels: ArrayLike<number>,
) {
  const posAttr = geom.attributes.position as THREE.BufferAttribute;
  const arr = posAttr.array as Float32Array;
  const halfW = STICKER_W / 2;
  const halfH = STICKER_H / 2;

  for (let i = 0; i < arr.length; i += 3) {
    const bx = base[i];
    const by = base[i + 1];
    let bestCurl = 0;
    let bestSignX = 1;
    let bestSignY = -1;
    for (let corner = 0; corner < STICKER_CORNERS.length; corner++) {
      const p = THREE.MathUtils.clamp(peels[corner] ?? 0, 0, 1);
      if (p <= 0.0001) continue;
      const signX = STICKER_CORNERS[corner][0];
      const signY = STICKER_CORNERS[corner][1];
      const radius = THREE.MathUtils.lerp(0.22, 0.38, p);
      const maxLift = stickerPeelLift(p);
      const dx = halfW - signX * bx;
      const dy = halfH - signY * by;
      const s = dx * 0.72 + dy * 0.69;
      if (s >= radius) continue;
      const u = 1 - s / radius;
      const curve = u * u * (0.45 + 0.55 * u);
      const curlZ = maxLift * curve;
      if (curlZ > bestCurl) {
        bestCurl = curlZ;
        bestSignX = signX;
        bestSignY = signY;
      }
    }
    if (bestCurl > 0) {
      arr[i] = bx - bestSignX * bestCurl * 0.52;
      arr[i + 1] = by - bestSignY * bestCurl * 0.52;
      arr[i + 2] = base[i + 2] + bestCurl;
    } else {
      arr[i] = bx;
      arr[i + 1] = by;
      arr[i + 2] = base[i + 2];
    }
  }
  posAttr.needsUpdate = true;
  geom.computeVertexNormals();
}

/** 贴纸局部坐标落在哪个角：0 右上、1 右下、2 左下、3 左上。 */
export function stickerCornerAt(localX: number, localY: number): number {
  if (localY >= 0) return localX >= 0 ? 0 : 3;
  return localX >= 0 ? 1 : 2;
}

export function createDetailSurfaceTexture(canvas: HTMLCanvasElement) {
  const texture = new THREE.CanvasTexture(canvas);
  texture.flipY = false;
  texture.repeat.y = -1;
  texture.offset.y = 1;
  return texture;
}

export function buildDetailStickerMesh(
  canvas: HTMLCanvasElement,
  anisotropy: number,
  shadowPeelUniform: { value: THREE.Vector4 },
) {
  canvas.width = STICKER_CANVAS_W;
  canvas.height = STICKER_CANVAS_H;
  const stickerTex = createDetailSurfaceTexture(canvas);
  stickerTex.colorSpace = THREE.SRGBColorSpace;
  stickerTex.anisotropy = anisotropy;

  const backCanvas = document.createElement('canvas');
  drawStickerBackMask(backCanvas);
  const backTex = createDetailSurfaceTexture(backCanvas);
  backTex.colorSpace = THREE.SRGBColorSpace;
  backTex.anisotropy = anisotropy;

  const shadowCanvas = document.createElement('canvas');
  drawStickerContactShadow(shadowCanvas);
  const shadowTex = createDetailSurfaceTexture(shadowCanvas);
  shadowTex.colorSpace = THREE.SRGBColorSpace;
  shadowTex.anisotropy = anisotropy;

  const group = new THREE.Group();
  group.name = 'DetailDieCutSticker';
  group.visible = false;

  const shadowGeom = new THREE.PlaneGeometry(STICKER_SHADOW_W, STICKER_SHADOW_H);
  const shadowSizeUniform = {
    value: new THREE.Vector2(STICKER_SHADOW_W, STICKER_SHADOW_H),
  };
  const shadowMat = new THREE.MeshBasicMaterial({
    map: shadowTex,
    color: 0xffffff,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    opacity: 0.72,
    fog: true,
  });
  shadowMat.customProgramCacheKey = () => 'detail-sticker-peel-shadow-v3';
  shadowMat.onBeforeCompile = (shader) => {
    shader.uniforms.uPeel = shadowPeelUniform;
    shader.uniforms.uShadowSize = shadowSizeUniform;
    shader.fragmentShader = shader.fragmentShader
      .replace(
        'void main() {',
        `uniform vec4 uPeel;
uniform vec2 uShadowSize;

float sdRoundedBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + vec2(r);
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

float stickerPeelShadow(vec2 localPos, vec2 signs, float peel) {
  float p = clamp(peel, 0.0, 1.0);
  if (p <= 0.0005) return 0.0;
  float radius = max(mix(0.22, 0.38, p), 0.001);
  vec2 shift = vec2(0.010 + 0.022 * p, -(0.014 + 0.028 * p));
  vec2 pShifted = localPos - shift;
  float rx = 1.02 - signs.x * pShifted.x;
  float ry = 0.33 - signs.y * pShifted.y;
  float s = rx * 0.72 + ry * 0.69;
  float u = clamp(1.0 - s / radius, 0.0, 1.0);
  vec2 halfSize = vec2(1.0127, 0.3227);
  float sdfFoot = sdRoundedBox(localPos, halfSize, 0.040);
  float sdfCast = sdRoundedBox(pShifted, halfSize, 0.040);
  float blurW = mix(0.010, 0.034, u * (0.4 + 0.6 * p));
  float insideWedge = 1.0 - smoothstep(-blurW * 0.4, blurW, min(sdfFoot, sdfCast));
  float creaseFade = smoothstep(0.0, 0.28, u);
  float lipFocus = 0.75 + 0.25 * smoothstep(0.10, 0.75, u);
  float envelope = smoothstep(0.0, 0.1, p);
  return insideWedge * creaseFade * lipFocus * mix(0.18, 0.76, pow(p, 0.58)) * envelope;
}

void main() {`,
      )
      .replace(
        '#include <map_fragment>',
        `#ifdef USE_MAP
  vec4 baseShadow = texture2D(map, vMapUv);
  vec2 localPos = (vec2(vMapUv.x, 1.0 - vMapUv.y) - 0.5) * uShadowSize;
  float peelAlpha = max(
    max(stickerPeelShadow(localPos, vec2(1.0, 1.0), uPeel.x),
        stickerPeelShadow(localPos, vec2(1.0, -1.0), uPeel.y)),
    max(stickerPeelShadow(localPos, vec2(-1.0, -1.0), uPeel.z),
        stickerPeelShadow(localPos, vec2(-1.0, 1.0), uPeel.w)));
  float combinedA = 1.0 - (1.0 - baseShadow.a) * (1.0 - peelAlpha);
  vec3 peelRgb = vec3(0.018, 0.012, 0.008);
  vec3 finalRgb = combinedA > 0.0005
    ? (baseShadow.rgb * baseShadow.a + peelRgb * peelAlpha * (1.0 - baseShadow.a)) / combinedA
    : peelRgb;
  diffuseColor *= vec4(finalRgb, combinedA);
#endif`,
      );
  };
  const shadowMesh = new THREE.Mesh(shadowGeom, shadowMat);
  shadowMesh.position.z = STICKER_CONTACT_SHADOW_LOCAL_Z;
  shadowMesh.renderOrder = 2;
  shadowMesh.castShadow = false;
  shadowMesh.receiveShadow = false;
  shadowMesh.userData.stickerShadowPeel = shadowPeelUniform;

  const stickerGeom = new THREE.PlaneGeometry(STICKER_W, STICKER_H, 48, 24);
  const posAttr = stickerGeom.attributes.position as THREE.BufferAttribute;
  const basePos = new Float32Array(posAttr.array as Float32Array);

  const frontMat = new THREE.MeshPhysicalMaterial({
    color: '#ebe7df',
    map: stickerTex,
    emissive: '#f7f4ec',
    emissiveMap: stickerTex,
    emissiveIntensity: 0.46,
    roughness: 0.72,
    metalness: 0,
    clearcoat: 0.14,
    clearcoatRoughness: 0.36,
    transmission: 0,
    thickness: 0,
    transparent: true,
    alphaTest: 0,
    depthWrite: false,
    side: THREE.FrontSide,
  });
  frontMat.customProgramCacheKey = () => 'detail-sticker-fold-shade-v2';
  frontMat.onBeforeCompile = (shader) => {
    shader.uniforms.uPeel = shadowPeelUniform;
    shader.fragmentShader = shader.fragmentShader
      .replace(
        'void main() {',
        `uniform vec4 uPeel;

vec2 stickerCornerFold(vec2 b, vec2 signs, float peel) {
  float p = clamp(peel, 0.0, 1.0);
  if (p <= 0.0005) return vec2(0.0);
  float foldRadius = max(mix(0.22, 0.38, p), 0.001);
  float foldS = (1.02 - signs.x * b.x) * 0.72 + (0.33 - signs.y * b.y) * 0.69;
  float foldU = clamp(1.0 - foldS / foldRadius, 0.0, 1.0);
  float foldStrength = 0.45 + 0.55 * p;
  float crease = smoothstep(0.0, 0.26, foldU) * (1.0 - smoothstep(0.26, 0.62, foldU)) * 0.065 * foldStrength;
  float bend = sin(smoothstep(0.12, 0.92, foldU) * 3.14159265) * 0.075 * foldStrength;
  return vec2(crease, bend) * smoothstep(0.0, 0.1, p);
}

void main() {`,
      )
      .replace(
        '#include <opaque_fragment>',
        `#ifdef USE_MAP
{
  vec2 b = vec2((vMapUv.x - 0.5) * 2.04, (0.5 - vMapUv.y) * 0.66);
  vec2 fold = stickerCornerFold(b, vec2(1.0, 1.0), uPeel.x)
            + stickerCornerFold(b, vec2(1.0, -1.0), uPeel.y)
            + stickerCornerFold(b, vec2(-1.0, -1.0), uPeel.z)
            + stickerCornerFold(b, vec2(-1.0, 1.0), uPeel.w);
  outgoingLight = outgoingLight * (1.0 - fold.x) + vec3(fold.y);
}
#endif
#include <opaque_fragment>`,
      );
  };
  const frontMesh = new THREE.Mesh(stickerGeom, frontMat);
  frontMesh.renderOrder = 4;
  frontMesh.castShadow = false;
  frontMesh.receiveShadow = false;
  frontMesh.userData.stickerShadowPeel = shadowPeelUniform;

  const backMat = new THREE.MeshPhysicalMaterial({
    color: '#ebe6dc',
    map: backTex,
    emissive: '#f2ede3',
    emissiveIntensity: 0.48,
    roughness: 0.92,
    metalness: 0,
    clearcoat: 0,
    clearcoatRoughness: 0,
    transmission: 0,
    thickness: 0,
    transparent: true,
    alphaTest: 0,
    depthWrite: false,
    side: THREE.BackSide,
  });
  const backMesh = new THREE.Mesh(stickerGeom, backMat);
  backMesh.renderOrder = 3;
  backMesh.castShadow = false;
  backMesh.receiveShadow = false;

  group.add(shadowMesh, frontMesh, backMesh);
  return {
    group,
    stickerTex,
    backTex,
    shadowTex,
    stickerGeom,
    basePos,
    frontMat,
    backMat,
    shadowMat,
  };
}

/**
 * Builds the flat 3D die-cut paper card (`DetailCoverSticker`) attached to the
 * frosted glass outer plane. The paper card itself stays stationary in place
 * while its inner well transitions in-place between the showcase photo print
 * (`map`) and the cotton-paper archive detail card (`uUnderlayMap`) via a
 * 28x16 8-stratum diagonal mist-etch dissolve shader.
 */
export function buildDetailCoverMesh(
  canvas: HTMLCanvasElement,
  underlayCanvas: HTMLCanvasElement,
  anisotropy: number,
  dissolveProgress: { value: number },
) {
  canvas.width = COVER_CANVAS_W;
  canvas.height = COVER_CANVAS_H;
  const coverTex = createDetailSurfaceTexture(canvas);
  coverTex.colorSpace = THREE.SRGBColorSpace;
  coverTex.anisotropy = anisotropy;

  underlayCanvas.width = COVER_CANVAS_W;
  underlayCanvas.height = COVER_CANVAS_H;
  const underlayTex = createDetailSurfaceTexture(underlayCanvas);
  underlayTex.colorSpace = THREE.SRGBColorSpace;
  underlayTex.anisotropy = anisotropy;

  const backCanvas = document.createElement('canvas');
  drawCoverBackMask(backCanvas);
  const backTex = createDetailSurfaceTexture(backCanvas);
  backTex.colorSpace = THREE.SRGBColorSpace;
  backTex.anisotropy = anisotropy;

  const shadowCanvas = document.createElement('canvas');
  drawCoverContactShadow(shadowCanvas);
  const shadowTex = createDetailSurfaceTexture(shadowCanvas);
  shadowTex.colorSpace = THREE.SRGBColorSpace;
  shadowTex.anisotropy = anisotropy;

  const group = new THREE.Group();
  group.name = 'DetailCoverSticker';
  group.visible = false;

  const shadowGeom = new THREE.PlaneGeometry(COVER_SHADOW_W, COVER_SHADOW_H);
  const shadowMat = new THREE.MeshBasicMaterial({
    map: shadowTex,
    color: 0xffffff,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    opacity: 0.78,
    fog: true,
  });
  const shadowMesh = new THREE.Mesh(shadowGeom, shadowMat);
  shadowMesh.position.z = STICKER_CONTACT_SHADOW_LOCAL_Z;
  shadowMesh.renderOrder = 2;
  shadowMesh.castShadow = false;
  shadowMesh.receiveShadow = false;

  const texelSize = new THREE.Vector2(1 / COVER_CANVAS_W, 1 / COVER_CANVAS_H);
  const underlayMapUniform = { value: underlayTex };

  const coverGeom = new THREE.PlaneGeometry(COVER_W, COVER_H);
  const frontMat = new THREE.MeshPhysicalMaterial({
    color: COVER_LIT_COLOR.clone(),
    map: coverTex,
    emissive: COVER_LIT_EMISSIVE.clone(),
    emissiveMap: coverTex,
    emissiveIntensity: 0.48,
    roughness: 0.78,
    metalness: 0,
    clearcoat: 0.08,
    clearcoatRoughness: 0.44,
    transmission: 0,
    thickness: 0,
    transparent: true,
    alphaTest: 0,
    depthWrite: false,
    side: THREE.FrontSide,
  });
  frontMat.customProgramCacheKey = () => 'detail-cover-mist-etch-v3';
  frontMat.onBeforeCompile = (shader) => {
    shader.uniforms.uProgress = dissolveProgress;
    shader.uniforms.uTexelSize = { value: texelSize };
    shader.uniforms.uUnderlayMap = underlayMapUniform;
    shader.fragmentShader = shader.fragmentShader
      .replace(
        'void main() {',
        `uniform float uProgress;
uniform vec2 uTexelSize;
uniform sampler2D uUnderlayMap;

const vec2 coverWellMin = vec2(${COVER_PAD / COVER_CANVAS_W}, ${COVER_PAD / COVER_CANVAS_H});
const vec2 coverWellMax = vec2(1.0) - coverWellMin;

bool coverMistInWell(vec2 uv) {
  return all(greaterThanEqual(uv, coverWellMin)) && all(lessThanEqual(uv, coverWellMax));
}
float coverMistCellHash(float col, float row) {
  return fract(sin(dot(vec3(col + 1.0, row + 1.0, 317.0), vec3(127.1, 311.7, 74.7))) * 43758.5453123);
}
vec4 coverMistBlurSample(sampler2D tex, vec2 uv, vec2 stepUv) {
  vec2 uvMin = coverWellMin;
  vec2 uvMax = coverWellMax;
  vec4 acc = texture2D(tex, clamp(uv, uvMin, uvMax)) * 0.24;
  acc += (
    texture2D(tex, clamp(uv + vec2(stepUv.x, 0.0), uvMin, uvMax)) +
    texture2D(tex, clamp(uv - vec2(stepUv.x, 0.0), uvMin, uvMax)) +
    texture2D(tex, clamp(uv + vec2(0.0, stepUv.y), uvMin, uvMax)) +
    texture2D(tex, clamp(uv - vec2(0.0, stepUv.y), uvMin, uvMax))
  ) * 0.11;
  acc += (
    texture2D(tex, clamp(uv + vec2(stepUv.x, stepUv.y) * 0.78, uvMin, uvMax)) +
    texture2D(tex, clamp(uv + vec2(-stepUv.x, stepUv.y) * 0.78, uvMin, uvMax)) +
    texture2D(tex, clamp(uv + vec2(stepUv.x, -stepUv.y) * 0.78, uvMin, uvMax)) +
    texture2D(tex, clamp(uv + vec2(-stepUv.x, -stepUv.y) * 0.78, uvMin, uvMax))
  ) * 0.08;
  return acc;
}

void main() {
  float coverMistBloom = 1.0;
  float coverMistWeight = 1.0;
  vec2 coverMistStepUv = vec2(0.0);`,
      )
      .replace(
        '#include <map_fragment>',
        `#ifdef USE_MAP
  if (uProgress <= 0.0 || !coverMistInWell(vMapUv)) {
    diffuseColor *= texture2D(map, vMapUv);
  } else if (uProgress >= 1.0) {
    diffuseColor *= texture2D(uUnderlayMap, vMapUv);
  } else {
    // Each progress value describes the same image in either direction.
    float remaining = 1.0 - uProgress;
    float motionT = 1.0 - remaining * remaining;
    coverMistStepUv = uTexelSize * (motionT * 12.0);

    vec4 coverSample = coverMistBlurSample(map, vMapUv, coverMistStepUv);
    vec4 underlaySample = texture2D(uUnderlayMap, vMapUv);
    vec2 wellUv = (vMapUv - coverWellMin) / (coverWellMax - coverWellMin);
    float col = clamp(floor((wellUv.x + 0.08) / (1.16 / 28.0)), 0.0, 27.0);
    float row = clamp(floor((wellUv.y + 0.10) / (1.20 / 16.0)), 0.0, 15.0);
    float score = (col / 27.0) * 0.42 + (row / 15.0) * 0.24 +
      coverMistCellHash(col, row) * 0.34;
    float stratum = min(7.0, floor(score * 8.0));
    float center = (stratum + 0.5) / 8.0;
    float etched = smoothstep(center - 0.18, center + 0.18, uProgress * 1.36 - 0.18);
    coverMistBloom = 1.0 + sin(motionT * 3.14159265) * 0.15;
    coverMistWeight = (1.0 - etched) * min(remaining * 1.25, 1.0);
    vec3 coverRgb = min(vec3(1.0), coverSample.rgb * coverMistBloom);
    vec3 blendedRgb = mix(underlaySample.rgb, coverRgb, coverMistWeight);
    diffuseColor *= vec4(blendedRgb, underlaySample.a);
  }
#endif`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#ifdef USE_EMISSIVEMAP
  if (uProgress <= 0.0 || !coverMistInWell(vEmissiveMapUv)) {
    totalEmissiveRadiance *= texture2D(emissiveMap, vEmissiveMapUv).rgb;
  } else if (uProgress >= 1.0) {
    totalEmissiveRadiance *= texture2D(uUnderlayMap, vEmissiveMapUv).rgb;
  } else {
    vec3 underlayEmissive = texture2D(uUnderlayMap, vEmissiveMapUv).rgb;
    vec3 coverEmissive = min(
      vec3(1.0),
      coverMistBlurSample(emissiveMap, vEmissiveMapUv, coverMistStepUv).rgb * coverMistBloom
    );
    totalEmissiveRadiance *= mix(underlayEmissive, coverEmissive, coverMistWeight);
  }
#endif`,
      );
  };
  const frontMesh = new THREE.Mesh(coverGeom, frontMat);
  frontMesh.renderOrder = 4;
  frontMesh.castShadow = false;
  frontMesh.receiveShadow = false;
  frontMesh.userData.coverDissolveProgress = dissolveProgress;

  const backMat = new THREE.MeshPhysicalMaterial({
    color: '#ebe6dc',
    map: backTex,
    emissive: '#f2ede3',
    emissiveIntensity: 0.48,
    roughness: 0.92,
    metalness: 0,
    clearcoat: 0,
    clearcoatRoughness: 0,
    transmission: 0,
    thickness: 0,
    transparent: true,
    alphaTest: 0,
    depthWrite: false,
    side: THREE.BackSide,
  });
  const backMesh = new THREE.Mesh(coverGeom, backMat);
  backMesh.renderOrder = 3;
  backMesh.castShadow = false;
  backMesh.receiveShadow = false;

  group.add(shadowMesh, frontMesh, backMesh);
  return {
    group,
    coverTex,
    underlayTex,
    backTex,
    shadowTex,
    frontMat,
    backMat,
    shadowMat,
  };
}

export function buildHoverStickerMesh(shadowTex: THREE.CanvasTexture) {
  const group = new THREE.Group();
  group.name = 'HoverDieCutSticker';
  group.visible = false;

  const shadowGeom = new THREE.PlaneGeometry(STICKER_SHADOW_W, STICKER_SHADOW_H);
  const shadowMat = new THREE.MeshBasicMaterial({
    map: shadowTex,
    color: 0xffffff,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    opacity: 0,
    fog: true,
  });
  const shadowMesh = new THREE.Mesh(shadowGeom, shadowMat);
  shadowMesh.position.z = STICKER_CONTACT_SHADOW_LOCAL_Z;
  shadowMesh.renderOrder = 2;
  shadowMesh.castShadow = false;
  shadowMesh.receiveShadow = false;

  const stickerGeom = new THREE.PlaneGeometry(STICKER_W, STICKER_H, 16, 8);
  const basePos = new Float32Array(
    (stickerGeom.attributes.position as THREE.BufferAttribute).array as Float32Array,
  );
  deformStickerGeometry(stickerGeom, basePos, [0, 0.1, 0, 0]);

  const frontMat = new THREE.MeshPhysicalMaterial({
    color: '#ebe7df',
    emissive: '#f7f4ec',
    emissiveIntensity: 0.25,
    roughness: 0.72,
    metalness: 0,
    clearcoat: 0.08,
    clearcoatRoughness: 0.45,
    transmission: 0,
    thickness: 0,
    transparent: true,
    alphaTest: 0,
    depthTest: true,
    depthWrite: false,
    side: THREE.FrontSide,
  });
  const frontMesh = new THREE.Mesh(stickerGeom, frontMat);
  frontMesh.renderOrder = 4;
  frontMesh.castShadow = false;
  frontMesh.receiveShadow = false;

  group.add(shadowMesh, frontMesh);
  return { group, frontMat, shadowMat };
}

export function createMistEtchMaterial(
  texture: THREE.CanvasTexture,
  seed: number,
): {
  material: THREE.MeshBasicMaterial;
  uniforms: MistDissolveShaderUniforms;
} {
  const uniforms: MistDissolveShaderUniforms = {
    uProgress: { value: 1 },
    uHiding: { value: 0 },
    uActive: { value: 0 },
    uModeSwitch: { value: 0 },
    uSeed: { value: seed },
    uTexelSize: {
      value: new THREE.Vector2(1 / TOGGLE_CANVAS_W, 1 / TOGGLE_CANVAS_H),
    },
  };
  const material = new THREE.MeshBasicMaterial({
    map: texture,
    color: DETAIL_TOGGLE_INK_COLOR.clone(),
    transparent: true,
    opacity: 1,
    depthTest: true,
    depthWrite: false,
    side: THREE.FrontSide,
    fog: true,
  });
  material.customProgramCacheKey = () => 'detail-toggle-mist-etch-v2';
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uProgress = uniforms.uProgress;
    shader.uniforms.uHiding = uniforms.uHiding;
    shader.uniforms.uActive = uniforms.uActive;
    shader.uniforms.uModeSwitch = uniforms.uModeSwitch;
    shader.uniforms.uSeed = uniforms.uSeed;
    shader.uniforms.uTexelSize = uniforms.uTexelSize;
    shader.fragmentShader = shader.fragmentShader
      .replace(
        'void main() {',
        `uniform float uProgress;
uniform float uHiding;
uniform float uActive;
uniform float uModeSwitch;
uniform float uSeed;
uniform vec2 uTexelSize;

float mistEaseOutQuad(float t) {
  float inv = 1.0 - t;
  return 1.0 - inv * inv;
}
float mistEaseOutCubic(float t) {
  float inv = 1.0 - t;
  return 1.0 - inv * inv * inv;
}
float mistCellHash(float col, float row, float seed) {
  return fract(sin(dot(vec3(col + 1.0, row + 1.0, seed), vec3(127.1, 311.7, 74.7))) * 43758.5453123);
}

void main() {`,
      )
      .replace(
        '#include <map_fragment>',
        `#ifdef USE_MAP
  if (uActive < 0.5) {
    diffuseColor.a *= texture2D(map, vMapUv).a;
  } else {
    float localT = clamp(uProgress, 0.0, 1.0);
    float motionT = uHiding > 0.5 ? mistEaseOutQuad(localT) : mistEaseOutCubic(localT);
    float blurMax = uModeSwitch > 0.5 ? (uHiding > 0.5 ? 5.0 : 4.8) : (uHiding > 0.5 ? 6.5 : 5.5);
    float blurPx = (uHiding > 0.5 ? motionT : (1.0 - motionT)) * blurMax * 1.8;
    vec2 stepUv = uTexelSize * blurPx;
    float blurAlpha =
      texture2D(map, vMapUv).a * 0.24 +
      (
        texture2D(map, vMapUv + vec2(stepUv.x, 0.0)).a +
        texture2D(map, vMapUv - vec2(stepUv.x, 0.0)).a +
        texture2D(map, vMapUv + vec2(0.0, stepUv.y)).a +
        texture2D(map, vMapUv - vec2(0.0, stepUv.y)).a
      ) * 0.11 +
      (
        texture2D(map, vMapUv + vec2(stepUv.x, stepUv.y) * 0.78).a +
        texture2D(map, vMapUv + vec2(-stepUv.x, stepUv.y) * 0.78).a +
        texture2D(map, vMapUv + vec2(stepUv.x, -stepUv.y) * 0.78).a +
        texture2D(map, vMapUv + vec2(-stepUv.x, -stepUv.y) * 0.78).a
      ) * 0.08;

    float uText = clamp((vMapUv.x - 0.52) / 0.44, 0.0, 1.0);
    float vText = clamp((vMapUv.y - 0.28) / 0.44, 0.0, 1.0);
    float col = clamp(floor((uText - (-0.18)) / (1.36 / 10.0)), 0.0, 9.0);
    float row = clamp(floor((vText - (-0.28)) / (1.56 / 4.0)), 0.0, 3.0);
    float nx = col / 9.0;
    float ny = row / 3.0;
    float score = nx * 0.45 + ny * 0.15 + mistCellHash(col, row, uSeed) * 0.40;
    float stratum = min(7.0, floor(score * 8.0));
    float center = (stratum + 0.5) / 8.0;
    float mapped = localT * 1.36 - 0.18;
    float rev = smoothstep(center - 0.18, center + 0.18, mapped);
    float maskAlpha = uHiding > 0.5 ? (1.0 - rev) : rev;

    float bloomPeak = uModeSwitch > 0.5 ? (uHiding > 0.5 ? 0.10 : 0.13) : (uHiding > 0.5 ? 0.14 : 0.18);
    float bloom = 1.0 + sin(motionT * 3.14159265) * bloomPeak;
    float alphaFade = uHiding > 0.5 ? clamp((1.0 - localT) * 1.25, 0.0, 1.0) : clamp(localT * 1.35, 0.0, 1.0);
    diffuseColor.rgb = min(vec3(1.0), diffuseColor.rgb * bloom);
    diffuseColor.a *= blurAlpha * maskAlpha * alphaFade;
  }
#endif`,
      );
  };
  return { material, uniforms };
}

export function buildDetailToggleMesh(
  inCanvas: HTMLCanvasElement,
  outCanvas: HTMLCanvasElement,
  anisotropy: number,
) {
  inCanvas.width = TOGGLE_CANVAS_W;
  inCanvas.height = TOGGLE_CANVAS_H;
  outCanvas.width = TOGGLE_CANVAS_W;
  outCanvas.height = TOGGLE_CANVAS_H;

  const inTexture = createDetailSurfaceTexture(inCanvas);
  inTexture.colorSpace = THREE.NoColorSpace;
  inTexture.minFilter = THREE.LinearMipmapLinearFilter;
  inTexture.magFilter = THREE.LinearFilter;
  inTexture.generateMipmaps = true;
  inTexture.anisotropy = anisotropy;

  const outTexture = createDetailSurfaceTexture(outCanvas);
  outTexture.colorSpace = THREE.NoColorSpace;
  outTexture.minFilter = THREE.LinearMipmapLinearFilter;
  outTexture.magFilter = THREE.LinearFilter;
  outTexture.generateMipmaps = true;
  outTexture.anisotropy = anisotropy;

  const geom = new THREE.PlaneGeometry(TOGGLE_PLANE_W, TOGGLE_PLANE_H);
  const outSetup = createMistEtchMaterial(outTexture, 293);
  const outMesh = new THREE.Mesh(geom, outSetup.material);
  outMesh.renderOrder = 1;
  outMesh.castShadow = false;
  outMesh.receiveShadow = false;
  outMesh.visible = false;
  outMesh.userData.mistDissolve = outSetup.uniforms;

  const inSetup = createMistEtchMaterial(inTexture, 263);
  const inMesh = new THREE.Mesh(geom, inSetup.material);
  inMesh.renderOrder = 1;
  inMesh.castShadow = false;
  inMesh.receiveShadow = false;
  inMesh.visible = false;
  inMesh.userData.mistDissolve = inSetup.uniforms;

  const group = new THREE.Group();
  group.name = 'DetailToggleTrigger';
  group.visible = false;
  group.add(outMesh, inMesh);

  return {
    group,
    inTexture,
    outTexture,
    inMesh,
    outMesh,
    inUniforms: inSetup.uniforms,
    outUniforms: outSetup.uniforms,
  };
}
