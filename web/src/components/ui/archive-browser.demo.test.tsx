import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { controls } from './registry';

vi.mock('./archive-showcase', () => ({
  ArchiveShowcase: ({ description, modelUrl }: { description: string; modelUrl?: string }) => (
    <article data-model-url={modelUrl}>{description}</article>
  ),
}));

function renderDemo(id: string) {
  const { Demo } = controls.find((control) => control.id === `archive-browser/${id}`)!;
  return render(<Demo />);
}

it('注册的多档案默认示例接通分页、排序和数据更新', () => {
  renderDemo('default');
  fireEvent.keyDown(screen.getByRole('button', { name: '选择 档案 8' }), { key: 'End' });
  expect(screen.getByText('第 2 / 2 页')).toBeVisible();
  expect(screen.getByRole('button', { name: '选择 档案 1' })).toHaveFocus();
  fireEvent.click(screen.getByRole('button', { name: '移除所选示例' }));
  expect(screen.getByText('已选档案：档案 8')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '重置示例' }));
  fireEvent.click(screen.getByRole('button', { name: '按标题排序' }));
  fireEvent.click(screen.getByRole('button', { name: '上一页' }));
  expect(screen.getByRole('button', { name: '选择 档案 1' })).toBeVisible();
});

it('注册的多档案空态示例显示空列表', () => {
  renderDemo('empty');
  expect(screen.getByText('暂无档案')).toBeVisible();
  expect(screen.queryByRole('navigation', { name: '档案分页' })).toBeNull();
});

it('注册的模型失败示例传递失败 URL 并保留正文和选择', () => {
  const { container } = renderDemo('model-error');
  expect(container.querySelector('article')).toHaveAttribute(
    'data-model-url',
    `${import.meta.env.BASE_URL}archive/missing.glb`,
  );
  expect(screen.getByText(/使用选择按钮或方向键切换档案/)).toBeVisible();
  expect(screen.getByRole('button', { name: '选择 档案 8' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

it('注册的无效档案示例报告重复 ID', () => {
  renderDemo('invalid');
  expect(screen.getByRole('alert')).toHaveTextContent('档案数据无效');
  expect(screen.queryByRole('navigation', { name: '档案分页' })).toBeNull();
});
