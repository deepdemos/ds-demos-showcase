import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DETAIL_DOM_HEIGHT,
  DETAIL_DOM_WIDTH,
  DETAIL_OVERLAY_SUPERSAMPLE,
} from './archive/detail-card-projection';
import { DETAIL_VIEW_FILL } from './archive/detail-pose';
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

function readProjectedCorners(reading: HTMLElement) {
  const m = readProjectedMatrix(reading).slice('matrix3d('.length, -1).split(', ').map(Number);
  const width = DETAIL_DOM_WIDTH * DETAIL_OVERLAY_SUPERSAMPLE;
  const height = DETAIL_DOM_HEIGHT * DETAIL_OVERLAY_SUPERSAMPLE;
  return [
    [0, 0],
    [width, 0],
    [0, height],
    [width, height],
  ].map(([x, y]) => {
    const denominator = m[3] * x + m[7] * y + m[15];
    return {
      x: (m[0] * x + m[4] * y + m[12]) / denominator,
      y: (m[1] * x + m[5] * y + m[13]) / denominator,
    };
  });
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

  it('打开后立即返回不会卡在收起态', async () => {
    render(
      <ArchiveShowcase title="公开档案" description="摘要" body="详情" rotation={0} zoom={1} />,
    );
    await waitFor(() => expect(runFrame).toBeTypeOf('function'));
    act(() => runFrame(0));

    fireEvent.click(screen.getByRole('button', { name: '查看详情' }));
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    expect(screen.queryByRole('group', { name: '档案正文' })).toBeNull();
    expect(screen.getByRole('button', { name: '查看详情' })).toHaveFocus();
  });

  it('三维不可用时仍能展开和关闭详情', async () => {
    modelLoad.mockRejectedValueOnce(new Error('HTTP 404'));
    render(
      <ArchiveShowcase
        title="公开档案"
        description="摘要"
        body="退化为文档流后仍可阅读的正文"
        rotation={0}
        zoom={1}
        modelUrl="/missing.glb"
      />,
    );
    await waitFor(() => expect(runFrame).toBeTypeOf('function'));
    await act(async () => {
      await Promise.resolve();
    });
    act(() => runFrame(0));
    expect(screen.getByRole('status')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: '查看详情' }));
    expect(screen.getByRole('group', { name: '档案正文' })).toHaveTextContent(
      '退化为文档流后仍可阅读的正文',
    );
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    expect(screen.queryByRole('group', { name: '档案正文' })).toBeNull();
    expect(screen.getByRole('button', { name: '查看详情' })).toHaveFocus();
  });

  it('详情展开后正文进入卡面，Esc 收起并归位焦点', async () => {
    const body = '这是一段用于检查滚动与焦点归位的详情正文。'.repeat(12);
    const { container } = render(
      <ArchiveShowcase
        title="公开档案"
        description="摘要"
        body={body}
        author="档案员"
        rotation={0}
        zoom={1}
      />,
    );
    const reading = container.querySelector('article')!;
    await waitFor(() => expect(runFrame).toBeTypeOf('function'));
    act(() => runFrame(0));

    const entry = screen.getByRole('button', { name: '查看详情' });
    fireEvent.click(entry);
    const detailBody = screen.getByRole('group', { name: '档案正文' });
    expect(detailBody).toHaveTextContent('这是一段用于检查滚动与焦点归位的详情正文。');
    expect(detailBody).toHaveFocus();

    for (let frame = 1; frame <= 90; frame++) act(() => runFrame(frame * 16));
    expect(reading.style.getPropertyValue('--archive-reading-detail')).toBe('1');
    const corners = readProjectedCorners(reading);
    const spanX =
      Math.max(...corners.map((corner) => corner.x)) -
      Math.min(...corners.map((corner) => corner.x));
    expect(spanX).toBeCloseTo(256 * DETAIL_VIEW_FILL, 0);

    fireEvent.keyDown(screen.getByRole('group', { name: '档案正文' }), { key: 'Escape' });
    expect(screen.getByRole('group', { name: '档案正文' })).toBeInTheDocument();
    for (let frame = 91; frame <= 190; frame++) act(() => runFrame(frame * 16));
    expect(screen.queryByRole('group', { name: '档案正文' })).toBeNull();
    expect(entry).toHaveFocus();
    expect(reading.style.getPropertyValue('--archive-reading-detail')).toBe('0');
  });

  it('卡匣纸面小于外框且偏心时，详情展开仍按纸面铺满并居中', async () => {
    modelLoad.mockResolvedValue({
      group: new Group(),
      paper: { x: 0.2, y: -0.15, z: 0.03, width: 1.376, height: 1.0288 },
      dispose: vi.fn(),
    });
    const { container } = render(
      <ArchiveShowcase
        title="公开档案"
        description="摘要"
        body="实际纸面占比测试正文"
        rotation={25}
        zoom={0.9}
        modelUrl="/model.glb"
      />,
    );
    const reading = container.querySelector('article')!;
    await waitFor(() => expect(runFrame).toBeTypeOf('function'));
    await act(async () => {
      await Promise.resolve();
    });
    act(() => runFrame(0));

    fireEvent.click(screen.getByRole('button', { name: '查看详情' }));
    for (let frame = 1; frame <= 90; frame++) act(() => runFrame(frame * 16));

    const corners = readProjectedCorners(reading);
    for (const corner of corners) {
      expect(corner.x).toBeGreaterThanOrEqual(0);
      expect(corner.x).toBeLessThanOrEqual(256);
      expect(corner.y).toBeGreaterThanOrEqual(0);
      expect(corner.y).toBeLessThanOrEqual(256);
    }
    const minX = Math.min(...corners.map((corner) => corner.x));
    const maxX = Math.max(...corners.map((corner) => corner.x));
    const minY = Math.min(...corners.map((corner) => corner.y));
    const maxY = Math.max(...corners.map((corner) => corner.y));
    expect(Math.max(maxX - minX, maxY - minY)).toBeCloseTo(256 * DETAIL_VIEW_FILL, 0);
    expect((minX + maxX) / 2).toBeCloseTo(128, 0);
    expect((minY + maxY) / 2).toBeCloseTo(128, 0);

    fireEvent.keyDown(screen.getByRole('group', { name: '档案正文' }), { key: 'Escape' });
    for (let frame = 91; frame <= 190; frame++) act(() => runFrame(frame * 16));
    expect(screen.queryByRole('group', { name: '档案正文' })).toBeNull();
    expect(screen.getByRole('button', { name: '查看详情' })).toHaveFocus();
  });

  it('弹性布局下视口容器带 w-full，不因绝对定位子元素塌缩为零宽', () => {
    const { container } = render(
      <ArchiveShowcase title="公开档案" description="摘要" rotation={0} zoom={1} />,
    );
    const viewport = container.querySelector('canvas')!.parentElement!;
    expect(viewport.className.split(/\s+/)).toContain('w-full');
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
      for (const corner of readProjectedCorners(reading)) {
        expect(corner.x).toBeGreaterThanOrEqual(0);
        expect(corner.x).toBeLessThanOrEqual(256);
        expect(corner.y).toBeGreaterThanOrEqual(0);
        expect(corner.y).toBeLessThanOrEqual(256);
      }
      act(() => runFrame(index * 32 + 16));
      expect(draw).toHaveBeenCalledTimes(index + 1);
    }
  });
});
