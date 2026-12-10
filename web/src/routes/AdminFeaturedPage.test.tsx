import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { AdminFeaturedPage } from './AdminFeaturedPage';

const auth = vi.hoisted(() => ({
  me: null as null | { sub: string; username: string; permissions?: string[] },
  isLoading: false,
}));

vi.mock('@/features/auth/AuthContext', () => ({
  useAuth: () => ({ ...auth, isError: false, setMe: vi.fn(), signOut: vi.fn() }),
}));

const listAdminFeatured = vi.hoisted(() => vi.fn());
const listDemos = vi.hoisted(() => vi.fn());
const replaceAdminFeatured = vi.hoisted(() => vi.fn());

vi.mock('@/api', () => ({ listAdminFeatured, listDemos, replaceAdminFeatured }));

function renderPage(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const rendered = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/admin/featured']}>
        <Routes>
          <Route path="/admin/featured" element={<AdminFeaturedPage />} />
          <Route path="/login" element={<div>登录页</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...rendered, client };
}

beforeEach(() => {
  auth.me = { sub: 'u1', username: 'admin', permissions: ['demo.featured'] };
  auth.isLoading = false;
  listAdminFeatured.mockReset();
  listDemos.mockReset();
  replaceAdminFeatured.mockReset();
  listDemos.mockResolvedValue({
    status: 200,
    data: { items: [], page: 1, pageSize: 20, total: 0 },
  });
});

describe('AdminFeaturedPage', () => {
  test('未登录跳转登录页', () => {
    auth.me = null;
    renderPage();
    expect(screen.getByText('登录页')).toBeInTheDocument();
    expect(listAdminFeatured).not.toHaveBeenCalled();
  });

  test('鉴权加载中展示骨架占位而非空态或错误态', () => {
    auth.isLoading = true;
    const { container } = renderPage();
    expect(container.querySelector('[aria-hidden="true"]')).toBeInTheDocument();
    expect(screen.queryByText('登录页')).toBeNull();
    expect(screen.queryByText('没有精选管理权限')).toBeNull();
  });

  test('登录过期（401）提示去登录并支持重试，不请求候选列表', async () => {
    listAdminFeatured.mockResolvedValue({ status: 401, data: { message: 'unauthorized' } });
    renderPage();

    expect(await screen.findByText('登录已过期')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '去登录' })).toHaveAttribute(
      'href',
      '/login?return_to=/admin/featured',
    );
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
    expect(listDemos).not.toHaveBeenCalled();
  });

  test('无权限（403）显示没有精选管理权限，且不请求候选作品', async () => {
    listAdminFeatured.mockResolvedValue({ status: 403, data: { message: 'forbidden' } });
    renderPage();

    expect(await screen.findByText('没有精选管理权限')).toBeInTheDocument();
    expect(listDemos).not.toHaveBeenCalled();
  });

  test('非 401/403 读取异常（如 SyntaxError / 503）不泄露原始报错并支持点击重试恢复', async () => {
    listAdminFeatured
      .mockRejectedValueOnce(new SyntaxError('Unexpected token < in JSON at position 0'))
      .mockResolvedValueOnce({ status: 200, data: { items: [] } });

    renderPage();

    expect(await screen.findByText('精选列表加载失败')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('Unexpected token');
    expect(document.body.textContent).not.toContain('JSON');

    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('当前没有精选作品')).toBeInTheDocument();
  });

  test('支持设为主展示位、上移、下移、撤销、手动恢复原顺序同步与清空保存', async () => {
    listAdminFeatured.mockResolvedValue({
      status: 200,
      data: {
        items: [
          { slug: 'demo-a', title: '作品 A', channel: 'deep', featuredOrder: 1, curatedBy: 10 },
          { slug: 'demo-b', title: '作品 B', channel: 'deep', featuredOrder: 2, curatedBy: 10 },
          { slug: 'demo-c', title: '作品 C', channel: 'deep', featuredOrder: 3, curatedBy: 10 },
        ],
      },
    });
    replaceAdminFeatured.mockResolvedValue({
      status: 200,
      data: {
        items: [
          { slug: 'demo-c', title: '作品 C', channel: 'deep', featuredOrder: 1, curatedBy: 10 },
          { slug: 'demo-a', title: '作品 A', channel: 'deep', featuredOrder: 2, curatedBy: 10 },
        ],
      },
    });

    const { client } = renderPage();
    expect(await screen.findByText('第 1 位 · 主展示位 · 渠道 deep')).toBeInTheDocument();

    // 下移作品 A 再手动上移回原位：本地草稿应自动清回 null，之后后台刷新可更新页面
    fireEvent.click(screen.getByRole('button', { name: '下移：作品 A' }));
    expect(screen.getByRole('button', { name: '保存精选顺序' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '上移：作品 A' }));
    expect(screen.getByRole('button', { name: '保存精选顺序' })).toBeDisabled();

    listAdminFeatured.mockResolvedValueOnce({
      status: 200,
      data: {
        items: [
          {
            slug: 'demo-a',
            title: '作品 A（服务端更新）',
            channel: 'deep',
            featuredOrder: 1,
            curatedBy: 10,
          },
          { slug: 'demo-b', title: '作品 B', channel: 'deep', featuredOrder: 2, curatedBy: 10 },
          { slug: 'demo-c', title: '作品 C', channel: 'deep', featuredOrder: 3, curatedBy: 10 },
        ],
      },
    });
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['admin', 'featured'] });
    });
    expect(await screen.findByText('作品 A（服务端更新）')).toBeInTheDocument();

    // 改顺序后点击撤销更改应恢复原始状态
    fireEvent.click(screen.getByRole('button', { name: '设为主展示位：作品 C' }));
    expect(screen.getByText('有未保存的调整，点击「保存精选顺序」后生效。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '撤销更改' }));
    expect(screen.getByRole('button', { name: '保存精选顺序' })).toBeDisabled();

    // 置顶 C、移除 B 后保存
    fireEvent.click(screen.getByRole('button', { name: '设为主展示位：作品 C' }));
    fireEvent.click(screen.getByRole('button', { name: '移除：作品 B' }));
    fireEvent.click(screen.getByRole('button', { name: '保存精选顺序' }));

    await waitFor(() =>
      expect(replaceAdminFeatured).toHaveBeenCalledWith({ slugs: ['demo-c', 'demo-a'] }),
    );
    expect(await screen.findByText('精选列表已保存。')).toBeInTheDocument();

    // 继续全部移除并用空数组保存清空
    replaceAdminFeatured.mockResolvedValue({ status: 200, data: { items: [] } });
    fireEvent.click(screen.getByRole('button', { name: '移除：作品 C' }));
    fireEvent.click(screen.getByRole('button', { name: '移除：作品 A' }));
    expect(await screen.findByText('当前没有精选作品')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '保存精选顺序' }));
    await waitFor(() => expect(replaceAdminFeatured).toHaveBeenCalledWith({ slugs: [] }));
  });

  test('CUR-005 与候选搜索/分页：支持翻页与搜索过滤，重复加入拦截且清除已保存绿条', async () => {
    listAdminFeatured.mockResolvedValue({
      status: 200,
      data: {
        items: [
          { slug: 'demo-a', title: '作品 A', channel: 'deep', featuredOrder: 1, curatedBy: 10 },
        ],
      },
    });
    listDemos.mockImplementation(async (params?: { q?: string; page?: number }) => {
      if (params?.q === '光线') {
        return {
          status: 200,
          data: {
            items: [
              {
                slug: 'demo-ray',
                title: '光线步进',
                coverUrl: null,
                createdAt: '2026-01-03T00:00:00Z',
                matchedIn: 'title',
              },
            ],
            page: 1,
            pageSize: 20,
            total: 1,
          },
        };
      }
      if (params?.page === 2) {
        return {
          status: 200,
          data: {
            items: [
              {
                slug: 'demo-p2',
                title: '第二页作品',
                coverUrl: null,
                createdAt: '2026-01-04T00:00:00Z',
                matchedIn: 'title',
              },
            ],
            page: 2,
            pageSize: 20,
            total: 25,
          },
        };
      }
      return {
        status: 200,
        data: {
          items: [
            {
              slug: 'demo-a',
              title: '作品 A',
              coverUrl: null,
              createdAt: '2026-01-01T00:00:00Z',
              matchedIn: 'title',
            },
            {
              slug: 'demo-b',
              title: '作品 B',
              coverUrl: null,
              createdAt: '2026-01-02T00:00:00Z',
              matchedIn: 'title',
            },
          ],
          page: 1,
          pageSize: 20,
          total: 25,
        },
      };
    });
    replaceAdminFeatured.mockResolvedValue({
      status: 200,
      data: {
        items: [
          { slug: 'demo-a', title: '作品 A', channel: 'deep', featuredOrder: 1, curatedBy: 10 },
          { slug: 'demo-b', title: '作品 B', channel: 'deep', featuredOrder: 2, curatedBy: 10 },
        ],
      },
    });

    renderPage();

    expect(await screen.findByText('共 25 件已上架作品（每页 20 件）')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '已在精选中：作品 A' })).toBeDisabled();

    // 翻到第 2 页加载第 21~25 条候选
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    expect(await screen.findByText('第二页作品')).toBeInTheDocument();
    expect(listDemos).toHaveBeenCalledWith({ q: undefined, sort: 'latest', page: 2, pageSize: 20 });

    // 搜索与清空条件
    fireEvent.change(screen.getByPlaceholderText('输入标题、简介或分类关键词'), {
      target: { value: '光线' },
    });
    fireEvent.click(screen.getByRole('button', { name: '搜索' }));
    expect(await screen.findByText('光线步进')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '清空条件' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '加入精选：作品 B' })).toBeInTheDocument(),
    );

    // 先保存一次让「精选列表已保存。」出现，再触发重复 slug 校验，确认绿条被清掉
    fireEvent.click(screen.getByRole('button', { name: '加入精选：作品 B' }));
    fireEvent.click(screen.getByRole('button', { name: '保存精选顺序' }));
    expect(await screen.findByText('精选列表已保存。')).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText('输入作品 slug'), { target: { value: 'demo-b' } });
    fireEvent.click(screen.getByRole('button', { name: '按 slug 加入' }));
    expect(screen.getByRole('alert')).toHaveTextContent('该作品已在精选列表中。');
    expect(screen.queryByText('精选列表已保存。')).toBeNull();
  });

  test('CUR-004 与保存异常：422 返回原因贴操作区，fetch 抛出 SyntaxError 不泄露原文', async () => {
    listAdminFeatured.mockResolvedValue({ status: 200, data: { items: [] } });
    replaceAdminFeatured
      .mockResolvedValueOnce({
        status: 422,
        data: { message: '未上架或未公开的作品不能加入精选' },
      })
      .mockRejectedValueOnce(new SyntaxError('Unexpected token <'));

    renderPage();

    await screen.findByText('当前没有精选作品');
    fireEvent.change(screen.getByPlaceholderText('输入作品 slug'), {
      target: { value: 'pending-demo' },
    });
    fireEvent.click(screen.getByRole('button', { name: '按 slug 加入' }));
    fireEvent.click(screen.getByRole('button', { name: '保存精选顺序' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('未上架或未公开的作品不能加入精选');

    fireEvent.click(screen.getByRole('button', { name: '保存精选顺序' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('网络异常或服务响应无法解析');
    expect(document.body.textContent).not.toContain('Unexpected token');
  });

  test('候选作品搜索返回 400 时展示服务端错误原因而非通用失败提示', async () => {
    listAdminFeatured.mockResolvedValue({ status: 200, data: { items: [] } });
    listDemos.mockResolvedValue({
      status: 400,
      data: { message: '搜索关键词不能超过 100 字' },
    });

    renderPage();

    expect(await screen.findByText('候选作品加载失败')).toBeInTheDocument();
    expect(screen.getByText('搜索关键词不能超过 100 字')).toBeInTheDocument();
  });
});
