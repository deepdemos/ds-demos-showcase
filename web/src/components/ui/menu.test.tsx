import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router';
import { describe, expect, test, vi } from 'vitest';
import { Menu } from './menu';

function renderMenu(onSelect = vi.fn()) {
  return render(
    <MemoryRouter>
      <Menu
        ariaLabel="测试菜单"
        label="Alice"
        items={[
          { id: 'a', label: '资料', onSelect: () => onSelect('资料') },
          { id: 'b', label: '偏好', onSelect: () => onSelect('偏好') },
          { id: 'c', label: '登出', danger: true, onSelect: () => onSelect('登出') },
        ]}
      />
    </MemoryRouter>,
  );
}

describe('Menu', () => {
  test('pill 只给触发器加圆角类：放进胶囊容器时圆角跟随容器', () => {
    const { rerender } = renderMenu();
    const trigger = () => screen.getByRole('button', { name: 'Alice' });
    expect(trigger().className).not.toContain('triggerPill');

    rerender(
      <MemoryRouter>
        <Menu ariaLabel="测试菜单" label="Alice" pill items={[]} />
      </MemoryRouter>,
    );
    expect(trigger().className).toContain('triggerPill');
    expect(trigger().className).toContain('trigger');
  });

  test('点击触发按钮打开菜单，选择后关闭', () => {
    const onSelect = vi.fn();
    renderMenu(onSelect);
    fireEvent.click(screen.getByRole('button', { name: 'Alice' }));
    expect(screen.getByRole('menu', { name: '测试菜单' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: '资料' }));
    expect(onSelect).toHaveBeenCalledWith('资料');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  test('Escape 关闭菜单并把焦点还给触发按钮', () => {
    renderMenu();
    const trigger = screen.getByRole('button', { name: 'Alice' });
    fireEvent.click(trigger);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(trigger).toHaveFocus();
  });

  test('支持上下箭头与 Home/End 键盘导航', () => {
    renderMenu();
    const trigger = screen.getByRole('button', { name: 'Alice' });
    fireEvent.click(trigger);

    const first = screen.getByRole('menuitem', { name: '资料' });
    const second = screen.getByRole('menuitem', { name: '偏好' });
    const last = screen.getByRole('menuitem', { name: '登出' });
    expect(first).toHaveFocus();

    const menu = screen.getByRole('menu', { name: '测试菜单' });
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(second).toHaveFocus();

    fireEvent.keyDown(menu, { key: 'End' });
    expect(last).toHaveFocus();

    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(first).toHaveFocus();

    fireEvent.keyDown(menu, { key: 'ArrowUp' });
    expect(last).toHaveFocus();

    fireEvent.keyDown(menu, { key: 'Home' });
    expect(first).toHaveFocus();
  });

  test('路由变化时自动关闭已打开的菜单', () => {
    const onOpenChange = vi.fn();
    function Harness() {
      const navigate = useNavigate();
      return (
        <>
          <Menu
            ariaLabel="测试菜单"
            label="Alice"
            onOpenChange={onOpenChange}
            items={[{ id: 'a', label: '资料', to: '/me/demos' }]}
          />
          <button type="button" onClick={() => navigate('/models')}>
            跳到模型页
          </button>
        </>
      );
    }

    render(
      <MemoryRouter initialEntries={['/demos']}>
        <Harness />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Alice' }));
    expect(screen.getByRole('menu', { name: '测试菜单' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '跳到模型页' }));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });
});
