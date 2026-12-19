import { StrictMode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import styles from './archive/components/archive-showcase/ArchiveStartupOverlay.module.css';
import { ArchiveShowcase } from './archive-showcase';

const scene = vi.hoisted(() => ({
  onError: vi.fn(),
}));

vi.mock('./archive', async () => {
  const React = await import('react');
  return {
    ArchiveShowcase: (props: { onError?: (error: unknown) => void }) => {
      React.useEffect(() => {
        const error = new Error('WebGL unavailable');
        scene.onError(error);
        props.onError?.(error);
      }, [props]);
      return React.createElement('div', null, 'broken scene');
    },
  };
});

function mockDocumentHidden(initial: boolean) {
  let hidden = initial;
  const ownDescriptor = Object.getOwnPropertyDescriptor(document, 'hidden');
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    get: () => hidden,
  });
  return {
    set(next: boolean) {
      hidden = next;
      document.dispatchEvent(new Event('visibilitychange'));
    },
    restore() {
      if (ownDescriptor) Object.defineProperty(document, 'hidden', ownDescriptor);
      else delete (document as { hidden?: boolean }).hidden;
    },
  };
}

test('场景错误显示中文 fallback 并保留作品库入口', async () => {
  const onError = vi.fn();

  render(
    <ArchiveShowcase
      records={[
        {
          id: 'example',
          title: '示例作品',
          source: 'https://example.test/demos/example',
        },
      ]}
      onError={onError}
    />,
  );

  expect(await screen.findByText('档案场景不可用')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: '返回作品库' })).toHaveAttribute('href', '/demos');
  await waitFor(() => expect(onError).toHaveBeenCalled());
});

test('加载时九列暖纸从右向左揭开，结束后移除，减弱动效时跳过', async () => {
  const view = render(<ArchiveShowcase records={[]} loading />);
  const columns = view.container.querySelectorAll<HTMLElement>(`.${styles.paperEntry} span`);
  expect(view.container.querySelector('.loading-header')?.textContent).toBe('');
  expect(columns).toHaveLength(9);
  expect(columns[8].style.animationDelay).toBe('0ms');
  expect(columns[0].style.animationDelay).toBe('320ms');
  // jsdom 缺少 AnimationEvent 时，React 18 监听带前缀的结束事件。
  const event = 'AnimationEvent' in window ? 'animationend' : 'webkitAnimationEnd';
  fireEvent(columns[0], new Event(event, { bubbles: true }));
  await waitFor(() => expect(columns[0]).not.toBeInTheDocument());
  view.unmount();
  const reduced = render(<ArchiveShowcase records={[]} loading reducedMotion />);
  expect(reduced.container.querySelector(`.${styles.paperEntry}`)).toBeNull();
});

test('系统减少动态效果且未显式传 reducedMotion 时，不挂载九列入场层', async () => {
  const original = window.matchMedia;
  window.matchMedia = ((query: string) => ({
    matches: query === '(prefers-reduced-motion: reduce)',
  })) as typeof window.matchMedia;
  try {
    const view = render(<ArchiveShowcase records={[]} loading />);
    expect(view.container.querySelector(`.${styles.paperEntry}`)).toBeNull();
    expect(screen.getByRole('status', { name: '正在加载档案场景' })).toBeInTheDocument();
    view.unmount();
    const explicitFalse = render(<ArchiveShowcase records={[]} loading reducedMotion={false} />);
    expect(explicitFalse.container.querySelector(`.${styles.paperEntry}`)).toBeNull();
    explicitFalse.unmount();
    const suspense = render(
      <ArchiveShowcase
        records={[
          { id: 'example', title: '示例作品', source: 'https://example.test/demos/example' },
        ]}
      />,
    );
    expect(suspense.container.querySelector(`.${styles.paperEntry}`)).toBeNull();
    expect(await screen.findByText('档案场景不可用')).toBeInTheDocument();
    expect(suspense.container.querySelector(`.${styles.paperEntry}`)).toBeNull();
    suspense.unmount();
  } finally {
    window.matchMedia = original;
  }
});

test('页面隐藏后清理九列节点，恢复可见不重播', async () => {
  const view = render(<ArchiveShowcase records={[]} loading />);
  expect(view.container.querySelector(`.${styles.paperEntry}`)).not.toBeNull();
  const hidden = mockDocumentHidden(false);
  try {
    act(() => hidden.set(true));
    await waitFor(() => expect(view.container.querySelector(`.${styles.paperEntry}`)).toBeNull());
    act(() => hidden.set(false));
    view.rerender(<ArchiveShowcase records={[]} loading />);
    expect(view.container.querySelector(`.${styles.paperEntry}`)).toBeNull();
  } finally {
    hidden.restore();
  }
});

test('初始页面隐藏时不挂载九列入场层', () => {
  const hidden = mockDocumentHidden(true);
  try {
    const view = render(<ArchiveShowcase records={[]} loading />);
    expect(view.container.querySelector(`.${styles.paperEntry}`)).toBeNull();
    view.unmount();
  } finally {
    hidden.restore();
  }
});

test('九列暖纸动画被取消后立即移除，不等待 animationend', async () => {
  const view = render(<ArchiveShowcase records={[]} loading />);
  const columns = view.container.querySelectorAll<HTMLElement>(`.${styles.paperEntry} span`);
  expect(columns).toHaveLength(9);
  fireEvent(columns[0], new Event('animationcancel'));
  await waitFor(() => expect(view.container.querySelector(`.${styles.paperEntry}`)).toBeNull());
});

test('入场期间系统切换为减少动态效果时移除九列节点', async () => {
  const original = window.matchMedia;
  let matches = false;
  const listeners = new Set<() => void>();
  window.matchMedia = ((query: string) => ({
    get matches() {
      return query === '(prefers-reduced-motion: reduce)' ? matches : false;
    },
    media: query,
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  })) as unknown as typeof window.matchMedia;
  try {
    const view = render(<ArchiveShowcase records={[]} loading />);
    expect(view.container.querySelector(`.${styles.paperEntry}`)).not.toBeNull();
    act(() => {
      matches = true;
      listeners.forEach((listener) => listener());
    });
    await waitFor(() => expect(view.container.querySelector(`.${styles.paperEntry}`)).toBeNull());
    act(() => {
      matches = false;
      listeners.forEach((listener) => listener());
    });
    expect(view.container.querySelector(`.${styles.paperEntry}`)).toBeNull();
    view.unmount();
  } finally {
    window.matchMedia = original;
  }
});

test('显式 reducedMotion 关闭再打开后不重播九列入场层', () => {
  const view = render(<ArchiveShowcase records={[]} loading />);
  expect(view.container.querySelector(`.${styles.paperEntry}`)).not.toBeNull();
  view.rerender(<ArchiveShowcase records={[]} loading reducedMotion />);
  expect(view.container.querySelector(`.${styles.paperEntry}`)).toBeNull();
  view.rerender(<ArchiveShowcase records={[]} loading reducedMotion={false} />);
  expect(view.container.querySelector(`.${styles.paperEntry}`)).toBeNull();
});

test('StrictMode 模拟重挂后加载细线仍完成一次显现', () => {
  const view = render(
    <StrictMode>
      <ArchiveShowcase records={[]} loading />
    </StrictMode>,
  );
  const root = view.container.querySelector<HTMLElement>('[data-entry="loading"]');
  expect(root?.dataset.dissolving).toBe('true');
});
