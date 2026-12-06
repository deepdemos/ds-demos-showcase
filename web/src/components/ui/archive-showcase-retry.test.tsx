import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { ArchiveShowcase } from './archive-showcase';

const loader = vi.hoisted(() => ({
  ready: false,
  attempts: 0,
}));

vi.mock('./archive', async () => {
  loader.attempts += 1;
  if (!loader.ready) throw new Error('dynamic import rejected');
  const React = await import('react');
  return {
    ArchiveShowcase: () => React.createElement('div', null, 'scene recovered'),
  };
});

test('首次动态导入失败后，重试创建新 lazy 加载器并成功挂载', async () => {
  loader.ready = false;
  loader.attempts = 0;

  render(
    <ArchiveShowcase
      records={[
        {
          id: 'example',
          title: '示例作品',
          source: 'https://example.test/demos/example',
        },
      ]}
    />,
  );

  expect(await screen.findByText('档案场景不可用')).toBeInTheDocument();
  expect(loader.attempts).toBe(1);

  loader.ready = true;
  fireEvent.click(screen.getByRole('button', { name: '重试' }));

  expect(await screen.findByText('scene recovered')).toBeInTheDocument();
  expect(loader.attempts).toBe(2);
});
