import { Mesh, PerspectiveCamera, Scene, Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { DETAIL_DOM_HEIGHT, DETAIL_DOM_WIDTH } from '../detail-card-projection';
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
    publishProjection: vi.fn<(matrix: string | null) => void>(),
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
    const matrix = frame.publishProjection.mock.calls[0]?.[0];
    expect(matrix).toBeTruthy();
    const m = matrix!.slice('matrix3d('.length, -1).split(', ').map(Number);

    for (const [x, y] of [
      [0, 0],
      [DETAIL_DOM_WIDTH, 0],
      [0, DETAIL_DOM_HEIGHT],
      [DETAIL_DOM_WIDTH, DETAIL_DOM_HEIGHT],
    ]) {
      const expected = new Vector3(
        (x / DETAIL_DOM_WIDTH - 0.5) * CARD_WIDTH,
        (0.5 - y / DETAIL_DOM_HEIGHT) * CARD_HEIGHT,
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
});
