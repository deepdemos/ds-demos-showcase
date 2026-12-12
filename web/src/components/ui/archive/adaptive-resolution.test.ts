import { expect, it } from 'vitest';
import { AdaptiveResolution } from './adaptive-resolution';
import { qualityPresets, renderDimensions } from './render-quality';

function session() {
  const controller = new AdaptiveResolution();
  let now = 0;
  controller.sample(now, true, true);
  return (frames: number, ms: number, active = true, enabled = true) => {
    for (let i = 0; i < frames; i++) controller.sample((now += ms), active, enabled);
    return controller.scale;
  };
}
it('持续低帧率逐级降低分辨率，冷却后稳定高速才恢复', () => {
  const run = session();
  expect(run(25, 40)).toBe(1);
  expect(run(25, 40)).toBe(0.9);
  expect(run(70, 40)).toBe(0.9);
  expect(run(200, 40)).toBe(0.8);
  expect(run(250, 16)).toBe(0.8);
  expect(run(200, 16)).toBe(0.9);
  expect(run(450, 16)).toBe(1);
});
it('稳定中档、单次卡顿、后台和复用帧不会压低画质', () => {
  const run = session();
  expect(run(500, 20)).toBe(1);
  expect(run(40, 40)).toBe(1);
  expect(run(1, 800)).toBe(1);
  expect(run(40, 40)).toBe(1);
  expect(run(100, 67, false)).toBe(1);
  expect(run(40, 40)).toBe(1);
});
it('显式画质和软件渲染立即退出自适应', () => {
  const run = session();
  expect(run(70, 40)).toBe(0.9);
  expect(run(1, 40, true, false)).toBe(1);
  expect(run(500, 40, true, false)).toBe(1);
});
it('高分屏先限制像素再缩放，保持画布宽高比', () => {
  const size = (scale: number) =>
    renderDimensions(qualityPresets.original, 3840, 2160, 1, 2, 8192, 2073600, scale);
  expect(size(1)).toMatchObject({ width: 1920, height: 1080 });
  expect(size(0.9)).toMatchObject({ width: 1728, height: 972 });
  expect(size(0.8)).toMatchObject({ width: 1536, height: 864 });
});
