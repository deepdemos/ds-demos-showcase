import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, test, vi } from 'vitest';
import { NavList } from './nav-list';

describe('NavList', () => {
  test('链接项用 aria-current 标当前页', () => {
    render(
      <MemoryRouter initialEntries={['/demos']}>
        <NavList
          ariaLabel="导航"
          items={[
            { id: 'demos', label: '作品库', to: '/demos' },
            { id: 'rankings', label: '排行榜', to: '/rankings' },
          ]}
        />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: '作品库' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: '排行榜' })).not.toHaveAttribute('aria-current');
  });

  test('按钮项用 activeId 标当前页并可点击', () => {
    const onSelect = vi.fn();
    render(
      <MemoryRouter>
        <NavList
          ariaLabel="导航"
          activeId="b"
          orientation="vertical"
          items={[
            { id: 'a', label: '甲', onSelect },
            { id: 'b', label: '乙', onSelect },
          ]}
        />
      </MemoryRouter>,
    );
    expect(screen.getByRole('button', { name: '乙' })).toHaveAttribute('aria-current', 'page');
    fireEvent.click(screen.getByRole('button', { name: '甲' }));
    expect(onSelect).toHaveBeenCalled();
  });

  test('有未读角标时正确渲染并在大于 99 时截断为 99+', () => {
    render(
      <MemoryRouter>
        <NavList
          ariaLabel="通知导航"
          items={[
            { id: 'n1', label: '通知', to: '/me/notifications', badge: 5 },
            { id: 'n2', label: '待办', to: '/admin/inbox', badge: 120 },
          ]}
        />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: /通知/ })).toHaveTextContent('5');
    expect(screen.getByRole('link', { name: /待办/ })).toHaveTextContent('99+');
  });
});
