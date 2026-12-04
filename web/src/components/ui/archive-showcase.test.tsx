import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DETAIL_DOM_HEIGHT, DETAIL_DOM_WIDTH } from './archive/detail-card-projection';
import { ArchiveShowcase } from './archive-showcase';
import { Group } from 'three';
import type { loadCassette } from './archive/cassette-model';

const draw = vi.hoisted(() => vi.fn());
const modelLoad = vi.hoisted(() => vi.fn<typeof loadCassette>());
vi.mock('./archive/cassette-model', () => ({ loadCassette: modelLoad }));

vi.mock('three', async (importOriginal) => ({
  ...(await importOriginal<typeof import('three')>()),
  WebGLRenderer: class {
    render = draw;
    setPixelRatio() {}
    setSize() {}
    dispose() {}
  },
}));

let runFrame: FrameRequestCallback;

beforeEach(() => {
  draw.mockClear();
  modelLoad.mockReset();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    runFrame = callback;
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(256);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(256);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function readProjectedMatrix(reading: HTMLElement) {
  return reading.style.getPropertyValue('--archive-reading-transform') || reading.style.transform;
}

describe('档案单卡组件', () => {
  it('切换模型 URL 后保留当前旋转和缩放', async () => {
    modelLoad.mockImplementation(async () => ({
      group: new Group(),
      paper: { x: 0, y: 0, z: 0.02, width: 1, height: 0.7 },
      dispose: vi.fn(),
    }));
    const props = { title: '公开档案', description: '正文', rotation: 0, zoom: 1 };
    const { container, rerender } = render(<ArchiveShowcase {...props} modelUrl="/model.glb" />);
    const reading = container.querySelector('article')!;
    await waitFor(() => expect(modelLoad).toHaveBeenCalledTimes(1));
    act(() => runFrame(0));
    const pose = { rotation: 50, zoom: 1.15 };
    rerender(<ArchiveShowcase {...props} {...pose} modelUrl="/model.glb" />);
    act(() => runFrame(16));
    const projection = readProjectedMatrix(reading);
    expect(projection).toMatch(/^matrix3d\(/);

    modelLoad.mockRejectedValueOnce(new Error('HTTP 404'));
    rerender(<ArchiveShowcase {...props} {...pose} modelUrl="/failed.glb" />);
    await waitFor(() => expect(modelLoad).toHaveBeenCalledTimes(2));
    act(() => runFrame(32));
    expect(screen.getByRole('status')).toBeVisible();
    rerender(<ArchiveShowcase {...props} {...pose} modelUrl="/model.glb" />);
    await waitFor(() => expect(modelLoad).toHaveBeenCalledTimes(3));
    act(() => runFrame(48));
    expect(screen.queryByRole('status')).toBeNull();
    expect(readProjectedMatrix(reading)).toBe(projection);
  });

  it('模型加载完成后重新贴合并在卸载时释放资源', async () => {
    const loaded = {
      group: new Group(),
      paper: { x: 0, y: 0, z: 0.02, width: 1, height: 0.7 },
      dispose: vi.fn(),
    };
    modelLoad.mockResolvedValue(loaded);
    const { unmount } = render(
      <ArchiveShowcase
        title="公开档案"
        description="正文"
        rotation={0}
        zoom={1}
        modelUrl="/model.glb"
      />,
    );
    // three 与模型加载都是异步的：等场景真正创建后再断言回退态、再推进帧。
    await waitFor(() => expect(runFrame).toBeTypeOf('function'));
    expect(screen.getByRole('status')).toBeVisible();
    await act(async () => {
      await Promise.resolve();
    });
    act(() => runFrame(0));
    expect(screen.queryByRole('status')).toBeNull();
    unmount();
    expect(loaded.dispose).toHaveBeenCalledTimes(1);
  });

  it('卸载后才完成的模型仍释放，失败请求保留正文', async () => {
    let resolve!: (model: Awaited<ReturnType<typeof loadCassette>>) => void;
    modelLoad.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const props = {
      title: '公开档案',
      description: '正文',
      rotation: 0,
      zoom: 1,
      modelUrl: '/model.glb',
    };
    const { unmount } = render(<ArchiveShowcase {...props} />);
    // 场景是懒加载的：等模型请求真正发出后再卸载，才能覆盖「卸载后才完成」这条路径。
    await waitFor(() => expect(modelLoad).toHaveBeenCalled());
    unmount();
    const loaded = {
      group: new Group(),
      paper: { x: 0, y: 0, z: 0, width: 1, height: 1 },
      dispose: vi.fn(),
    };
    await act(async () => {
      resolve(loaded);
    });
    expect(loaded.dispose).toHaveBeenCalledTimes(1);
    modelLoad.mockRejectedValueOnce(new Error('HTTP 404'));
    render(<ArchiveShowcase {...props} />);
    await waitFor(() => expect(runFrame).toBeTypeOf('function'));
    await act(async () => {
      await Promise.resolve();
    });
    act(() => runFrame(0));
    expect(screen.getByRole('status')).toBeVisible();
    expect(screen.getByText('正文')).toBeVisible();
  });
  it('WebGL 上下文丢失时保留档案文字并在恢复后重新贴合', async () => {
    const { container } = render(
      <ArchiveShowcase title="公开档案" description="仍可阅读的正文" rotation={0} zoom={1} />,
    );
    const canvas = container.querySelector('canvas')!;
    const reading = container.querySelector('article')!;
    await waitFor(() => expect(runFrame).toBeTypeOf('function'));
    act(() => runFrame(0));
    const firstProjection = readProjectedMatrix(reading);
    expect(firstProjection).toMatch(/^matrix3d\(/);

    const event = new Event('webglcontextlost', { cancelable: true });
    fireEvent(canvas, event);
    expect(event.defaultPrevented).toBe(true);
    expect(screen.getByRole('status')).toHaveTextContent('已显示档案内容');
    expect(screen.getByText('仍可阅读的正文')).toBeVisible();
    expect(readProjectedMatrix(reading)).toBe('');
    act(() => runFrame(16));
    expect(draw).toHaveBeenCalledTimes(1);

    fireEvent(canvas, new Event('webglcontextrestored'));
    act(() => runFrame(32));
    expect(screen.queryByRole('status')).toBeNull();
    expect(readProjectedMatrix(reading)).toBe(firstProjection);
    expect(draw).toHaveBeenCalledTimes(2);
  });

  it('窄容器下正面最大缩放时卡面完整且静止帧复用', async () => {
    const title = '公开档案';
    const description = '档案正文';
    const { container, rerender } = render(
      <ArchiveShowcase title={title} description={description} rotation={0} zoom={1.15} />,
    );
    const reading = container.querySelector('article')!;
    await waitFor(() => expect(runFrame).toBeTypeOf('function'));
    for (const [index, rotation] of [0, -20, 20, -50, 50].entries()) {
      if (index > 0) {
        rerender(
          <ArchiveShowcase
            title={title}
            description={description}
            rotation={rotation}
            zoom={1.15}
          />,
        );
      }
      act(() => runFrame(index * 32));
      const m = readProjectedMatrix(reading).slice('matrix3d('.length, -1).split(', ').map(Number);

      for (const x of [0, DETAIL_DOM_WIDTH]) {
        for (const y of [0, DETAIL_DOM_HEIGHT]) {
          const denominator = m[3] * x + m[7] * y + m[15];
          const bounds = [
            (m[0] * x + m[4] * y + m[12]) / denominator,
            (m[1] * x + m[5] * y + m[13]) / denominator,
          ];
          for (const coordinate of bounds) {
            expect(coordinate).toBeGreaterThanOrEqual(0);
            expect(coordinate).toBeLessThanOrEqual(256);
          }
        }
      }
      act(() => runFrame(index * 32 + 16));
      expect(draw).toHaveBeenCalledTimes(index + 1);
    }
  });
});
