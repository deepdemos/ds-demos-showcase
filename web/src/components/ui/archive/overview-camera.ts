import * as THREE from 'three';
import { archiveFraming } from './viewport-layout';
import { settlingWave } from './motion';
import {
  OVERVIEW_AZIMUTH,
  OVERVIEW_ELEVATION,
  OVERVIEW_LIFT,
  SELECTED_ROW_ANCHOR_Z,
} from './scene-fields';
function calculate(width: number, height: number) {
  const span = 6.3;
  const distance = 55;
  const cameraAim = new THREE.Vector3(-0.62, -0.13, 0.43);
  const viewDirection = new THREE.Vector3(
    -Math.sin(OVERVIEW_AZIMUTH) * Math.cos(OVERVIEW_ELEVATION),
    Math.sin(OVERVIEW_ELEVATION),
    Math.cos(OVERVIEW_AZIMUTH) * Math.cos(OVERVIEW_ELEVATION),
  ).normalize();
  const framing = archiveFraming(width, height, span);
  const right = new THREE.Vector3()
    .crossVectors(new THREE.Vector3(0, 1, 0), viewDirection)
    .normalize();
  const up = new THREE.Vector3().crossVectors(viewDirection, right).normalize();

  const pixelScale = height / framing.span;
  if (framing.portrait) {
    // 取景与模型升降、波动和滑轨独立，避免相机抵消这些运动。
    const previewAim = new THREE.Vector3(
      0,
      -4.6 + settlingWave(0, 26.56) + OVERVIEW_LIFT + 1.85,
      SELECTED_ROW_ANCHOR_Z,
    );
    previewAim.addScaledVector(up, ((framing.previewY - 0.5) * height) / pixelScale);
    cameraAim.copy(previewAim);
  } else {
    cameraAim.addScaledVector(right, -Math.min((0.024 * width) / pixelScale, 0.48));
    cameraAim.addScaledVector(up, 0.037 * framing.span);
  }
  const cameraPosition = cameraAim.clone().addScaledVector(viewDirection, distance);

  return {
    width,
    height,
    aim: cameraAim,
    base: cameraPosition,
    cameraPosition: new THREE.Vector3(),
    fov: THREE.MathUtils.radToDeg(2 * Math.atan(framing.span / (2 * distance))),
  };
}

export class OverviewCamera {
  private cached?: ReturnType<typeof calculate>;

  target(width: number, height: number) {
    if (!this.cached || this.cached.width !== width || this.cached.height !== height) {
      this.cached = calculate(width, height);
    }
    // 每帧从基准位置开始，避免指针视差累积。
    this.cached.cameraPosition.copy(this.cached.base);
    return this.cached;
  }
}
