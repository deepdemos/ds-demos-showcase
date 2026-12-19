import { expect, it } from 'vitest';
import { OverviewCamera } from './overview-camera';
import * as THREE from 'three';
import { archiveFraming } from './viewport-layout';
import { settlingWave } from './motion';
import {
  OVERVIEW_AZIMUTH,
  OVERVIEW_ELEVATION,
  OVERVIEW_LIFT,
  SELECTED_ROW_ANCHOR_Z,
} from './scene-fields';
function reference(width: number, height: number) {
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
    fov: THREE.MathUtils.radToDeg(2 * Math.atan(framing.span / (2 * distance))),
  };
}

it('保持横竖屏取景，尺寸变化时更新，视差不累积', () => {
  const camera = new OverviewCamera();
  for (const [w, h] of [
    [1920, 1080],
    [390, 844],
    [800, 900],
    [945, 900],
    [945, 880],
    [1920, 1080],
  ] as const) {
    const expected = reference(w, h);
    const first = camera.target(w, h);
    const aim = first.aim;
    const position = first.cameraPosition;
    expect(aim).toEqual(expected.aim);
    expect(position).toEqual(expected.base);
    expect(first.fov).toBe(expected.fov);
    position.x += 0.12;
    const next = camera.target(w, h);
    expect(next.aim).toBe(aim);
    expect(next.cameraPosition).toBe(position);
    expect(next.cameraPosition).toEqual(expected.base);
  }
});
