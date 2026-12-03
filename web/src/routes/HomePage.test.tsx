import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { listDemos, listFeaturedDemos } from '@/api';
import { HomePage } from './HomePage';

vi.mock('@/api', () => ({ listDemos: vi.fn(), listFeaturedDemos: vi.fn() }));

const auth = vi.hoisted(() => ({
  me: null as null | { sub: string; username: string; displayName: string },
}));

vi.mock('@/features/auth/AuthContext', () => ({
  useAuth: () => ({
    me: auth.me,
    isLoading: false,
    isError: false,
    setMe: vi.fn(),
    signOut: vi.fn(),
  }),
}));

function renderHome() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <HomePage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(listDemos).mockResolvedValue({
    status: 200,
    data: { items: [], page: 1, pageSize: 3, total: 0 },
  } as never);
  vi.mocked(listFeaturedDemos).mockResolvedValue({
    status: 200,
    data: { items: [] },
  } as never);
});

describe('HomePage', () => {
  test('未登录：给出作品库、排行榜和登录三个入口', () => {
    auth.me = null;
    renderHome();

    expect(screen.getByRole('link', { name: /浏览作品库/ })).toHaveAttribute('href', '/demos');
    expect(screen.getByRole('link', { name: '排行榜' })).toHaveAttribute('href', '/rankings');
    expect(screen.getByRole('link', { name: '登录' })).toHaveAttribute('href', '/login');
    expect(screen.queryByRole('link', { name: '投稿' })).toBeNull();
  });

  test('已登录：把登录换成投稿', () => {
    auth.me = { sub: 'u1', username: 'alice', displayName: 'Alice' };
    renderHome();

    expect(screen.getByRole('link', { name: '投稿' })).toHaveAttribute('href', '/submit');
    expect(screen.queryByRole('link', { name: '登录' })).toBeNull();
  });

  test('首页显示最新上架作品', async () => {
    auth.me = null;
    vi.mocked(listDemos).mockResolvedValue({
      status: 200,
      data: {
        items: [
          {
            slug: 'latest-demo',
            title: '最新作品',
            coverUrl: null,
            createdAt: '2026-01-01T00:00:00Z',
            matchedIn: 'title',
          },
        ],
        page: 1,
        pageSize: 3,
        total: 1,
      },
    } as never);
    renderHome();
    expect(await screen.findByRole('link', { name: /最新作品/ })).toHaveAttribute(
      'href',
      '/demos/latest-demo',
    );
  });

  // 首页曾经写着「目前开放的是作品库（只读）」——那是在投稿、评分、审核、排行榜都上线之前的事实。
  // 这条断言钉住「首页不再宣称自己是只读的」。
  test('不再宣称站点是只读的', () => {
    auth.me = null;
    const { container } = renderHome();

    expect(container.textContent).not.toContain('只读');
  });

  test('CUR-007：无精选作品时隐藏精选区块，首页核心入口仍正常', async () => {
    auth.me = null;
    renderHome();

    expect(await screen.findByText('还没有公开作品。')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '精选作品' })).toBeNull();
    expect(screen.getByRole('link', { name: /浏览作品库/ })).toBeInTheDocument();
  });

  test('CUR-007：精选接口返回 503 或抛 SyntaxError 时静默隐藏精选区块且不泄露报错', async () => {
    auth.me = null;
    vi.mocked(listFeaturedDemos).mockResolvedValueOnce({
      status: 503,
      data: { message: 'unavailable' },
    } as never);
    const first = renderHome();
    expect(await screen.findByText('还没有公开作品。')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '精选作品' })).toBeNull();
    first.unmount();

    vi.mocked(listFeaturedDemos).mockRejectedValueOnce(new SyntaxError('Unexpected token <'));
    const second = renderHome();
    expect(await screen.findByText('还没有公开作品。')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '精选作品' })).toBeNull();
    expect(second.container.textContent).not.toContain('Unexpected token');
  });

  test('CUR-002 / CUR-003：展示精选作品区块，区分唯一主推位与普通精选且保留顺序', async () => {
    auth.me = null;
    vi.mocked(listFeaturedDemos).mockResolvedValue({
      status: 200,
      data: {
        items: [
          {
            featuredOrder: 1,
            channel: 'deep',
            demo: {
              slug: 'hero-demo',
              title: '主推作品',
              coverUrl: null,
              createdAt: '2026-01-02T00:00:00Z',
              matchedIn: 'title',
            },
          },
          {
            featuredOrder: 2,
            channel: 'deep',
            demo: {
              slug: 'second-demo',
              title: '第二精选',
              coverUrl: null,
              createdAt: '2026-01-01T00:00:00Z',
              matchedIn: 'title',
            },
          },
        ],
      },
    } as never);

    renderHome();

    expect(await screen.findByRole('heading', { name: '精选作品' })).toBeInTheDocument();
    expect(screen.getAllByText('主推精选')).toHaveLength(1);
    expect(screen.getAllByText('精选')).toHaveLength(1);
    const links = screen.getAllByRole('link', { name: /主推作品|第二精选/ });
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/demos/hero-demo',
      '/demos/second-demo',
    ]);
  });
});
