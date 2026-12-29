import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { Me } from '@/api';
import { getUnreadNotificationCount } from '@/api';
import { AppShell } from './AppShell';
import type { PageEntry } from './routes';

const auth = vi.hoisted(() => ({
  me: null as Me | null,
  isLoading: false,
  signOut: vi.fn(),
}));

const preload = vi.hoisted(() => ({
  requestExplorePreload: vi.fn(),
}));

vi.mock('@/features/explore/preload', () => ({
  requestExplorePreload: preload.requestExplorePreload,
}));

vi.mock('@/features/auth/AuthContext', () => ({
  useAuth: () => ({
    ...auth,
    setMe: vi.fn(),
    isError: false,
  }),
}));

vi.mock('@/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api')>();
  return { ...actual, getUnreadNotificationCount: vi.fn() };
});

function me(permissions: string[] = []): Me {
  return {
    sub: 'u1',
    username: 'alice',
    displayName: 'Alice',
    email: 'a@example.com',
    role: 'user',
    status: 'active',
    level: 0,
    createdAt: '2026-01-01T00:00:00+08:00',
    permissions,
  } as Me;
}

function renderShell(initialPath = '/', entries?: readonly PageEntry[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialPath]}>
        <Routes>
          <Route element={<AppShell entries={entries} />}>
            <Route path="/" element={<div>正文</div>} />
            <Route path="/explore" element={<div>探索正文</div>} />
            <Route path="/full-canvas" element={<div>全屏画布</div>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  preload.requestExplorePreload.mockReset();
  auth.me = me();
  auth.isLoading = false;
  vi.mocked(getUnreadNotificationCount).mockReset();
  vi.mocked(getUnreadNotificationCount).mockResolvedValue({
    status: 200,
    data: { count: 3 },
  } as never);
});

describe('AppShell 导航', () => {
  test('一级入口是作品库 / 排行榜 / 投稿', () => {
    renderShell();
    const nav = screen.getByRole('navigation', { name: '主导航' });
    expect(within(nav).getByRole('link', { name: '作品库' })).toHaveAttribute('href', '/demos');
    expect(within(nav).getByRole('link', { name: '探索' })).toHaveAttribute('href', '/explore');
    expect(within(nav).getByRole('link', { name: '排行榜' })).toHaveAttribute('href', '/rankings');
    expect(within(nav).getByRole('link', { name: '投稿' })).toHaveAttribute('href', '/submit');
  });

  test('登录后用用户菜单放个人入口与通知角标', async () => {
    renderShell();
    fireEvent.click(screen.getByRole('button', { name: 'Alice' }));
    await screen.findByRole('menuitem', { name: /通知/ });
    await waitFor(() =>
      expect(screen.getByRole('menuitem', { name: /通知/ })).toHaveTextContent('3'),
    );
    expect(screen.getByRole('menuitem', { name: '我的作品' })).toHaveAttribute('href', '/me/demos');
    expect(screen.getByRole('menuitem', { name: '登出' })).toBeInTheDocument();
  });

  test('管理员在用户菜单里看到管理入口', async () => {
    auth.me = me(['demo.review']);
    renderShell();
    fireEvent.click(screen.getByRole('button', { name: 'Alice' }));
    expect(await screen.findByRole('menuitem', { name: '管理' })).toHaveAttribute(
      'href',
      '/admin/inbox',
    );
  });

  test('访客看到登录按钮，没有用户菜单', () => {
    auth.me = null;
    renderShell();
    expect(screen.getByRole('button', { name: '登录' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Alice' })).toBeNull();
  });

  test('移动端菜单包含一级入口与登录', () => {
    auth.me = null;
    renderShell();
    fireEvent.click(screen.getByRole('button', { name: '菜单' }));
    const nav = screen.getByRole('navigation', { name: '主导航（移动端）' });
    expect(within(nav).getByRole('link', { name: '作品库' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '登录' }).length).toBeGreaterThan(0);
  });

  test('首页顶栏探索入口的明确意图触发预加载，其它入口不触发', () => {
    renderShell('/');
    const nav = screen.getByRole('navigation', { name: '主导航' });
    fireEvent.pointerOver(within(nav).getByRole('link', { name: '作品库' }));
    fireEvent.pointerOver(within(nav).getByRole('link', { name: '排行榜' }));
    fireEvent.pointerOver(screen.getByRole('link', { name: 'DeepDemos 展示' }));
    expect(preload.requestExplorePreload).not.toHaveBeenCalled();

    const explore = within(nav).getByRole('link', { name: '探索' });
    fireEvent.pointerOver(explore);
    expect(preload.requestExplorePreload).toHaveBeenCalledExactlyOnceWith('low');
  });

  test.each([
    ['悬停', (link: HTMLElement) => fireEvent.pointerOver(link)],
    ['指针按下', (link: HTMLElement) => fireEvent.pointerDown(link)],
    ['键盘聚焦', (link: HTMLElement) => fireEvent.focus(link)],
    ['点击激活', (link: HTMLElement) => fireEvent.click(link)],
  ])('首页顶栏探索入口%s触发预加载意图', (_name, trigger) => {
    renderShell('/');
    const nav = screen.getByRole('navigation', { name: '主导航' });
    trigger(within(nav).getByRole('link', { name: '探索' }));
    expect(preload.requestExplorePreload).toHaveBeenCalledExactlyOnceWith('low');
  });

  test('首页移动导航探索入口悬停、聚焦与点击触发预加载，其它入口不触发', () => {
    renderShell('/');
    fireEvent.click(screen.getByRole('button', { name: '菜单' }));
    const nav = screen.getByRole('navigation', { name: '主导航（移动端）' });
    const other = within(nav).getByRole('link', { name: '作品库' });
    fireEvent.pointerOver(other);
    fireEvent.focus(other);
    expect(preload.requestExplorePreload).not.toHaveBeenCalled();

    const explore = within(nav).getByRole('link', { name: '探索' });
    fireEvent.pointerOver(explore);
    expect(preload.requestExplorePreload).toHaveBeenCalledExactlyOnceWith('low');

    preload.requestExplorePreload.mockClear();
    fireEvent.focus(explore);
    expect(preload.requestExplorePreload).toHaveBeenCalledExactlyOnceWith('low');

    preload.requestExplorePreload.mockClear();
    fireEvent.click(explore);
    expect(preload.requestExplorePreload).toHaveBeenCalledExactlyOnceWith('low');
  });

  test('非首页路径的探索导航入口不触发投机预加载', () => {
    renderShell('/full-canvas');
    const nav = screen.getByRole('navigation', { name: '主导航' });
    fireEvent.pointerOver(within(nav).getByRole('link', { name: '探索' }));
    expect(preload.requestExplorePreload).not.toHaveBeenCalled();
  });

  test('页脚有切回默认版的出口，且不写死当前 default', () => {
    renderShell();
    expect(screen.getByRole('link', { name: '切回默认版' })).toHaveAttribute(
      'href',
      '/_frontend/default?next=%2F',
    );
  });

  test('默认路由渲染页脚且不锁死视口高度', () => {
    const { container } = renderShell('/');
    expect(screen.getByRole('contentinfo')).toBeInTheDocument();
    expect(container.firstElementChild).toHaveClass('min-h-screen');
    expect(container.firstElementChild).not.toHaveClass('h-dvh');
    expect(screen.getByRole('main')).not.toHaveClass('overflow-hidden');
  });

  test('chrome 为 full 的路由锁满单屏视口并隐藏站点页脚', () => {
    const fullEntry: PageEntry = {
      id: 'full-canvas',
      path: '/full-canvas',
      title: '全屏画布',
      group: 'public',
      access: { kind: 'public' },
      width: 'wide',
      availability: 'ready',
      chrome: 'full',
    };
    const { container } = renderShell('/full-canvas', [fullEntry]);
    expect(screen.queryByRole('contentinfo')).toBeNull();
    expect(container.firstElementChild).toHaveClass('h-dvh', 'overflow-hidden');
    expect(screen.getByRole('banner')).toHaveClass('shrink-0');
    expect(screen.getByRole('main')).toHaveClass('min-h-0', 'flex-1', 'overflow-hidden');
  });
});
