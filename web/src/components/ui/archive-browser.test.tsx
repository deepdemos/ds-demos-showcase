import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { expect, it, vi } from 'vitest';
import {
  ArchiveBrowser,
  type ArchiveBrowseRecord,
  type ArchiveBrowseSort,
} from './archive-browser';
import { ARCHIVE_PAGE_SIZE } from './archive/browse-data';

vi.mock('./archive-showcase', () => ({
  ArchiveShowcase: ({ title }: { title: string }) => (
    <div data-testid="archive-preview">{title}</div>
  ),
}));

const records = Array.from({ length: 8 }, (_, index) => ({
  id: `record-${index}`,
  title: `档案 ${index}`,
  author: index === 0 ? '' : 'anonymous',
  downloads: index === 0 ? 0 : undefined,
}));

function Controlled({
  items = records,
  sort = 'input',
}: {
  items?: ArchiveBrowseRecord[];
  sort?: ArchiveBrowseSort;
}) {
  const [selectedId, onSelect] = useState<string | null>('record-0');
  return (
    <>
      <output aria-label="当前 ID">{selectedId ?? '无'}</output>
      <ArchiveBrowser records={items} selectedId={selectedId} onSelect={onSelect} sort={sort} />
    </>
  );
}

it('多卡点击和方向键选择同步受控 ID 与焦点', () => {
  render(<Controlled />);
  expect(screen.getAllByTestId('archive-preview')).toHaveLength(ARCHIVE_PAGE_SIZE);
  expect(screen.getByText('作者：未署名 · 下载 0')).toBeVisible();
  const second = screen.getByRole('button', { name: '选择 档案 1' });
  fireEvent.click(second);
  expect(screen.getByLabelText('当前 ID')).toHaveTextContent('record-1');
  expect(second).toHaveAttribute('aria-pressed', 'true');
  expect(second).toHaveFocus();
  fireEvent.keyDown(second, { key: 'ArrowRight' });
  expect(screen.getByRole('button', { name: '选择 档案 2' })).toHaveFocus();
  fireEvent.keyDown(screen.getByRole('button', { name: '选择 档案 2' }), { key: 'ArrowUp' });
  expect(second).toHaveFocus();
});

it('跨页键盘和分页操作只挂载当前页，首尾键落到边界', () => {
  render(<Controlled />);
  fireEvent.keyDown(screen.getByRole('button', { name: '选择 档案 0' }), { key: 'End' });
  const last = screen.getByRole('button', { name: '选择 档案 7' });
  expect(last).toHaveFocus();
  expect(screen.getAllByTestId('archive-preview')).toHaveLength(2);
  expect(screen.getByRole('button', { name: '下一页' })).toBeDisabled();
  fireEvent.keyDown(last, { key: 'ArrowRight' });
  expect(last).toHaveAttribute('aria-pressed', 'true');
  fireEvent.keyDown(last, { key: 'Home' });
  expect(screen.getByRole('button', { name: '选择 档案 0' })).toHaveFocus();
  fireEvent.click(screen.getByRole('button', { name: '下一页' }));
  expect(screen.getByRole('button', { name: '选择 档案 6' })).toHaveFocus();
  fireEvent.click(screen.getByRole('button', { name: '上一页' }));
  expect(screen.getByRole('button', { name: '选择 档案 0' })).toHaveFocus();
});

it('排序与更新保留稳定 ID，所选删除后回到首项，清空后回报 null', () => {
  const { rerender } = render(<Controlled />);
  fireEvent.click(screen.getByRole('button', { name: '选择 档案 2' }));
  const reversed = [...records].reverse();
  rerender(<Controlled items={reversed} sort="title" />);
  expect(screen.getByLabelText('当前 ID')).toHaveTextContent('record-2');
  rerender(
    <Controlled
      items={reversed.map((item) =>
        item.id === 'record-2' ? { ...item, title: '更新标题' } : item,
      )}
    />,
  );
  expect(screen.getByText('已选档案：更新标题')).toBeVisible();
  rerender(<Controlled items={reversed.filter((item) => item.id !== 'record-2')} />);
  expect(screen.getByLabelText('当前 ID')).toHaveTextContent('record-7');
  rerender(<Controlled items={[]} />);
  expect(screen.getByText('暂无档案')).toBeVisible();
  expect(screen.getByLabelText('当前 ID')).toHaveTextContent('无');
  expect(screen.queryByTestId('archive-preview')).toBeNull();
});

it('无效 ID 输入显示错误并清理选择，不渲染重复场景', () => {
  render(<Controlled items={[records[0], records[0]]} />);
  expect(screen.getByRole('alert')).toHaveTextContent('ID 必须非空且唯一');
  expect(screen.getByLabelText('当前 ID')).toHaveTextContent('无');
  expect(screen.queryByTestId('archive-preview')).toBeNull();
});

it('移除键盘所选记录后焦点迁移到首项', () => {
  const { rerender } = render(<Controlled />);
  fireEvent.keyDown(screen.getByRole('button', { name: '选择 档案 0' }), { key: 'End' });
  expect(screen.getByRole('button', { name: '选择 档案 7' })).toHaveFocus();
  rerender(<Controlled items={records.filter((item) => item.id !== 'record-7')} />);
  const first = screen.getByRole('button', { name: '选择 档案 0' });
  expect(first).toHaveFocus();
  fireEvent.keyDown(first, { key: 'ArrowRight' });
  expect(screen.getByRole('button', { name: '选择 档案 1' })).toHaveFocus();
});

it('外部操作持有焦点时数据更新不抢走焦点', () => {
  const view = (items: ArchiveBrowseRecord[]) => (
    <>
      <button type="button">外部操作</button>
      <Controlled items={items} />
    </>
  );
  const { rerender } = render(view(records));
  fireEvent.keyDown(screen.getByRole('button', { name: '选择 档案 0' }), { key: 'End' });
  rerender(view(records));
  const external = screen.getByRole('button', { name: '外部操作' });
  external.focus();
  rerender(view(records.filter((item) => item.id !== 'record-7')));
  expect(external).toHaveFocus();
  const first = screen.getByRole('button', { name: '选择 档案 0' });
  first.focus();
  fireEvent.keyDown(first, { key: 'Home' });
  external.focus();
  rerender(view(records.slice(0, 6)));
  expect(external).toHaveFocus();
});
