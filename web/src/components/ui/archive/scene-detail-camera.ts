import * as THREE from 'three';
import { INSPECTION_LIFT } from './motion';
import {
  DETAIL_FRAME_ABSOLUTE_MAX_WIDTH,
  DETAIL_FRAME_CENTER_X,
  DETAIL_FRAME_CENTER_Y,
  DETAIL_FRAME_EDGE_SAFE,
  DETAIL_FRAME_HEIGHT,
  DETAIL_TARGET_AZIMUTH,
  DETAIL_TARGET_ELEVATION,
  OVERVIEW_VISUAL_LIFT,
  type FixedDetailCameraBasis,
  type FixedDetailCameraPose,
} from './scene-fields';

export function captureFixedDetailCameraPose(
  camera: THREE.PerspectiveCamera,
  cameraAim: THREE.Vector3,
  lastRenderedFocusDepth?: number,
): FixedDetailCameraPose {
  camera.updateMatrixWorld(true);
  const offset = camera.position.clone().sub(cameraAim);
  const distance = Math.max(5.1, offset.length());
  const dir = offset.clone().divideScalar(distance);
  const elevation = Math.asin(THREE.MathUtils.clamp(dir.y, -0.999, 0.999));
  const azimuth = Math.atan2(-dir.x, dir.z);
  const baseQuat = new THREE.Quaternion().setFromRotationMatrix(
    new THREE.Matrix4().lookAt(camera.position, cameraAim, new THREE.Vector3(0, 1, 0)),
  );
  const baseRight = new THREE.Vector3(1, 0, 0).applyQuaternion(baseQuat);
  const baseUp = new THREE.Vector3(0, 1, 0).applyQuaternion(baseQuat);
  const cameraUp = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
  const roll = Math.atan2(-cameraUp.dot(baseRight), cameraUp.dot(baseUp));
  const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
  return {
    aim: cameraAim.clone(),
    azimuth,
    elevation,
    distance,
    roll,
    fov: camera.fov,
    projectionScaleX: camera.projectionMatrix.elements[0] / (1 / (camera.aspect * tanHalfFov)),
    projectionScaleY: camera.projectionMatrix.elements[5] / (1 / tanHalfFov),
    focusDepth: lastRenderedFocusDepth ?? distance,
  };
}

/** Blend along a monotonic spherical arc from overview to detail framing. */
export function applyFixedDetailCameraPoseMove(
  camera: THREE.PerspectiveCamera,
  cameraAim: THREE.Vector3,
  entry: FixedDetailCameraPose,
  target: FixedDetailCameraPose,
  orbitAmount: number,
  aimAmount: number,
  aspect: number,
) {
  const azimuth = THREE.MathUtils.lerp(entry.azimuth, target.azimuth, orbitAmount);
  const elevation = THREE.MathUtils.lerp(entry.elevation, target.elevation, aimAmount);
  const distance = THREE.MathUtils.lerp(entry.distance, target.distance, orbitAmount);
  const roll = THREE.MathUtils.lerp(entry.roll, target.roll, orbitAmount);
  cameraAim.set(
    THREE.MathUtils.lerp(entry.aim.x, target.aim.x, orbitAmount),
    THREE.MathUtils.lerp(entry.aim.y, target.aim.y, aimAmount),
    THREE.MathUtils.lerp(entry.aim.z, target.aim.z, orbitAmount),
  );
  camera.position.set(
    cameraAim.x - Math.sin(azimuth) * Math.cos(elevation) * distance,
    cameraAim.y + Math.sin(elevation) * distance,
    cameraAim.z + Math.cos(azimuth) * Math.cos(elevation) * distance,
  );
  camera.lookAt(cameraAim);
  if (Math.abs(roll) > 1e-6) camera.rotateZ(roll);
  camera.fov = THREE.MathUtils.lerp(entry.fov, target.fov, orbitAmount);
  camera.aspect = aspect;
}

export function applyFixedDetailCameraProjection(
  camera: THREE.PerspectiveCamera,
  entry: FixedDetailCameraPose | undefined,
  target: FixedDetailCameraPose | undefined,
  amount: number,
) {
  camera.updateProjectionMatrix();
  if (entry) {
    const resolvedTarget = target ?? entry;
    camera.projectionMatrix.elements[0] *= THREE.MathUtils.lerp(
      entry.projectionScaleX,
      resolvedTarget.projectionScaleX,
      amount,
    );
    camera.projectionMatrix.elements[5] *= THREE.MathUtils.lerp(
      entry.projectionScaleY,
      resolvedTarget.projectionScaleY,
      amount,
    );
  }
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  camera.updateMatrixWorld(true);
}

/** Solve a 3/4-front hero close-up pose at constant telephoto FOV. */
export function solveFixedDetailCameraPose(
  basis: FixedDetailCameraBasis,
  entry: FixedDetailCameraPose | undefined,
  modelBounds: THREE.Box3,
  modelScale: THREE.Vector3,
  cameraNear: number,
): FixedDetailCameraPose | undefined {
  if (modelBounds.isEmpty() || !entry) return undefined;

  const terminalMatrix = new THREE.Matrix4().compose(
    new THREE.Vector3(basis.x, basis.y + INSPECTION_LIFT + OVERVIEW_VISUAL_LIFT, basis.z),
    new THREE.Quaternion(),
    modelScale,
  );
  const { min, max } = modelBounds;
  const effectiveMaxX = max.x;
  const corners = [
    [min.x, min.y, min.z],
    [min.x, min.y, max.z],
    [min.x, max.y, min.z],
    [min.x, max.y, max.z],
    [effectiveMaxX, min.y, min.z],
    [effectiveMaxX, min.y, max.z],
    [effectiveMaxX, max.y, min.z],
    [effectiveMaxX, max.y, max.z],
  ] as const;
  const terminalPoints = corners.map(([x, y, z]) =>
    new THREE.Vector3(x, y, z).applyMatrix4(terminalMatrix),
  );
  const anchor = new THREE.Box3().setFromPoints(terminalPoints).getCenter(new THREE.Vector3());
  const targetCameraOffset = new THREE.Vector3(
    -Math.sin(DETAIL_TARGET_AZIMUTH) * Math.cos(DETAIL_TARGET_ELEVATION),
    Math.sin(DETAIL_TARGET_ELEVATION),
    Math.cos(DETAIL_TARGET_AZIMUTH) * Math.cos(DETAIL_TARGET_ELEVATION),
  ).normalize();
  const targetQuaternion = new THREE.Quaternion().setFromRotationMatrix(
    new THREE.Matrix4().lookAt(
      anchor.clone().addScaledVector(targetCameraOffset, 10),
      anchor,
      new THREE.Vector3(0, 1, 0),
    ),
  );
  const inverseTargetRotation = targetQuaternion.clone().invert();
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(targetQuaternion).normalize();
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(targetQuaternion).normalize();
  const aspect = Math.max(0.01, basis.aspect);
  const shortLandscape = aspect >= 1.2 && basis.height < 540;
  const isPhonePortrait = basis.portraitSheet && aspect < 0.62;
  const portraitBlend = THREE.MathUtils.smoothstep(aspect, 0.9, 1.45);
  const expandedCenterX = DETAIL_FRAME_CENTER_X;
  const frameCenterX = THREE.MathUtils.lerp(0.5, expandedCenterX, portraitBlend);
  const frameCenterY = basis.portraitSheet
    ? THREE.MathUtils.lerp(0.44, isPhonePortrait ? 0.25 : 0.245, basis.drawer)
    : DETAIL_FRAME_CENTER_Y;
  const targetX = frameCenterX * 2 - 1;
  const targetY = 1 - frameCenterY * 2;
  const frameHeight = basis.portraitSheet
    ? THREE.MathUtils.lerp(DETAIL_FRAME_HEIGHT, isPhonePortrait ? 0.35 : 0.34, basis.drawer)
    : shortLandscape
      ? 0.86
      : DETAIL_FRAME_HEIGHT;
  const edgeSafe = shortLandscape ? 0.04 : aspect < 1.05 ? 0.05 : DETAIL_FRAME_EDGE_SAFE;
  const maxWidth = shortLandscape ? 0.92 : aspect < 1.05 ? 0.9 : DETAIL_FRAME_ABSOLUTE_MAX_WIDTH;
  const targetHeight = frameHeight * 2;
  const edgeSafeFrameWidth = Math.min(frameCenterX, 1 - frameCenterX) * 2 - edgeSafe * 2;
  const targetWidth = Math.min(maxWidth, edgeSafeFrameWidth) * 2;
  const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(entry.fov) / 2);
  const relative = new THREE.Vector3();

  const frameAtDistance = (dist: number) => {
    const aim = anchor.clone();
    const position = aim.clone().addScaledVector(targetCameraOffset, dist);
    const project = () => {
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const point of terminalPoints) {
        relative.copy(point).sub(position).applyQuaternion(inverseTargetRotation);
        const depth = Math.max(cameraNear, -relative.z);
        const x = relative.x / (depth * aspect * tanHalfFov);
        const y = relative.y / (depth * tanHalfFov);
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
      return {
        centerX: (minX + maxX) / 2,
        centerY: (minY + maxY) / 2,
        width: maxX - minX,
        height: maxY - minY,
      };
    };
    let metrics = project();
    for (let pass = 0; pass < 2; pass++) {
      const shiftRight = (metrics.centerX - targetX) * dist * tanHalfFov * aspect;
      const shiftUp = (metrics.centerY - targetY) * dist * tanHalfFov;
      aim.addScaledVector(right, shiftRight);
      aim.addScaledVector(up, shiftUp);
      position.addScaledVector(right, shiftRight);
      position.addScaledVector(up, shiftUp);
      metrics = project();
    }
    return { aim, metrics };
  };

  const fits = (metrics: { width: number; height: number }) =>
    metrics.height <= targetHeight && metrics.width <= targetWidth;
  let low = 18;
  let high = 120;
  let highFrame = frameAtDistance(high);
  for (let pass = 0; pass < 6 && !fits(highFrame.metrics); pass++) {
    high = Math.min(high + 25, 260);
    highFrame = frameAtDistance(high);
  }
  if (!fits(highFrame.metrics)) return undefined;
  if (fits(frameAtDistance(low).metrics)) high = low;
  for (let pass = 0; pass < 24; pass++) {
    const middle = (low + high) / 2;
    if (fits(frameAtDistance(middle).metrics)) {
      high = middle;
    } else {
      low = middle;
    }
  }
  const framed = frameAtDistance(high);
  return {
    aim: framed.aim,
    azimuth: DETAIL_TARGET_AZIMUTH,
    elevation: DETAIL_TARGET_ELEVATION,
    distance: high,
    roll: 0,
    fov: entry.fov,
    projectionScaleX: 1,
    projectionScaleY: 1,
    focusDepth: high,
  };
}

export function fixedDetailCameraBasisChanged(
  previous: FixedDetailCameraBasis | undefined,
  next: FixedDetailCameraBasis,
) {
  return (
    !previous ||
    previous.index !== next.index ||
    Math.abs(previous.x - next.x) > 0.015 ||
    Math.abs(previous.y - next.y) > 0.04 ||
    Math.abs(previous.z - next.z) > 0.015 ||
    Math.abs(previous.aspect - next.aspect) > 0.0001 ||
    Math.abs(previous.height - next.height) > 1 ||
    Math.abs(previous.drawer - next.drawer) > 0.001 ||
    previous.portraitSheet !== next.portraitSheet
  );
}
