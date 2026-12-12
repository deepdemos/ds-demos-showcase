import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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
