import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  ArchiveStartupOverlay,
  STARTUP_HIDE_DURATION_MS,
  STARTUP_REVEAL_DURATION_MS,
} from './ArchiveStartupOverlay';
import styles from './ArchiveStartupOverlay.module.css';

function mockRafClock() {
  let now = 1000;
  let nextId = 1;
  const callbacks = new Map<number, FrameRequestCallback>();

  const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => now);
  const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    const id = nextId++;
    callbacks.set(id, cb);
    return id;
  });
  const cafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
    callbacks.delete(id);
  });

  const advance = (ms: number) => {
    now += ms;
    const pending = [...callbacks.entries()];
    callbacks.clear();
    for (const [, cb] of pending) {
      cb(now);
    }
  };

  return {
    advance,
    restore: () => {
      perfSpy.mockRestore();
      rafSpy.mockRestore();
      cafSpy.mockRestore();
    },
  };
}

describe('ArchiveStartupOverlay', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('加载态把加载细线渲染在顶部左侧容器内并生成微蚀刻遮罩，完成溶解后触发 onFadeComplete', () => {
    const clock = mockRafClock();
    const onFadeComplete = vi.fn();

    try {
      const { rerender, container } = render(
        <ArchiveStartupOverlay
          phase="loading"
          visible
          fading={false}
          hideControls
          reducedMotion={false}
          revealOnMount
          onEnter={vi.fn()}
          onFadeComplete={onFadeComplete}
        />,
      );

      const root = container.querySelector<HTMLElement>('#loading');
      expect(root).not.toBeNull();
      expect(root?.className).toContain(styles.loading);
      expect(root?.dataset.entry).toBe('loading');
      expect(root?.dataset.dissolving).toBe('true');

      const header = container.querySelector<HTMLElement>('.loading-header');
      const bar = container.querySelector<HTMLElement>(`.${styles.loadingBar}`);
      expect(header).not.toBeNull();
      expect(bar).not.toBeNull();
      expect(header).toContainElement(bar);
      expect(header?.textContent).toBe('');
      expect(header?.querySelector('svg.clean-dissolve-defs')).not.toBeNull();
      expect(bar?.style.getPropertyValue('mask-image')).toMatch(/^url\(["']?#surface-mist-/);
      expect(screen.queryByRole('button')).not.toBeInTheDocument();

      // 完成入场溶解
      act(() => {
        clock.advance(STARTUP_REVEAL_DURATION_MS + 20);
      });
      expect(root?.dataset.dissolving).toBe('false');
      expect(onFadeComplete).not.toHaveBeenCalled();

      // 场景就绪后触发退场溶解：加载细线与暖纸底幕同步溶解消散
      rerender(
        <ArchiveStartupOverlay
          phase="started"
          visible
          fading
          hideControls
          reducedMotion={false}
          revealOnMount
          onEnter={vi.fn()}
          onFadeComplete={onFadeComplete}
        />,
      );

      expect(root?.dataset.dissolving).toBe('true');
      expect(bar?.style.getPropertyValue('mask-image')).toMatch(/^url\(["']?#surface-mist-/);

      const backdrop = container.querySelector<HTMLElement>(`.${styles.loadingBackdrop}`);
      expect(backdrop).not.toBeNull();

      // 溶解中途底幕开始透明过渡
      act(() => {
        clock.advance(Math.round(STARTUP_HIDE_DURATION_MS * 0.55));
      });
      const columns = backdrop!.querySelectorAll('span');
      expect(columns).toHaveLength(9);
      expect(Number(columns[8].style.opacity)).toBeLessThan(Number(columns[4].style.opacity));
      expect(Number(columns[4].style.opacity)).toBeLessThan(Number(columns[0].style.opacity));
      expect(Number(backdrop?.style.opacity)).toBeGreaterThan(0);
      expect(Number(backdrop?.style.opacity)).toBeLessThan(1);
      expect(onFadeComplete).not.toHaveBeenCalled();

      // 溶解结束锁定透明态并回调完成
      act(() => {
        clock.advance(STARTUP_HIDE_DURATION_MS);
      });
      expect(onFadeComplete).toHaveBeenCalledTimes(1);
      expect(backdrop?.style.opacity).toBe('0');
      expect(header?.style.opacity).toBe('0');
      expect(root?.dataset.dissolving).toBe('false');
    } finally {
      clock.restore();
    }
  });

  test('减少动态效果时跳过溶解并立即完成退场', () => {
    const onFadeComplete = vi.fn();

    const { rerender, container } = render(
      <ArchiveStartupOverlay
        phase="loading"
        visible
        fading={false}
        hideControls
        reducedMotion
        revealOnMount
        onEnter={vi.fn()}
        onFadeComplete={onFadeComplete}
      />,
    );

    const root = container.querySelector<HTMLElement>('#loading');
    expect(root?.dataset.dissolving).toBe('false');
    const veil = container.querySelector(`.${styles.paperVeil}`);
    expect(veil?.querySelectorAll('span')).toHaveLength(9);
    expect(container.querySelector(`.${styles.paperEntry}`)).toBeNull();

    rerender(
      <ArchiveStartupOverlay
        phase="started"
        visible
        fading
        hideControls
        reducedMotion
        revealOnMount
        onEnter={vi.fn()}
        onFadeComplete={onFadeComplete}
      />,
    );

    expect(onFadeComplete).toHaveBeenCalledTimes(1);
  });

  test('skipInitialStartupReveal 接力时跳过重复入场溶解，但仍执行退场溶解', () => {
    const clock = mockRafClock();
    const onFadeComplete = vi.fn();

    try {
      const { rerender, container } = render(
        <ArchiveStartupOverlay
          phase="loading"
          visible
          fading={false}
          hideControls
          reducedMotion={false}
          revealOnMount={false}
          onEnter={vi.fn()}
          onFadeComplete={onFadeComplete}
        />,
      );

      const root = container.querySelector<HTMLElement>('#loading');
      expect(root?.dataset.dissolving).toBe('false');

      rerender(
        <ArchiveStartupOverlay
          phase="started"
          visible
          fading
          hideControls
          reducedMotion={false}
          revealOnMount={false}
          onEnter={vi.fn()}
          onFadeComplete={onFadeComplete}
        />,
      );

      expect(root?.dataset.dissolving).toBe('true');
      act(() => {
        clock.advance(STARTUP_HIDE_DURATION_MS + 20);
      });
      expect(onFadeComplete).toHaveBeenCalledTimes(1);
    } finally {
      clock.restore();
    }
  });
});
