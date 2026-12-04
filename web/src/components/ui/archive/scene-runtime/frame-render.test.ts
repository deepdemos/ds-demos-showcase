import { Mesh, PerspectiveCamera, Scene, Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  DETAIL_DOM_HEIGHT,
  DETAIL_DOM_WIDTH,
  DETAIL_OVERLAY_SUPERSAMPLE,
  type ArchiveProjectionFrame,
} from '../detail-card-projection';
import { RenderState } from '../render-state';
import { CARD_HEIGHT, CARD_WIDTH, renderArchiveFrame } from './frame-render';

const width = 640;
const height = 300;

function makeFrame() {
  const camera = new PerspectiveCamera(35, width / height, 0.1, 20);
  camera.position.z = 4;
  const card = new Mesh();
  const scene = new Scene();
  scene.add(card);
  return {
    state: new RenderState(),
    card,
    camera,
    scene,
    renderer: { render: vi.fn() },
    viewport: { width, height, pixelRatio: 1 },
    publishProjection: vi.fn<(frame: ArchiveProjectionFrame | null) => void>(),
  };
}

describe('档案单卡场景', () => {
  it.each([
    [-50, 0.7],
    [-50, 1.15],
    [50, 0.7],
    [50, 1.15],
  ])('旋转 %s 度、缩放 %s 时，DOM 四角与卡面投影一致', (rotation, zoom) => {
    const frame = makeFrame();
    frame.card.rotation.y = (rotation * Math.PI) / 180;
    frame.card.scale.setScalar(zoom);
    expect(renderArchiveFrame(frame)).toBe(true);
    const published = frame.publishProjection.mock.calls[0]?.[0];
    expect(published).toBeTruthy();
    expect(published!.renderScale).toBe(DETAIL_OVERLAY_SUPERSAMPLE);
    const m = published!.matrix3d.slice('matrix3d('.length, -1).split(', ').map(Number);

    // 矩阵的输入坐标是超采样后的阅读层尺寸，四角按比例落在卡面上。
    const domWidth = DETAIL_DOM_WIDTH * DETAIL_OVERLAY_SUPERSAMPLE;
    const domHeight = DETAIL_DOM_HEIGHT * DETAIL_OVERLAY_SUPERSAMPLE;
    for (const [x, y] of [
      [0, 0],
      [domWidth, 0],
      [0, domHeight],
      [domWidth, domHeight],
    ]) {
      const expected = new Vector3(
        (x / domWidth - 0.5) * CARD_WIDTH,
        (0.5 - y / domHeight) * CARD_HEIGHT,
        0,
      )
        .applyMatrix4(frame.card.matrixWorld)
        .project(frame.camera);
      const denominator = m[3] * x + m[7] * y + m[15];
      expect((m[0] * x + m[4] * y + m[12]) / denominator).toBeCloseTo(
        (expected.x * 0.5 + 0.5) * width,
        8,
      );
      expect((m[1] * x + m[5] * y + m[13]) / denominator).toBeCloseTo(
        (0.5 - expected.y * 0.5) * height,
        8,
      );
    }
  });

  it('详情进度变化时重新发布，并在载荷里带上进度', () => {
    const frame = makeFrame();
    expect(renderArchiveFrame({ ...frame, detailProgress: 0 })).toBe(true);
    expect(frame.publishProjection.mock.calls[0]?.[0]?.detailProgress).toBe(0);

    expect(renderArchiveFrame({ ...frame, detailProgress: 0 })).toBe(false);
    expect(renderArchiveFrame({ ...frame, detailProgress: 0.5 })).toBe(true);
    expect(frame.publishProjection.mock.calls[1]?.[0]?.detailProgress).toBe(0.5);
  });

  it('跳过静止帧，只在姿态或渲染尺寸变化后重绘和更新阅读层', () => {
    const frame = makeFrame();
    expect(renderArchiveFrame(frame)).toBe(true);
    for (let i = 0; i < 10; i++) expect(renderArchiveFrame(frame)).toBe(false);
    expect(frame.renderer.render).toHaveBeenCalledTimes(1);
    expect(frame.publishProjection).toHaveBeenCalledTimes(1);

    frame.card.rotation.y = 0.4;
    expect(renderArchiveFrame(frame)).toBe(true);
    frame.viewport.pixelRatio = 2;
    expect(renderArchiveFrame(frame)).toBe(true);
    expect(renderArchiveFrame(frame)).toBe(false);
    frame.state.invalidate();
    expect(renderArchiveFrame(frame)).toBe(true);
    expect(frame.renderer.render).toHaveBeenCalledTimes(4);
  });

  it('卡片位置变化时触发重绘，不被静止帧复用跳过', () => {
    const frame = makeFrame();
    expect(renderArchiveFrame(frame)).toBe(true);
    expect(renderArchiveFrame(frame)).toBe(false);

    frame.card.position.x = -0.25;
    expect(renderArchiveFrame(frame)).toBe(true);
    expect(renderArchiveFrame(frame)).toBe(false);

    frame.card.position.y = 0.18;
    expect(renderArchiveFrame(frame)).toBe(true);
    expect(frame.renderer.render).toHaveBeenCalledTimes(3);
  });
});
