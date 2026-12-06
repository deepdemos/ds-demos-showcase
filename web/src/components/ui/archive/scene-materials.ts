import * as THREE from 'three';
import { configureInternalOptics } from './internal-optics';
import type { LightingLook } from './archive-lighting';
import type { SurfaceRole } from './archive-surfaces';
import { WARM } from './scene-fields';

/** Configure the hero/selected cassette material for a given semantic surface role. */
export function configureSelectedSurfaceMaterial(
  mat: THREE.MeshPhysicalMaterial,
  name: string,
  role: SurfaceRole,
): boolean {
  let hasCardSurface = false;
  mat.envMapIntensity = 0.6;
  if (role === 'glass') {
    mat.color.set(WARM.glass);
    mat.transmission = 0.9;
    mat.thickness = 0.12;
    mat.roughness = 0.21;
    mat.ior = 1.46;
    mat.clearcoat = 0.28;
    mat.clearcoatRoughness = 0.18;
    mat.attenuationColor = new THREE.Color(WARM.glassAttenuation);
    mat.attenuationDistance = 2;
  }
  if (role === 'acrylic') {
    mat.color.set(WARM.glass);
    mat.transmission = 0.88;
    mat.thickness = 0.02;
    mat.roughness = 0.08;
    mat.ior = 1.49;
    mat.attenuationColor = new THREE.Color(WARM.acrylicAttenuation);
    mat.attenuationDistance = 0.6;
  }
  if (role === 'ceramic') {
    mat.color.set(WARM.ceramic);
    mat.roughness = 0.6;
  }
  if (role === 'label') mat.color.set(WARM.label);
  if (role === 'edge') {
    mat.color.set(WARM.edge);
    mat.roughness = 0.31;
    mat.transmission = 0.65;
    mat.thickness = 0.04;
  }
  if (role === 'shell') {
    mat.color.set(WARM.shell);
    mat.transmission = 0;
    mat.thickness = 0;
    mat.roughness = 0.44;
    mat.metalness = 0;
    mat.polygonOffset = true;
    mat.polygonOffsetFactor = 2;
    mat.polygonOffsetUnits = 2;
  }
  if (role === 'frame') {
    mat.color.set(name === 'REF_FrameMintIn' ? WARM.frameInner : WARM.frame);
    mat.transmission = 0;
    mat.thickness = 0;
    mat.roughness = 0.58;
    mat.metalness = 0;
    if (name === 'REF_FrameMintIn') {
      mat.polygonOffset = true;
      mat.polygonOffsetFactor = 1;
      mat.polygonOffsetUnits = 1;
    }
  }
  if (role === 'card') {
    mat.color.set(WARM.card);
    mat.transmission = 0;
    mat.thickness = 0;
    mat.roughness = 0.72;
    mat.metalness = 0;
    mat.clearcoat = 0.1;
    mat.clearcoatRoughness = 0.3;
    mat.polygonOffset = true;
    mat.polygonOffsetFactor = 2;
    mat.polygonOffsetUnits = 2;
    hasCardSurface = true;
  }
  if (role === 'diffuser') {
    mat.color.set(WARM.diffuser);
    mat.transmission = 0;
    mat.roughness = 0.7;
  }
  if (role === 'optics-body') {
    mat.color.set(WARM.opticsBody);
    mat.roughness = 0.48;
    mat.metalness = 0.05;
  }
  if (role === 'optics-edge') {
    mat.transmission = 0;
    mat.color.set(WARM.opticsEdge);
    mat.roughness = 0.26;
    mat.metalness = 0.08;
  }
  if (role === 'engrave') {
    mat.color.set(name === 'REF_FrameInk' ? WARM.frameInk : WARM.ruler);
    mat.transmission = 0;
    mat.roughness = 0.62;
    mat.metalness = 0;
  }
  if (role === 'fastener') {
    mat.color.set(name === 'REF_Slot' ? WARM.slot : WARM.fastener);
    mat.roughness = 0.42;
    mat.metalness = name === 'REF_Slot' ? 0.08 : 0.34;
  }
  if (role === 'index') {
    mat.color.set(WARM.slot);
    mat.roughness = 0.56;
    mat.metalness = 0.02;
  }
  if (role === 'optics-accent') mat.color.set(WARM.accent);
  if (role === 'index-accent') mat.color.set(WARM.accent);
  configureInternalOptics(name, mat);
  return hasCardSurface;
}

/** Configure the instanced overview array material clone for a surface role. */
export function configureArraySurfaceMaterial(
  arrayMat: THREE.MeshPhysicalMaterial,
  role: SurfaceRole,
  lightingLook: LightingLook,
) {
  arrayMat.side = THREE.FrontSide;
  if (role === 'glass') {
    arrayMat.transmission = 0.78;
    if (lightingLook === 'refined') {
      arrayMat.thickness = 0.28;
      arrayMat.attenuationColor.set(WARM.glassAttenuation);
      arrayMat.attenuationDistance = 1.2;
    }
    arrayMat.transparent = false;
    arrayMat.color.set(WARM.glass);
    arrayMat.onBeforeCompile = (shader) => {
      shader.vertexShader = 'varying float vPanelHeight;\n' + shader.vertexShader;
      shader.vertexShader = shader.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvPanelHeight = position.y / 3.7;',
      );
      shader.fragmentShader = 'varying float vPanelHeight;\n' + shader.fragmentShader;
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <color_fragment>',
        '#include <color_fragment>\n' +
          'vec3 archivePanelTint = mix(vec3(0.72, 0.64, 0.53), vec3(1.0, 0.98, 0.94), smoothstep(0.1, 1.0, vPanelHeight));\n' +
          'archivePanelTint = mix(archivePanelTint, vec3(1.0, 0.98, 0.94), archiveBottomLight);\n' +
          'diffuseColor.rgb *= archivePanelTint;',
      );
    };
    arrayMat.roughness = 0.28;
    arrayMat.clearcoat = 0;
    arrayMat.clearcoatRoughness = 0.25;
  }
  if (role === 'acrylic') {
    arrayMat.transmission = 0.76;
    arrayMat.thickness = 0.028;
    arrayMat.roughness = 0.16;
    arrayMat.color.set(WARM.glass);
  }
  if (role === 'diffuser') arrayMat.color.set(WARM.diffuser);
  if (role === 'edge') {
    arrayMat.transmission = 0;
    arrayMat.color.set(WARM.arrayEdge);
    arrayMat.roughness = 0.38;
  }
  if (role === 'index') {
    arrayMat.color.set(WARM.slot);
    arrayMat.metalness = 0.05;
  }
}

/** Pick the single instanced mesh that best represents the cassette shadow silhouette. */
export function selectArrayShadowSource(
  instances: THREE.InstancedMesh[],
): THREE.InstancedMesh | undefined {
  const largestArea = (meshes: THREE.InstancedMesh[]) => {
    let best: THREE.InstancedMesh | undefined;
    let bestArea = -1;
    for (const mesh of meshes) {
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      const box = mesh.geometry.boundingBox;
      const area = box ? (box.max.x - box.min.x) * (box.max.y - box.min.y) : 0;
      if (area > bestArea) {
        bestArea = area;
        best = mesh;
      }
    }
    return best;
  };
  return (
    instances.find((mesh) => mesh.userData.surfaceRole === 'diffuser') ??
    largestArea(instances.filter((mesh) => mesh.userData.surfaceRole === 'shell')) ??
    largestArea(instances.filter((mesh) => mesh.userData.surfaceRole === 'frame')) ??
    instances[0]
  );
}
