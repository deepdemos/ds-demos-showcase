import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { Button } from './button';

describe('Button', () => {
  test('默认 type 为 button，不会在表单里误触提交', () => {
    render(<Button>默认按钮</Button>);
    expect(screen.getByRole('button', { name: '默认按钮' })).toHaveAttribute('type', 'button');
  });

  test('支持显式传入 submit 与状态属性，且不向 DOM 透传未知属性警告', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      render(
        <Button type="submit" primary danger active inline ghost>
          提交
        </Button>,
      );
      const btn = screen.getByRole('button', { name: '提交' });
      expect(btn).toHaveAttribute('type', 'submit');
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  test('pill 只加一个圆角类：放进胶囊容器的按钮，行为与默认按钮一致', () => {
    const onClick = vi.fn();
    const { rerender } = render(<Button onClick={onClick}>登录</Button>);
    const plain = screen.getByRole('button', { name: '登录' }).className;

    rerender(
      <Button pill onClick={onClick}>
        登录
      </Button>,
    );
    const pill = screen.getByRole('button', { name: '登录' });
    expect(pill.className).toContain('pill');
    expect(pill.className.replace(/\S*pill\S*/, '').trim()).toBe(plain);
    fireEvent.click(pill);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  test('disabled 或 loader 时禁用点击并标注 aria-busy', () => {
    const onClick = vi.fn();
    const { rerender } = render(
      <Button disabled onClick={onClick}>
        保存
      </Button>,
    );
    const btn = screen.getByRole('button', { name: '保存' });
    expect(btn).toBeDisabled();
    fireEvent.click(btn);
    expect(onClick).not.toHaveBeenCalled();

    rerender(
      <Button loader onClick={onClick}>
        保存
      </Button>,
    );
    const busyBtn = screen.getByRole('button', { name: '保存' });
    expect(busyBtn).toBeDisabled();
    expect(busyBtn).toHaveAttribute('aria-busy', 'true');
  });

  test('传入 href 时渲染链接并在禁用时阻止跳转', () => {
    const onClick = vi.fn();
    const { rerender } = render(
      <Button href="/demos" onClick={onClick}>
        去作品库
      </Button>,
    );
    const link = screen.getByRole('link', { name: '去作品库' });
    expect(link).toHaveAttribute('href', '/demos');

    rerender(
      <Button href="/demos" disabled onClick={onClick}>
        去作品库
      </Button>,
    );
    const disabledLink = screen.getByText('去作品库').closest('a');
    expect(disabledLink).toHaveAttribute('aria-disabled', 'true');
    expect(disabledLink).not.toHaveAttribute('href');
    if (disabledLink) fireEvent.click(disabledLink);
    expect(onClick).not.toHaveBeenCalled();
  });
});
