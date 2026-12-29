import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { listClassifications, listDemos, listFeaturedDemos } from '@/api';
import { HomePage } from './HomePage';

vi.mock('@/api', () => ({
  listDemos: vi.fn(),
  listClassifications: vi.fn(),
  listFeaturedDemos: vi.fn(),
}));

const auth = vi.hoisted(() => ({
  me: null as null | { sub: string; username: string; displayName: string },
}));

const preload = vi.hoisted(() => ({
  requestExplorePreload: vi.fn(),
}));

vi.mock('@/features/explore/preload', () => ({
  requestExplorePreload: preload.requestExplorePreload,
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
  preload.requestExplorePreload.mockReset();
  vi.mocked(listDemos).mockResolvedValue({
    status: 200,
    data: { items: [], page: 1, pageSize: 3, total: 0 },
  } as never);
  // 默认给一份空目录：绝大多数用例关心的是入口与最新上架，不是索引。
  vi.mocked(listClassifications).mockResolvedValue({
    status: 200,
    data: { dimensions: [], items: [] },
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

  test('停留、页面空闲或首屏查询完成都不触发探索预加载', async () => {
    auth.me = null;
    const idle = vi.fn();
    vi.stubGlobal('requestIdleCallback', idle);
    try {
      renderHome();
      expect(await screen.findByText('还没有公开作品。')).toBeInTheDocument();
      await waitFor(() => {
        expect(listDemos).toHaveBeenCalled();
        expect(listClassifications).toHaveBeenCalled();
        expect(listFeaturedDemos).toHaveBeenCalled();
      });
      window.dispatchEvent(new Event('load'));
      document.dispatchEvent(new Event('visibilitychange'));
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(idle).not.toHaveBeenCalled();
      expect(preload.requestExplorePreload).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('悬停探索入口触发预加载意图，其它入口不触发', () => {
    auth.me = null;
    renderHome();

    fireEvent.pointerEnter(screen.getByRole('link', { name: '排行榜' }));
    fireEvent.pointerEnter(screen.getByRole('link', { name: /浏览作品库/ }));
    expect(preload.requestExplorePreload).not.toHaveBeenCalled();

    fireEvent.pointerEnter(screen.getByRole('link', { name: '探索' }));
    expect(preload.requestExplorePreload).toHaveBeenCalledExactlyOnceWith('low');
  });

  test.each([
    ['悬停', (link: HTMLElement) => fireEvent.pointerEnter(link)],
    ['指针按下', (link: HTMLElement) => fireEvent.pointerDown(link)],
    ['键盘聚焦', (link: HTMLElement) => fireEvent.focus(link)],
    ['点击激活', (link: HTMLElement) => fireEvent.click(link)],
  ])('探索入口%s触发预加载意图', (_name, trigger) => {
    auth.me = null;
    renderHome();

    trigger(screen.getByRole('link', { name: '探索' }));
    expect(preload.requestExplorePreload).toHaveBeenCalledExactlyOnceWith('low');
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

  test('分类索引把有作品的取值渲染成带编码 slug 的链接', async () => {
    auth.me = null;
    vi.mocked(listClassifications).mockResolvedValue({
      status: 200,
      data: {
        dimensions: [{ dimension: 'genre', label: '形态', mode: 'fixed' }],
        items: [
          { dimension: 'genre', slug: 'game', label: '游戏', demoCount: 13 },
          { dimension: 'genre', slug: '3D建模', label: '3D建模', demoCount: 5 },
          { dimension: 'genre', slug: 'empty', label: '没有作品的取值', demoCount: 0 },
        ],
      },
    } as never);
    renderHome();

    const link = await screen.findByRole('link', { name: /3D建模/ });
    // 中文 slug 必须编码后再进 URL（「3D建模」不是合法的裸 URL 片段）。
    expect(link).toHaveAttribute('href', '/demos?genre=' + encodeURIComponent('3D建模'));
    // demoCount 为 0 的取值不进索引。
    expect(screen.queryByText('没有作品的取值')).toBeNull();
  });

  test('分类目录读失败时索引整块不渲染', async () => {
    auth.me = null;
    vi.mocked(listClassifications).mockRejectedValue(new Error('目录加载失败'));
    renderHome();

    // 加载中的骨架附页也带着「分类索引」题签；失败后连题签一起消失。
    await waitFor(() => expect(screen.queryByText('分类索引')).toBeNull());
  });

  const summary = (over: Record<string, unknown> = {}) => ({
    slug: 'orbital-study',
    title: '轨道习作',
    coverUrl: null,
    createdAt: '2026-06-01T00:00:00Z',
    matchedIn: 'title',
    ...over,
  });

  const latestWith = (item: Record<string, unknown>) => ({
    status: 200,
    data: { items: [item], page: 1, pageSize: 3, total: 1 },
  });

  const frontFlap = () => document.querySelector('.stack-folder[data-rel="active"]');

  test('前盖四行：分类与件数、题名、作者与评分、可运行与技术胶囊', async () => {
    auth.me = null;
    vi.mocked(listDemos).mockResolvedValue(
      latestWith(
        summary({
          author: { username: 'lin', displayName: '林川' },
          rating: { average: 4.86, count: 12 },
          demoType: 'web',
          classifications: [{ dimension: 'technique', slug: 'webgl', label: 'WebGL' }],
        }),
      ) as never,
    );
    const { container } = renderHome();

    await waitFor(() => expect(container.textContent).toContain('林川 · 4.9 分'));
    expect(frontFlap()).toHaveTextContent('全部作品 · 1 件');
    expect(frontFlap()).toHaveTextContent('轨道习作');
    expect(frontFlap()).toHaveTextContent('林川 · 4.9 分');
    expect(frontFlap()).toHaveTextContent('可运行');
    expect(frontFlap()).toHaveTextContent('WebGL');
    // 日期不再占第三行
    expect(frontFlap()).not.toHaveTextContent('2026');
  });

  test('没有评分写「未评分」，作者注销后写「匿名作者」；外链作品不给「可运行」', async () => {
    auth.me = null;
    vi.mocked(listDemos).mockResolvedValue(
      latestWith(
        summary({
          author: { username: '', displayName: '' },
          demoType: 'link',
          rating: { average: 0, count: 0 },
        }),
      ) as never,
    );
    const { container } = renderHome();

    await waitFor(() => expect(container.textContent).toContain('匿名作者 · 未评分'));
    expect(frontFlap()).not.toHaveTextContent('可运行');
    // 没有分类可写时，胶囊写作品类型
    expect(frontFlap()).toHaveTextContent('外部链接');
  });

  test('老服务端不带作者与评分时，前盖第三行退回「维度 · 日期」', async () => {
    auth.me = null;
    vi.mocked(listDemos).mockResolvedValue(latestWith(summary()) as never);
    const { container } = renderHome();

    await waitFor(() => expect(container.textContent).toContain('全站精选 · 2026/6/1'));
    expect(frontFlap()).toHaveTextContent('全站精选 · 2026/6/1');
    expect(frontFlap()).not.toHaveTextContent('未评分');
  });

  test('桌面物件入口：搜索、收藏夹、我的作品', () => {
    auth.me = null;
    renderHome();

    expect(screen.getByRole('link', { name: '搜索' })).toHaveAttribute('href', '/search');
    expect(screen.getByRole('link', { name: '收藏夹' })).toHaveAttribute('href', '/me/collections');
    expect(screen.getByRole('link', { name: '我的作品' })).toHaveAttribute('href', '/me/demos');
  });

  test('当前夹下面有一行看得见的入口，指向当前分类的作品库', async () => {
    auth.me = null;
    renderHome();

    const entry = await screen.findByRole('link', { name: /查看「全部作品」/ });
    expect(entry).toHaveAttribute('href', '/demos');
  });

  test('叠堆靠手动前后翻件换分类，入口跟着当前分类走', async () => {
    auth.me = null;
    vi.mocked(listClassifications).mockResolvedValue({
      status: 200,
      data: {
        dimensions: [{ dimension: 'genre', label: '形态', mode: 'fixed' }],
        items: [
          { dimension: 'genre', slug: 'game', label: '游戏', demoCount: 13 },
          { dimension: 'genre', slug: 'sim', label: '模拟', demoCount: 5 },
        ],
      },
    } as never);
    renderHome();

    fireEvent.click(await screen.findByRole('button', { name: '下一个分类' }));
    expect(screen.getByRole('link', { name: /查看「游戏」/ })).toHaveAttribute(
      'href',
      '/demos?genre=game',
    );

    // 切换途中再点一次不会丢：升位结束后落到「全部作品」
    fireEvent.click(screen.getByRole('button', { name: '上一个分类' }));
    expect(await screen.findByRole('link', { name: /查看「全部作品」/ })).toHaveAttribute(
      'href',
      '/demos',
    );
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
