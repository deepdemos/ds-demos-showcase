import * as THREE from 'three';
import type { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import type { RenderState } from './render-state';
import type { MistDissolveShaderUniforms, OverviewSlotLightUniforms } from './scene-fields';

export interface SceneRenderPassInput {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  composer: EffectComposer;
  superPerformance: boolean;
  fog: THREE.Fog;
  studioSkyLight: THREE.Light;
  overviewTrackOffset: { value: THREE.Vector2 };
  overviewSlotLightGain: { value: number };
  overviewSelectedSlotProximity: { value: number };
  overviewAreaLight: THREE.RectAreaLight;
  overviewSlotLightsUniform: { value: THREE.Vector3[] };
  overviewBadgeUniform: { value: THREE.Texture | undefined };
  overviewBadgeHeightFraction: { value: number };
  overviewBadgeHeadingEdge: { value: number };
  hoverBadgeInstance: { value: number };
  hoverBadgeUniform: { value: THREE.Texture | undefined };
  light: THREE.SpotLight;
  fillLight: THREE.DirectionalLight;
  bokehEnabled: boolean;
  bokehFocus: number;
  bokehAperture: number;
  introElapsed: number;
  rearrangeElapsed: number;
  rearrangeReleaseAge: number;
  slotLightAttribute: THREE.InstancedBufferAttribute | undefined;
  neighborLightAttribute: THREE.InstancedBufferAttribute | undefined;
  lateralLightAttribute: THREE.InstancedBufferAttribute | undefined;
  topRailLightAttribute: THREE.InstancedBufferAttribute | undefined;
  renderState: RenderState;
  shadowState: RenderState;
  shadowStale: boolean;
  shadowTick: number;
  matricesChanged: boolean;
  throttleShadow: boolean;
}

export interface SceneRenderPassResult {
  rendered: boolean;
  shadowStale: boolean;
  shadowTick: number;
}

/**
 * Evaluate exact render-state reuse and, when dirty, refresh shadows (with
 * throttling during ambient/fast motion) and render the frame.
 */
export function executeSceneRenderPass(input: SceneRenderPassInput): SceneRenderPassResult {
  const {
    scene,
    camera,
    renderer,
    composer,
    superPerformance,
    fog,
    renderState: state,
    shadowState: shadow,
    light,
    fillLight,
    matricesChanged,
    throttleShadow,
  } = input;
  let { shadowStale, shadowTick } = input;

  renderer.info.reset();
  scene.updateMatrixWorld();

  if (matricesChanged) {
    state.invalidate();
  } else {
    state.begin();
    state.add(
      input.overviewBadgeUniform.value?.uuid ?? '',
      input.overviewBadgeUniform.value?.version ?? 0,
      input.hoverBadgeInstance.value,
      input.hoverBadgeUniform.value?.uuid ?? '',
      input.hoverBadgeUniform.value?.version ?? 0,
      Number(shadowStale),
      Number(input.bokehEnabled),
    );
    state.float(input.overviewBadgeHeightFraction.value);
    state.float(input.overviewBadgeHeadingEdge.value);
    state.floatArray(camera.projectionMatrix.elements);
    state.floatArray(camera.matrixWorldInverse.elements);
    state.vec3(camera.position);
    state.floats(
      fog.near,
      fog.far,
      input.studioSkyLight.intensity,
      scene.environmentIntensity,
      input.overviewTrackOffset.value.x,
      input.overviewTrackOffset.value.y,
      input.overviewSlotLightGain.value,
      input.overviewSelectedSlotProximity.value,
      input.overviewAreaLight.intensity,
      input.introElapsed,
      input.rearrangeElapsed,
      input.rearrangeReleaseAge,
      light.intensity,
      fillLight.intensity,
      input.bokehFocus,
      input.bokehAperture,
    );
    state.vec3(input.overviewAreaLight.position);
    state.vec3(light.position);
    state.vec3(light.target.position);
    state.vec3(fillLight.position);
    for (const slot of input.overviewSlotLightsUniform.value) {
      state.vec3(slot);
    }
    scene.traverse((object) => {
      state.value(object.id);
      state.value(Number(object.visible));
      if (!(object instanceof THREE.Mesh)) return;
      object.modelViewMatrix.multiplyMatrices(camera.matrixWorldInverse, object.matrixWorld);
      object.normalMatrix.getNormalMatrix(object.modelViewMatrix);
      state.floatArray(object.modelViewMatrix.elements);
      state.floatArray(object.normalMatrix.elements);
      state.floatArray(object.matrixWorld.elements);
      const mat = object.material as THREE.MeshPhysicalMaterial;
      state.add(object.geometry.id, mat.uuid, mat.map?.uuid, mat.map?.version ?? 0);
      state.floats(
        mat.opacity,
        mat.roughness,
        mat.metalness,
        mat.transmission,
        mat.thickness,
        mat.attenuationDistance,
        mat.clearcoat,
        mat.clearcoatRoughness,
        mat.color.r,
        mat.color.g,
        mat.color.b,
        mat.emissiveIntensity ?? 0,
        mat.emissive?.r ?? 0,
        mat.emissive?.g ?? 0,
        mat.emissive?.b ?? 0,
        mat.attenuationColor?.r ?? 0,
        mat.attenuationColor?.g ?? 0,
        mat.attenuationColor?.b ?? 0,
      );
      state.float(object.userData.appearance?.value ?? 0);
      state.float(object.userData.glassClarity?.value ?? 0);
      const mistDissolve = object.userData.mistDissolve as MistDissolveShaderUniforms | undefined;
      const stickerPeel = object.userData.stickerShadowPeel as { value: THREE.Vector4 } | undefined;
      state.floats(
        mistDissolve?.uActive.value ?? 0,
        mistDissolve?.uProgress.value ?? 0,
        mistDissolve?.uHiding.value ?? 0,
        mistDissolve?.uModeSwitch.value ?? 0,
        object.userData.coverDissolveProgress?.value ?? 0,
        stickerPeel?.value.x ?? 0,
        stickerPeel?.value.y ?? 0,
        stickerPeel?.value.z ?? 0,
        stickerPeel?.value.w ?? 0,
      );
      const slotLight = object.userData.slotLight as OverviewSlotLightUniforms | undefined;
      state.floats(
        slotLight?.direct.value ?? 0,
        slotLight?.reflection.value ?? 0,
        slotLight?.lateral.value ?? 0,
        slotLight?.topRail.value ?? 0,
      );
      if (object instanceof THREE.InstancedMesh) {
        state.add(
          object.count,
          object.instanceMatrix.version,
          input.slotLightAttribute?.version ?? 0,
          input.neighborLightAttribute?.version ?? 0,
          input.lateralLightAttribute?.version ?? 0,
          input.topRailLightAttribute?.version ?? 0,
        );
      }
    });
    if (!state.end()) {
      return { rendered: false, shadowStale, shadowTick };
    }
  }

  shadow.begin();
  shadow.value(light.shadow.mapSize.x);
  shadow.value(Number(renderer.shadowMap.enabled));
  shadow.floatArray(light.matrixWorld.elements);
  shadow.floatArray(light.target.matrixWorld.elements);
  scene.traverseVisible((object) => {
    if (!(object instanceof THREE.Mesh) || !object.castShadow) return;
    shadow.value(object.id);
    shadow.value(object.geometry.id);
    shadow.floatArray(object.matrixWorld.elements);
    if (object instanceof THREE.InstancedMesh) {
      shadow.value(object.count);
      shadow.value(object.instanceMatrix.version);
    }
  });
  const shadowChanged = shadow.end() || light.shadow.needsUpdate;
  const shouldUpdateShadow =
    (shadowChanged || shadowStale) && (!throttleShadow || shadowTick++ % 2 === 0);
  renderer.shadowMap.needsUpdate = shouldUpdateShadow;
  shadowStale = shouldUpdateShadow ? false : shadowStale || shadowChanged;

  if (superPerformance) renderer.render(scene, camera);
  else composer.render();

  return { rendered: true, shadowStale, shadowTick };
}
