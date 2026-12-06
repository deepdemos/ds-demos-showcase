import type * as THREE from 'three';
import type { DeferredDispose } from './lifecycle';

/**
 * 包住官方 compileAsync：先取得 Promise 并立刻恢复 render target，
 * 再由 DeferredDispose 保证 dispose 不会在轮询完成前释放 materials。
 */
export async function compileSceneAsync(
  renderer: THREE.WebGLRenderer,
  prewarm: THREE.Object3D,
  camera: THREE.Camera,
  scene: THREE.Scene,
  readBuffer: THREE.WebGLRenderTarget,
  lifecycle: DeferredDispose,
) {
  lifecycle.beginCompile();
  try {
    const previousTarget = renderer.getRenderTarget();
    const previousCubeFace = renderer.getActiveCubeFace();
    const previousMipmapLevel = renderer.getActiveMipmapLevel();
    let ready: Promise<THREE.Object3D>;
    try {
      renderer.setRenderTarget(readBuffer);
      ready = renderer.compileAsync(prewarm, camera, scene);
    } finally {
      renderer.setRenderTarget(previousTarget, previousCubeFace, previousMipmapLevel);
    }
    return await ready;
  } finally {
    lifecycle.endCompile();
  }
}
