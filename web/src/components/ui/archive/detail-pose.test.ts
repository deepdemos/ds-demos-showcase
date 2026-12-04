import { PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import {
  DETAIL_EASE_TIME_CONSTANT_MS,
  DETAIL_VIEW_FILL,
  approachDetailProgress,
  mixDetailPose,
  solveDetailOffset,
  solveDetailScale,
} from './detail-pose';

const CARD_WIDTH = 2.4;
const CARD_HEIGHT = 1.247;

function projectCorner(
  camera: PerspectiveCamera,
  scale: number,
  x: number,
  y: number,
  targetWidth = CARD_WIDTH,
  targetHeight = CARD_HEIGHT,
  paperZ = 0,
): { x: number; y: number } {
  return new Vector3((x * targetWidth) / 2, (y * targetHeight) / 2, paperZ)
    .multiplyScalar(scale)
    .project(camera);
}

describe('solveDetailScale', () => {
  it.each([0.5, 1, 16 / 9, 2.4])('宽高比 %s 下卡面铺满且不越界', (aspect) => {
    const camera = new PerspectiveCamera(35, aspect, 0.1, 20);
    camera.position.z = 4;
    camera.updateMatrixWorld(true);
    camera.updateProjectionMatrix();

    const scale = solveDetailScale(35, aspect, 4, CARD_WIDTH, CARD_HEIGHT);
    const corners = [
      projectCorner(camera, scale, -1, 1),
      projectCorner(camera, scale, 1, 1),
      projectCorner(camera, scale, -1, -1),
      projectCorner(camera, scale, 1, -1),
    ];

    for (const corner of corners) {
      expect(Math.abs(corner.x)).toBeLessThanOrEqual(DETAIL_VIEW_FILL + 1e-6);
      expect(Math.abs(corner.y)).toBeLessThanOrEqual(DETAIL_VIEW_FILL + 1e-6);
    }
    const widest = Math.max(
      ...corners.map((corner) => Math.max(Math.abs(corner.x), Math.abs(corner.y))),
    );
    expect(widest).toBeCloseTo(DETAIL_VIEW_FILL, 6);
  });

  it.each([0.5, 1, 16 / 9, 2.4])(
    '纸面小于外框且有前表面深度时（aspect %s）仍铺满且不越界',
    (aspect) => {
      const paperWidth = 1.376;
      const paperHeight = 1.0288;
      for (const paperZ of [0.0115, 0.25]) {
        const camera = new PerspectiveCamera(35, aspect, 0.1, 20);
        camera.position.z = 4;
        camera.updateMatrixWorld(true);
        camera.updateProjectionMatrix();

        const scale = solveDetailScale(35, aspect, 4, paperWidth, paperHeight, paperZ);
        const corners = [
          projectCorner(camera, scale, -1, 1, paperWidth, paperHeight, paperZ),
          projectCorner(camera, scale, 1, 1, paperWidth, paperHeight, paperZ),
          projectCorner(camera, scale, -1, -1, paperWidth, paperHeight, paperZ),
          projectCorner(camera, scale, 1, -1, paperWidth, paperHeight, paperZ),
        ];

        for (const corner of corners) {
          expect(Math.abs(corner.x)).toBeLessThanOrEqual(DETAIL_VIEW_FILL + 1e-6);
          expect(Math.abs(corner.y)).toBeLessThanOrEqual(DETAIL_VIEW_FILL + 1e-6);
        }
        const widest = Math.max(
          ...corners.map((corner) => Math.max(Math.abs(corner.x), Math.abs(corner.y))),
        );
        expect(widest).toBeCloseTo(DETAIL_VIEW_FILL, 6);
      }
    },
  );

  it('尺寸或视口无效时退化为 1，不产生 Infinity', () => {
    expect(solveDetailScale(35, 0, 4, CARD_WIDTH, CARD_HEIGHT)).toBe(1);
    expect(solveDetailScale(35, 1, 0, CARD_WIDTH, CARD_HEIGHT)).toBe(1);
    expect(solveDetailScale(35, 1, 4, 0, CARD_HEIGHT)).toBe(1);
    expect(solveDetailScale(35, 1, 4, CARD_WIDTH, Number.NaN)).toBe(1);
    expect(solveDetailScale(35, 1, 4, CARD_WIDTH, CARD_HEIGHT, Number.NaN)).toBe(1);
  });
});

describe('solveDetailOffset', () => {
  it('进度 0 归零，进度 1 把偏心纸面中心移回视口正中', () => {
    expect(solveDetailOffset(0.2, -0.15, 1.8, 0)).toEqual({ x: 0, y: 0 });
    const full = solveDetailOffset(0.2, -0.15, 1.8, 1);
    expect(full.x).toBeCloseTo(-0.36, 10);
    expect(full.y).toBeCloseTo(0.27, 10);
  });

  it('输入非有限数值时回退为零偏移', () => {
    expect(solveDetailOffset(Number.NaN, 0.1, 1, 1)).toEqual({ x: 0, y: 0 });
    expect(solveDetailOffset(0.1, Number.POSITIVE_INFINITY, 1, 1)).toEqual({ x: 0, y: 0 });
    expect(solveDetailOffset(0.1, 0.2, Number.NaN, 1)).toEqual({ x: 0, y: 0 });
  });
});

describe('approachDetailProgress', () => {
  it('每帧时间按 64ms 封顶，切回标签页时不会一步跳完', () => {
    const capped = approachDetailProgress(0, 1, 5000, false);
    const sameAsSingleStep = approachDetailProgress(0, 1, 64, false);
    expect(capped).toBe(sameAsSingleStep);
    expect(capped).toBeLessThan(1);
  });

  it('单调逼近并在 0.001 内吸附到目标', () => {
    let progress = 0;
    const samples: number[] = [];
    for (let frame = 0; frame < 60; frame++) {
      progress = approachDetailProgress(progress, 1, 16, false);
      samples.push(progress);
    }
    expect(samples[0]).toBeGreaterThan(0);
    expect(samples[samples.length - 1]).toBe(1);
    for (let index = 1; index < samples.length; index++) {
      expect(samples[index]).toBeGreaterThanOrEqual(samples[index - 1]);
    }
  });

  it('减弱动效时直接落到目标值', () => {
    expect(approachDetailProgress(0, 1, 16, true)).toBe(1);
    expect(approachDetailProgress(1, 0, 16, true)).toBe(0);
  });

  it('时间常数为正，否则指数逼近无从谈起', () => {
    expect(DETAIL_EASE_TIME_CONSTANT_MS).toBeGreaterThan(0);
  });
});

describe('mixDetailPose', () => {
  it('进度 0 回到外部姿态，进度 1 取详情姿态', () => {
    expect(mixDetailPose(0.8, 50, 2.1, 0)).toEqual({ scale: 0.8, rotation: 50 });
    const detail = mixDetailPose(0.8, 50, 2.1, 1);
    expect(detail.scale).toBeCloseTo(2.1, 10);
    expect(detail.rotation).toBe(0);
  });

  it('进度越界时夹在 0 到 1 之间', () => {
    expect(mixDetailPose(0.8, 50, 2.1, -3)).toEqual({ scale: 0.8, rotation: 50 });
    expect(mixDetailPose(0.8, 50, 2.1, 4).scale).toBeCloseTo(2.1, 10);
  });

  it('中途进度同时插值缩放与旋转', () => {
    const mid = mixDetailPose(1, 40, 2, 0.5);
    expect(mid.scale).toBeCloseTo(1.5, 10);
    expect(mid.rotation).toBeCloseTo(20, 10);
  });
});
