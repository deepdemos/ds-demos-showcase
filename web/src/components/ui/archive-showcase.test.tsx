import { render, screen, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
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
