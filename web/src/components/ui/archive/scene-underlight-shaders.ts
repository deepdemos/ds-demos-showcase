import * as THREE from 'three';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import { applyOverviewLook, installOverviewSealFill } from './archive-overview-look';
import { surfaceName, surfaceRole, type SurfaceRole } from './archive-surfaces';
import { MAX_OVERVIEW_SLOT_LIGHTS } from './archive-slot-underlight';
import { COLUMN_SPACING, ROW_SPACING } from './archive-loop';
import {
  glslFloat,
  UNDERLIGHT_ACTIVE_STRENGTH,
  UNDERLIGHT_BASE_STRENGTH,
  UNDERLIGHT_END_STRENGTH,
  UNDERLIGHT_LATERAL_STRENGTH,
  UNDERLIGHT_REFLECTION_STRENGTH,
  UNDERLIGHT_SLOT_STRENGTH,
  UNSELECTED_OVERVIEW_BASE_GAIN,
  type OverviewSlotLightUniforms,
} from './scene-fields';
import { HOVER_BADGE_HEIGHT, OVERVIEW_BADGE_HEIGHT } from './scene-card-painting';

let rectAreaLightsInitialized = false;
export function ensureRectAreaLightSupport() {
  if (rectAreaLightsInitialized) return;
  RectAreaLightUniformsLib.init();
  rectAreaLightsInitialized = true;
}

export interface OverviewFloorLightUniforms {
  arrayBottomLight: { value: number };
  overviewTrackOffset: { value: THREE.Vector2 };
  overviewSlotLightGain: { value: number };
  overviewSlotLightsUniform: { value: THREE.Vector3[] };
}

export interface OverviewUnderlightContext {
  overviewBottomLight: { value: number };
  arrayBottomLight: { value: number };
  overviewSelectedSlotProximity: { value: number };
  overviewSlotLightGain: { value: number };
  hoverBadgeInstance: { value: number };
  hoverBadgeUniform: { value: THREE.Texture | undefined };
  overviewBadgeUniform: { value: THREE.Texture | undefined };
  overviewBadgeHeadingEdge: { value: number };
  overviewBadgeHeightFraction: { value: number };
}

/** Draw fixed low strips plus the gliding active slot light on the
 *  shared floor material using the continuous bar coordinates. */
export function installOverviewFloorLight(
  material: THREE.MeshStandardMaterial,
  uniforms: OverviewFloorLightUniforms,
) {
  const before = material.onBeforeCompile;
  const cache = material.customProgramCacheKey.bind(material);
  material.onBeforeCompile = (shader, renderer) => {
    before.call(material, shader, renderer);
    shader.uniforms.archiveBottomLight = uniforms.arrayBottomLight;
    shader.uniforms.archiveTrackOffset = uniforms.overviewTrackOffset;
    shader.uniforms.archiveSlotLightGain = uniforms.overviewSlotLightGain;
    shader.uniforms.archiveSlotLights = uniforms.overviewSlotLightsUniform;
    shader.vertexShader =
      'varying vec3 vArchiveFloorWorldPosition;\n' +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\n' +
          'vArchiveFloorWorldPosition = (modelMatrix * vec4(transformed, 1.0)).xyz;',
      );
    shader.fragmentShader =
      'uniform float archiveBottomLight;\n' +
      'uniform vec2 archiveTrackOffset;\n' +
      'uniform float archiveSlotLightGain;\n' +
      `uniform vec3 archiveSlotLights[${MAX_OVERVIEW_SLOT_LIGHTS}];\n` +
      'varying vec3 vArchiveFloorWorldPosition;\n' +
      shader.fragmentShader;
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <lights_fragment_end>',
      '#include <lights_fragment_end>\n' +
        'float archiveLaneLocal = vArchiveFloorWorldPosition.x + archiveTrackOffset.x;\n' +
        `float archiveLaneIndex = floor(archiveLaneLocal / ${glslFloat(COLUMN_SPACING)} + 0.5);\n` +
        `float archiveLaneDistance = abs(archiveLaneLocal - archiveLaneIndex * ${glslFloat(COLUMN_SPACING)});\n` +
        'float archiveRowLocal = vArchiveFloorWorldPosition.z - archiveTrackOffset.y;\n' +
        `float archiveRowIndex = floor(archiveRowLocal / ${glslFloat(ROW_SPACING)});\n` +
        `float archiveRowDistance = abs(archiveRowLocal - (archiveRowIndex + 0.5) * ${glslFloat(ROW_SPACING)});\n` +
        'float archiveLaneAA = max(fwidth(archiveLaneLocal), 0.0005);\n' +
        'float archiveRowAA = max(fwidth(archiveRowLocal), 0.0005);\n' +
        'float archiveSlotX = 1.0 - smoothstep(2.08 - archiveLaneAA, 2.28 + archiveLaneAA, archiveLaneDistance);\n' +
        'float archiveSlotZ = 1.0 - smoothstep(0.055 - archiveRowAA, 0.12 + archiveRowAA, archiveRowDistance);\n' +
        'float archiveSlotGlow = archiveSlotX * archiveSlotZ;\n' +
        'float archiveActiveGlow = 0.0;\n' +
        `for (int archiveLightIndex = 0; archiveLightIndex < ${MAX_OVERVIEW_SLOT_LIGHTS}; archiveLightIndex++) {\n` +
        '  vec3 archiveLight = archiveSlotLights[archiveLightIndex];\n' +
        '  if (archiveLight.z <= 0.0001) continue;\n' +
        `  float archiveLightLane = (archiveLight.x - 2.0) * ${glslFloat(COLUMN_SPACING)};\n` +
        `  float archiveLightRow = (archiveLight.y - 15.5) * ${glslFloat(ROW_SPACING)};\n` +
        '  float archiveLightX = abs(archiveLaneLocal - archiveLightLane);\n' +
        '  float archiveLightZ = abs(archiveRowLocal - archiveLightRow);\n' +
        '  float archiveCoreX = 1.0 - smoothstep(2.12 - archiveLaneAA, 2.24 + archiveLaneAA, archiveLightX);\n' +
        '  float archiveCoreZ = 1.0 - smoothstep(0.045, 0.075, archiveLightZ);\n' +
        '  float archiveHaloX = 1.0 - smoothstep(2.24, 2.55, archiveLightX);\n' +
        '  float archiveHaloZ = 1.0 - smoothstep(0.075, 0.28, archiveLightZ);\n' +
        '  archiveActiveGlow += archiveLight.z * (\n' +
        '    archiveCoreX * archiveCoreZ * 0.16 +\n' +
        '    archiveHaloX * archiveHaloZ * 0.025\n' +
        '  );\n' +
        '}\n' +
        'vec3 archiveSlotColor = vec3(1.0, 0.84, 0.65);\n' +
        'totalEmissiveRadiance += archiveSlotColor * archiveBottomLight *\n' +
        '  (archiveSlotGlow * 0.025 + archiveSlotLightGain * archiveActiveGlow);',
    );
  };
  material.customProgramCacheKey = () => `${cache()}-archive-floor-underlight`;
  material.needsUpdate = true;
}

/** A low strip remains in every slot. Each slot's underlight values arrive
 *  through an instance attribute or per-card uniform, modulated as the
 *  selection light bar glides across the array. */
export function installOverviewUnderlight(
  material: THREE.MeshStandardMaterial,
  role: SurfaceRole,
  mode: 'selected' | 'neighbor',
  ctx: OverviewUnderlightContext,
  instanced = false,
): OverviewSlotLightUniforms | undefined {
  const bottomLight = mode === 'selected' ? ctx.overviewBottomLight : ctx.arrayBottomLight;
  const slotProximity = mode === 'selected' ? ctx.overviewSelectedSlotProximity : undefined;
  if (role === 'seal') {
    installOverviewSealFill(material, bottomLight, !instanced);
    return undefined;
  }
  const flag = mode === 'selected' ? 'archiveSelectedUnderlight' : 'archiveNeighborUnderlight';
  if (material.userData[flag]) {
    return material.userData.archiveSlotLightValues as OverviewSlotLightUniforms | undefined;
  }
  material.userData[flag] = true;
  const before = material.onBeforeCompile;
  const cache = material.customProgramCacheKey.bind(material);
  const badgeSurface = surfaceName(material.name) === 'REF_Glass';
  const hoverBadge =
    badgeSurface && instanced
      ? {
          instance: ctx.hoverBadgeInstance,
          heightFraction: HOVER_BADGE_HEIGHT / OVERVIEW_BADGE_HEIGHT,
        }
      : undefined;
  const badge = hoverBadge
    ? ctx.hoverBadgeUniform
    : badgeSurface && mode === 'selected'
      ? ctx.overviewBadgeUniform
      : undefined;
  const slotStrength = UNDERLIGHT_SLOT_STRENGTH[role] ?? 0.012;
  const baseStrength = UNDERLIGHT_BASE_STRENGTH + slotStrength;
  const activeStrength = UNDERLIGHT_ACTIVE_STRENGTH[role] ?? 0.06;
  const endStrength = UNDERLIGHT_END_STRENGTH[role] ?? 0;
  const reflectionStrength = UNDERLIGHT_REFLECTION_STRENGTH[role] ?? 0;
  const lateralStrength = UNDERLIGHT_LATERAL_STRENGTH[role] ?? 0;
  const activeOuterX = role === 'acrylic' || role === 'glass' || role === 'frame' ? 2.46 : 2.36;
  const activeHeight =
    role === 'acrylic'
      ? '(1.0 - archiveLocalY > 0.0001 ? pow(max(1.0 - archiveLocalY, 0.0001), 0.88) : 0.0) *\n' +
        '  (0.82 + 0.18 * (1.0 - smoothstep(0.04, 0.35, archiveLocalY)))'
      : role === 'glass' || role === 'frame'
        ? '(1.0 - archiveLocalY > 0.0001 ? pow(max(1.0 - archiveLocalY, 0.0001), 1.15) : 0.0) *\n' +
          '  (0.82 + 0.18 * (1.0 - smoothstep(0.04, 0.35, archiveLocalY)))'
        : '0.16 + 0.84 * exp(-archiveLocalY * 1.55)';
  const endZoneStart = role === 'glass' ? 2.26 : role === 'acrylic' ? 2.24 : 2.28;
  const endZoneEnd = role === 'glass' ? 2.38 : role === 'acrylic' ? 2.45 : 2.46;
  const endHeight =
    role === 'glass'
      ? '(0.85 + 0.15 * archiveBottomLip) * (1.0 - smoothstep(0.55, 0.82, archiveLocalY))'
      : role === 'acrylic' || role === 'frame' || role === 'engrave' || role === 'shell'
        ? '(0.85 + 0.15 * archiveBottomLip) * (1.0 - smoothstep(0.56, 0.84, archiveLocalY))'
        : '0.0';
  const reflectionZoneStart =
    role === 'glass' || role === 'shell' || role === 'card'
      ? 2.26
      : role === 'acrylic'
        ? 2.2
        : 2.22;
  const reflectionZoneEnd =
    role === 'glass' || role === 'shell' || role === 'card'
      ? 2.38
      : role === 'acrylic'
        ? 2.46
        : 2.44;
  const slotLight = instanced
    ? undefined
    : ({
        direct:
          material.userData.archiveSlotLight ?? (material.userData.archiveSlotLight = { value: 0 }),
        reflection:
          material.userData.archiveSlotReflection ??
          (material.userData.archiveSlotReflection = { value: 0 }),
        lateral:
          material.userData.archiveSlotLateral ??
          (material.userData.archiveSlotLateral = { value: 0 }),
        topRail:
          material.userData.archiveSlotTopRail ??
          (material.userData.archiveSlotTopRail = { value: 0 }),
      } as OverviewSlotLightUniforms);
  if (slotLight) material.userData.archiveSlotLightValues = slotLight;
  const slotInput = instanced
    ? 'attribute float archiveSlotLight;\n' +
      'attribute float archiveSlotReflection;\n' +
      'attribute float archiveSlotLateral;\n' +
      'attribute float archiveSlotTopRail;\n'
    : 'uniform float archiveSlotLight;\n' +
      'uniform float archiveSlotReflection;\n' +
      'uniform float archiveSlotLateral;\n' +
      'uniform float archiveSlotTopRail;\n';
  material.onBeforeCompile = (shader, renderer) => {
    before.call(material, shader, renderer);
    shader.uniforms.archiveBottomLight = bottomLight;
    shader.uniforms.archiveSlotLightGain = ctx.overviewSlotLightGain;
    if (slotProximity) {
      shader.uniforms.archiveSlotProximity = slotProximity;
    }
    if (slotLight) {
      shader.uniforms.archiveSlotLight = slotLight.direct;
      shader.uniforms.archiveSlotReflection = slotLight.reflection;
      shader.uniforms.archiveSlotLateral = slotLight.lateral;
      shader.uniforms.archiveSlotTopRail = slotLight.topRail;
    }
    shader.vertexShader =
      slotInput +
      'varying float vArchiveSlotLight;\n' +
      'varying float vArchiveSlotReflection;\n' +
      'varying float vArchiveSlotLateral;\n' +
      'varying float vArchiveSlotTopRail;\n' +
      'varying float vArchiveUnderlightLocalX;\n' +
      'varying vec3 vArchiveUnderlightLocalNormal;\n' +
      'varying float vArchiveUnderlightHeight;\n' +
      shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      '#include <begin_vertex>\n' +
        'vArchiveSlotLight = archiveSlotLight;\n' +
        'vArchiveSlotReflection = archiveSlotReflection;\n' +
        'vArchiveSlotLateral = archiveSlotLateral;\n' +
        'vArchiveSlotTopRail = archiveSlotTopRail;\n' +
        'vArchiveUnderlightLocalX = position.x;\n' +
        'vArchiveUnderlightLocalNormal = normal;\n' +
        'vArchiveUnderlightHeight = max(position.y, 0.0) / 3.7;',
    );
    shader.fragmentShader =
      'uniform float archiveBottomLight;\n' +
      'uniform float archiveSlotLightGain;\n' +
      (slotProximity ? 'uniform float archiveSlotProximity;\n' : '') +
      'varying float vArchiveSlotLight;\n' +
      'varying float vArchiveSlotReflection;\n' +
      'varying float vArchiveSlotLateral;\n' +
      'varying float vArchiveSlotTopRail;\n' +
      'varying float vArchiveUnderlightLocalX;\n' +
      'varying vec3 vArchiveUnderlightLocalNormal;\n' +
      'varying float vArchiveUnderlightHeight;\n' +
      shader.fragmentShader;
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <lights_fragment_end>',
      '#include <lights_fragment_end>\n' +
        'float archiveUnselectedBase = archiveBottomLight *\n' +
        '  (1.0 - clamp(max(vArchiveSlotLight, vArchiveSlotTopRail), 0.0, 1.0));\n' +
        `float archiveUnselectedGain = mix(1.0, ${glslFloat(UNSELECTED_OVERVIEW_BASE_GAIN)}, archiveUnselectedBase);\n` +
        'reflectedLight.indirectDiffuse *= archiveUnselectedGain;\n' +
        'reflectedLight.indirectSpecular *= archiveUnselectedGain;\n' +
        'float archiveLocalY = max(vArchiveUnderlightHeight, 0.0);\n' +
        'vec3 archiveWorldNormal = inverseTransformDirection(normal, viewMatrix);\n' +
        'vec3 archiveLocalNormal = normalize(vArchiveUnderlightLocalNormal);\n' +
        'float archiveVerticalFace = 0.62 + 0.38 * smoothstep(0.12, 0.88, 1.0 - abs(archiveWorldNormal.y));\n' +
        'float archiveBottomX = 1.0 - smoothstep(2.08, 2.34, abs(vArchiveUnderlightLocalX));\n' +
        `float archiveActiveX = 1.0 - smoothstep(2.08, ${glslFloat(activeOuterX)}, abs(vArchiveUnderlightLocalX));\n` +
        'float archiveBottomLip = 1.0 - smoothstep(0.035, 0.19, archiveLocalY);\n' +
        'float archiveSlotStrip = archiveBottomX * archiveVerticalFace;\n' +
        'float archiveActiveStrip = archiveActiveX * archiveVerticalFace;\n' +
        'float archiveDefaultHeight = 0.22 + 0.78 * (1.0 - smoothstep(0.06, 0.72, archiveLocalY));\n' +
        `float archiveActiveHeight = ${activeHeight};\n` +
        'float archiveDefaultGlow = archiveSlotStrip * archiveDefaultHeight * (\n' +
        '  0.28 + 0.72 * archiveBottomLip\n' +
        ');\n' +
        'float archiveActiveGlow = archiveActiveStrip * archiveActiveHeight * vArchiveSlotLight;\n' +
        'float archiveLeftEndBias = mix(0.08, 1.0, smoothstep(-0.35, 0.35, -vArchiveUnderlightLocalX));\n' +
        `float archiveEndZone = archiveLeftEndBias * smoothstep(${glslFloat(endZoneStart)}, ${glslFloat(endZoneEnd)}, abs(vArchiveUnderlightLocalX));\n` +
        'float archiveEndSide = smoothstep(0.32, 0.88, abs(archiveLocalNormal.x));\n' +
        'float archiveEndRim = smoothstep(0.62, 0.94, abs(archiveLocalNormal.z));\n' +
        'float archiveEndHorizontal = smoothstep(0.70, 0.95, abs(archiveLocalNormal.y));\n' +
        'float archiveEndCoupling = archiveEndZone * max(\n' +
        '  archiveEndSide,\n' +
        '  max(archiveEndRim * 0.86, archiveEndHorizontal * 0.58)\n' +
        ');\n' +
        `float archiveEndHeight = ${endHeight};\n` +
        'float archiveEndGlow = archiveEndCoupling * archiveEndHeight * vArchiveSlotLight;\n' +
        `float archiveReflectionX = archiveLeftEndBias * smoothstep(${glslFloat(reflectionZoneStart)}, ${glslFloat(reflectionZoneEnd)}, abs(vArchiveUnderlightLocalX));\n` +
        'float archiveReflectionCoupling = archiveReflectionX * max(\n' +
        '  archiveEndSide,\n' +
        '  max(archiveEndRim * 0.32, archiveEndHorizontal * 0.22)\n' +
        ');\n' +
        'float archiveReflectionHeight =\n' +
        '  (0.36 + 0.64 * (1.0 - archiveLocalY > 0.0001 ? pow(max(1.0 - archiveLocalY, 0.0001), 1.05) : 0.0)) *\n' +
        '  (1.0 - smoothstep(0.84, 0.99, archiveLocalY));\n' +
        'float archiveReflectionGlow = archiveReflectionCoupling *\n' +
        '  archiveReflectionHeight * vArchiveSlotReflection;\n' +
        'float archiveLateralAmount = smoothstep(\n' +
        '  0.04, 0.22, abs(vArchiveSlotLateral)\n' +
        ');\n' +
        'float archiveLateralLocalX = vArchiveSlotLateral >= 0.0\n' +
        '  ? vArchiveUnderlightLocalX\n' +
        '  : -vArchiveUnderlightLocalX;\n' +
        'float archiveLateralSide = smoothstep(0.82, 2.46, archiveLateralLocalX);\n' +
        'float archiveLateralSurface = max(\n' +
        '  archiveEndSide,\n' +
        '  max(archiveEndRim * 0.90, archiveEndHorizontal * 0.82)\n' +
        ');\n' +
        'float archiveLateralVerticalHeight =\n' +
        '  (0.58 + 0.42 * (1.0 - smoothstep(0.10, 0.72, archiveLocalY))) *\n' +
        '  (1.0 - smoothstep(0.82, 1.0, archiveLocalY));\n' +
        'float archiveLateralTopHeight =\n' +
        '  0.54 + 0.46 * (1.0 - smoothstep(0.12, 0.92, archiveLocalY));\n' +
        'float archiveLateralHeight = mix(\n' +
        '  archiveLateralVerticalHeight,\n' +
        '  archiveLateralTopHeight,\n' +
        '  archiveEndHorizontal\n' +
        ');\n' +
        'float archiveLateralGlow = archiveLateralSide *\n' +
        '  archiveLateralSurface * archiveLateralHeight * archiveLateralAmount;\n' +
        'vec3 archiveWarmWhite = vec3(1.0, 0.84, 0.66);\n' +
        'vec3 archiveActiveWarmWhite = vec3(1.0, 0.68, 0.34);\n' +
        'vec3 archiveReflectionWhite = vec3(1.0, 0.76, 0.56);\n' +
        'vec3 archiveLateralWhite = vec3(1.0, 0.70, 0.38);\n' +
        (slotProximity
          ? `totalEmissiveRadiance += archiveWarmWhite * archiveBottomLight * archiveSlotProximity * archiveDefaultGlow * ${glslFloat(baseStrength)};\n` +
            `totalEmissiveRadiance += archiveActiveWarmWhite * archiveBottomLight * archiveSlotProximity * archiveSlotLightGain * archiveActiveGlow * ${glslFloat(activeStrength * 0.75)};\n` +
            `totalEmissiveRadiance += archiveActiveWarmWhite * archiveBottomLight * archiveSlotProximity * archiveSlotLightGain * archiveEndGlow * ${glslFloat(endStrength * 0.65)};\n` +
            `totalEmissiveRadiance += archiveReflectionWhite * archiveBottomLight * archiveSlotProximity * archiveSlotLightGain * archiveReflectionGlow * ${glslFloat(reflectionStrength * 0.3)};\n` +
            `totalEmissiveRadiance += archiveLateralWhite * archiveBottomLight * archiveSlotProximity * archiveSlotLightGain * archiveLateralGlow * ${glslFloat(lateralStrength)};`
          : `totalEmissiveRadiance += archiveWarmWhite * archiveBottomLight * archiveDefaultGlow * ${glslFloat(baseStrength)};\n` +
            `totalEmissiveRadiance += archiveActiveWarmWhite * archiveBottomLight * archiveSlotLightGain * archiveActiveGlow * ${glslFloat(activeStrength * 0.75)};\n` +
            `totalEmissiveRadiance += archiveActiveWarmWhite * archiveBottomLight * archiveSlotLightGain * archiveEndGlow * ${glslFloat(endStrength * 0.65)};\n` +
            `totalEmissiveRadiance += archiveReflectionWhite * archiveBottomLight * archiveSlotLightGain * archiveReflectionGlow * ${glslFloat(reflectionStrength * 0.3)};\n` +
            `totalEmissiveRadiance += archiveLateralWhite * archiveBottomLight * archiveSlotLightGain * archiveLateralGlow * ${glslFloat(lateralStrength)};`),
    );
    applyOverviewLook(
      shader,
      role,
      badge,
      hoverBadge,
      badge === ctx.overviewBadgeUniform ? ctx.overviewBadgeHeadingEdge : undefined,
      badge === ctx.overviewBadgeUniform ? ctx.overviewBadgeHeightFraction : undefined,
      slotProximity,
    );
  };
  material.customProgramCacheKey = () =>
    `${cache()}-archive-underlight-${mode}-${role}-${instanced}-${Boolean(badge)}`;
  material.needsUpdate = true;
  return slotLight;
}

export function applyOverviewUnderlight(
  group: THREE.Group,
  mode: 'selected' | 'neighbor',
  ctx: OverviewUnderlightContext,
) {
  group.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    const role = surfaceRole(child.userData.surface as string);
    if (
      mode === 'selected' &&
      role !== 'glass' &&
      role !== 'acrylic' &&
      role !== 'frame' &&
      role !== 'shell' &&
      role !== 'card' &&
      role !== 'edge' &&
      role !== 'seal' &&
      role !== 'engrave'
    )
      return;
    const material = child.material;
    if (!(material instanceof THREE.MeshStandardMaterial)) return;
    const slotLight = installOverviewUnderlight(material, role, mode, ctx);
    if (slotLight) child.userData.slotLight = slotLight;
  });
}

export function setGroupSlotLight(
  group: THREE.Group,
  direct: number,
  reflection: number,
  lateral: number,
  topRail: number,
) {
  group.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    const slotLight = child.userData.slotLight as OverviewSlotLightUniforms | undefined;
    if (!slotLight) return;
    slotLight.direct.value = direct;
    slotLight.reflection.value = reflection;
    slotLight.lateral.value = lateral;
    slotLight.topRail.value = topRail;
  });
}
