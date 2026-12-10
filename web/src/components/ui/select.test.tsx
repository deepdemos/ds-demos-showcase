import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { Select } from './select';

const OPTIONS = [
  { value: 'web', label: '网页作品' },
  { value: 'zip', label: '压缩包作品' },
];

describe('Select', () => {
  test('渲染选项并触发 onChange', () => {
    const onChange = vi.fn();
    render(<Select value="web" options={OPTIONS} onChange={onChange} ariaLabel="作品类型" />);
    const select = screen.getByLabelText('作品类型');
    fireEvent.change(select, { target: { value: 'zip' } });
    expect(onChange).toHaveBeenCalledWith('zip');
  });

  test('空值搭配 placeholder 时标示占位态', () => {
    render(
      <Select
        value=""
        options={OPTIONS}
        onChange={() => {}}
        ariaLabel="作品类型"
        placeholder="请选择作品类型"
      />,
    );
    const select = screen.getByLabelText('作品类型');
    expect(select).toHaveAttribute('data-placeholder', 'true');
  });

  test('错误态设置 aria-invalid 并关联 alert 提示', () => {
    render(
      <Select
        value=""
        options={OPTIONS}
        onChange={() => {}}
        ariaLabel="作品类型"
        error="请选择作品类型"
      />,
    );
    const select = screen.getByLabelText('作品类型');
    const alert = screen.getByRole('alert');
    expect(select).toHaveAttribute('aria-invalid', 'true');
    expect(alert).toHaveTextContent('请选择作品类型');
    expect(select.getAttribute('aria-describedby')).toBe(alert.id);
  });

  test('fullWidth=false 挂载紧凑类，不撑满横向工具栏', () => {
    const { container, rerender } = render(
      <Select value="web" options={OPTIONS} onChange={() => {}} ariaLabel="作品类型" />,
    );
    expect((container.firstChild as HTMLElement).className).not.toContain('compact');

    rerender(
      <Select
        value="web"
        options={OPTIONS}
        onChange={() => {}}
        ariaLabel="作品类型"
        fullWidth={false}
      />,
    );
    expect((container.firstChild as HTMLElement).className).toContain('compact');
  });
});
