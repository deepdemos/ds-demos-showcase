import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { Pagination } from './pagination';

describe('Pagination', () => {
  test('总页数小于 1 时不渲染', () => {
    const { container } = render(<Pagination page={1} pageCount={0} onPageChange={vi.fn()} />);
    expect(container.firstChild).toBeNull();
  });

  test('第 1 页时首页与上一页禁用，末页时下一页与末页禁用', () => {
    const { rerender } = render(<Pagination page={1} pageCount={5} onPageChange={vi.fn()} />);
    expect(screen.getByRole('button', { name: '首页' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '上一页' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '下一页' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '末页' })).toBeEnabled();
    expect(screen.getByText('第 1 / 5 页')).toBeInTheDocument();

    rerender(<Pagination page={5} pageCount={5} onPageChange={vi.fn()} />);
    expect(screen.getByRole('button', { name: '首页' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '上一页' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '下一页' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '末页' })).toBeDisabled();
  });

  test('点击翻页触发对应页码回调', () => {
    const onPageChange = vi.fn();
    render(<Pagination page={3} pageCount={7} onPageChange={onPageChange} />);
    fireEvent.click(screen.getByRole('button', { name: '首页' }));
    fireEvent.click(screen.getByRole('button', { name: '上一页' }));
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    fireEvent.click(screen.getByRole('button', { name: '末页' }));
    expect(onPageChange.mock.calls).toEqual([[1], [2], [4], [7]]);
  });
});
