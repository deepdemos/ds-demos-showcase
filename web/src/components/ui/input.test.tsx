import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { Input } from './input';

describe('Input', () => {
  test('默认占满父容器宽度，显式 size 优先于 fullWidth', () => {
    const { container, rerender } = render(<Input aria-label="默认" />);
    expect(container.querySelector('[data-size="FULL"]')).not.toBeNull();

    rerender(<Input fullWidth size="S" aria-label="小号" />);
    expect(container.querySelector('[data-size="S"]')).not.toBeNull();

    rerender(<Input fullWidth={false} aria-label="中号" />);
    expect(container.querySelector('[data-size="M"]')).not.toBeNull();
  });

  test('支持 label 关联与输入回调', () => {
    const onChange = vi.fn();
    render(<Input label="邮箱" value="" onChange={onChange} />);
    const input = screen.getByLabelText('邮箱');
    fireEvent.change(input, { target: { value: 'a@example.com' } });
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  test('错误态设置 aria-invalid 并通过 aria-describedby 关联提示', () => {
    render(<Input aria-label="用户名" error="用户名已被占用" />);
    const input = screen.getByLabelText('用户名');
    const alert = screen.getByRole('alert');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(alert).toHaveTextContent('用户名已被占用');
    expect(input.getAttribute('aria-describedby')).toBe(alert.id);
  });

  test('禁用态透传给原生 input', () => {
    render(<Input aria-label="只读" disabled />);
    expect(screen.getByLabelText('只读')).toBeDisabled();
  });
});
