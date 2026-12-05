import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { Checkbox } from './checkbox';

describe('Checkbox', () => {
  test('支持 label、checked 与 onChange 回调', () => {
    const onChange = vi.fn();
    render(<Checkbox label="公开作品" checked={false} indeterminate={false} onChange={onChange} />);
    const box = screen.getByRole('checkbox', { name: '公开作品' });
    expect(box).not.toBeChecked();
    fireEvent.click(box);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  test('正确同步 DOM indeterminate 属性', () => {
    const { rerender } = render(<Checkbox label="全选" indeterminate />);
    const box = screen.getByRole('checkbox', { name: '全选' }) as HTMLInputElement;
    expect(box.indeterminate).toBe(true);

    rerender(<Checkbox label="全选" indeterminate={false} />);
    expect(box.indeterminate).toBe(false);
  });

  test('禁用态透传给原生 checkbox', () => {
    render(<Checkbox label="不可改" disabled indeterminate={false} />);
    expect(screen.getByRole('checkbox', { name: '不可改' })).toBeDisabled();
  });
});
