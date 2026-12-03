import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/admin/featured']}>
        <Routes>
          <Route path="/admin/featured" element={<AdminFeaturedPage />} />
          <Route path="/login" element={<div>登录页</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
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

  test('无权限（403）显示没有精选管理权限', async () => {
    listAdminFeatured.mockResolvedValue({ status: 403, data: { message: 'forbidden' } });
    renderPage();

    expect(await screen.findByText('没有精选管理权限')).toBeInTheDocument();
    expect(listDemos).not.toHaveBeenCalled();
  });

  test('支持上下移、置顶为主展示位、移除并整池保存；空列表也能保存清空', async () => {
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

    renderPage();

    expect(await screen.findByText('第 1 位 · 主展示位 · 渠道 deep')).toBeInTheDocument();

    // 把第 3 条置顶，然后移除第 2 条（原 demo-b 在置顶后位于索引 2）
    const pinButtons = screen.getAllByRole('button', { name: '设为主展示位' });
    fireEvent.click(pinButtons[2]!);
    const removeButtons = screen.getAllByRole('button', { name: '移除' });
    fireEvent.click(removeButtons[2]!);

    fireEvent.click(screen.getByRole('button', { name: '保存精选顺序' }));

    await waitFor(() =>
      expect(replaceAdminFeatured).toHaveBeenCalledWith({ slugs: ['demo-c', 'demo-a'] }),
    );
    expect(await screen.findByText('精选列表已保存。')).toBeInTheDocument();

    // 继续全部清空并提交空数组
    replaceAdminFeatured.mockResolvedValue({ status: 200, data: { items: [] } });
    for (const btn of screen.getAllByRole('button', { name: '移除' })) {
      fireEvent.click(btn);
    }
    expect(await screen.findByText('当前没有精选作品')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '保存精选顺序' }));

    await waitFor(() => expect(replaceAdminFeatured).toHaveBeenCalledWith({ slugs: [] }));
  });

  test('CUR-005：可从已上架作品列表挑选加入，已在精选中不可重复加入', async () => {
    listAdminFeatured.mockResolvedValue({
      status: 200,
      data: {
        items: [
          { slug: 'demo-a', title: '作品 A', channel: 'deep', featuredOrder: 1, curatedBy: 10 },
        ],
      },
    });
    listDemos.mockResolvedValue({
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
        total: 2,
      },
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

    expect(await screen.findByRole('button', { name: '已在精选中' })).toBeDisabled();
    const addBtn = screen.getByRole('button', { name: '加入精选' });
    fireEvent.click(addBtn);
    expect(screen.getAllByRole('button', { name: '已在精选中' })).toHaveLength(2);

    // 手填重复 slug 给出提示且不产生重复条目
    fireEvent.change(screen.getByPlaceholderText('输入作品 slug'), { target: { value: 'demo-b' } });
    fireEvent.click(screen.getByRole('button', { name: '按 slug 加入' }));
    expect(screen.getByRole('alert')).toHaveTextContent('该作品已在精选列表中。');

    fireEvent.click(screen.getByRole('button', { name: '保存精选顺序' }));
    await waitFor(() =>
      expect(replaceAdminFeatured).toHaveBeenCalledWith({ slugs: ['demo-a', 'demo-b'] }),
    );
  });

  test('CUR-004：提交未上架作品返回 422 时在操作区展示服务端原因', async () => {
    listAdminFeatured.mockResolvedValue({ status: 200, data: { items: [] } });
    replaceAdminFeatured.mockResolvedValue({
      status: 422,
      data: { message: '未上架或未公开的作品不能加入精选' },
    });

    renderPage();

    await screen.findByText('当前没有精选作品');
    fireEvent.change(screen.getByPlaceholderText('输入作品 slug'), {
      target: { value: 'pending-demo' },
    });
    fireEvent.click(screen.getByRole('button', { name: '按 slug 加入' }));
    fireEvent.click(screen.getByRole('button', { name: '保存精选顺序' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('未上架或未公开的作品不能加入精选');
  });
});
