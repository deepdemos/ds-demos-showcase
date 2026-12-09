import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { listAdminAudit } from '@/api';
import { AdminAuditPage } from './AdminAuditPage';

const auth = vi.hoisted(() => ({
  me: null as null | { sub: string; username: string; role: string },
}));

vi.mock('@/features/auth/AuthContext', () => ({
  useAuth: () => ({ ...auth, isLoading: false, isError: false, setMe: vi.fn(), signOut: vi.fn() }),
}));

vi.mock('@/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api')>();
  return { ...actual, listAdminAudit: vi.fn() };
});

function response(over: Record<string, unknown> = {}) {
  return {
    items: [
      {
        id: 1,
        actorType: 'user',
        actorId: 7,
        actorRole: 'admin',
        actorName: '审计管理员',
        action: 'status_set',
        entityType: 'proposal',
        entityId: 12,
        before: { status: 'pending' },
        after: { status: 'approved' },
        reason: '提案通过',
        batchId: null,
        requestId: null,
        createdAt: '2026-12-04T09:30:00Z',
      },
    ],
    total: 1,
    page: 1,
    pageSize: 50,
    actions: [
      { key: 'status_set', description: '状态跃迁-接口返回值', isActive: true },
      { key: 'review', description: '审核裁决-接口返回值', isActive: true },
    ],
    entityTypes: [
      {
        key: 'proposal',
        description: '提案-接口返回值',
        isActive: true,
        routeTemplate: '/admin/proposals/{id}',
      },
    ],
    ...over,
  };
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/admin/audit']}>
        <Routes>
          <Route path="/admin/audit" element={<AdminAuditPage />} />
          <Route path="/login" element={<div>登录页</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  auth.me = { sub: 'u1', username: 'alice', role: 'admin' };
  vi.mocked(listAdminAudit).mockReset();
});

describe('AdminAuditPage', () => {
  test('下拉选项取自响应，行链接由 routeTemplate 拼出', async () => {
    vi.mocked(listAdminAudit).mockResolvedValue({ status: 200, data: response() } as never);

    renderPage();

    expect(await screen.findByRole('option', { name: '状态跃迁-接口返回值' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '提案-接口返回值' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: '审核裁决-接口返回值' })).not.toBeNull();
    expect(screen.getByRole('link', { name: '提案-接口返回值 #12' })).toHaveAttribute(
      'href',
      '/admin/proposals/12',
    );
    expect(screen.getByText('审计管理员')).toBeInTheDocument();
    expect(screen.getByText('提案通过')).toBeInTheDocument();
  });

  test('对象类型 / 对象 ID / 动作 / reason 一起提交为接口参数', async () => {
    vi.mocked(listAdminAudit).mockResolvedValue({ status: 200, data: response() } as never);
    renderPage();

    await screen.findByText('提案通过');
    fireEvent.change(screen.getByLabelText('对象类型'), { target: { value: 'proposal' } });
    fireEvent.change(screen.getByLabelText('对象 ID'), { target: { value: '12' } });
    fireEvent.change(screen.getByLabelText('动作'), { target: { value: 'status_set' } });
    fireEvent.change(screen.getByLabelText('reason 关键词'), { target: { value: '误判' } });
    fireEvent.click(screen.getByRole('button', { name: '筛选' }));

    await waitFor(() =>
      expect(listAdminAudit).toHaveBeenLastCalledWith({
        entityType: 'proposal',
        entityId: 12,
        action: 'status_set',
        reason: '误判',
        page: 1,
        pageSize: 50,
      }),
    );
  });

  test('对象 ID 不是正整数或超出安全整数范围时不发请求', async () => {
    vi.mocked(listAdminAudit).mockResolvedValue({ status: 200, data: response() } as never);
    renderPage();

    await screen.findByText('提案通过');
    vi.mocked(listAdminAudit).mockClear();
    fireEvent.change(screen.getByLabelText('对象 ID'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: '筛选' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '对象 ID 必须是正整数，且不超过 9007199254740991',
    );
    expect(listAdminAudit).not.toHaveBeenCalled();

    // 2^53 以上的 id 在 JS 里会丢精度：不挡就会带着四舍五入后的 id 发出去。
    fireEvent.change(screen.getByLabelText('对象 ID'), { target: { value: '9007199254740993' } });
    fireEvent.click(screen.getByRole('button', { name: '筛选' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '对象 ID 必须是正整数，且不超过 9007199254740991',
    );
    expect(listAdminAudit).not.toHaveBeenCalled();
  });

  test('403 显示没有审计查看权限', async () => {
    vi.mocked(listAdminAudit).mockResolvedValue({
      status: 403,
      data: { message: '没有审计查看权限' },
    } as never);
    renderPage();

    expect(await screen.findByText('没有审计查看权限')).toBeInTheDocument();
    expect(screen.getByText(/audit\.read 仅授予管理员/)).toBeInTheDocument();
  });

  test('未登录跳登录页，且不请求列表', () => {
    auth.me = null;
    renderPage();

    expect(screen.getByText('登录页')).toBeInTheDocument();
    expect(listAdminAudit).not.toHaveBeenCalled();
  });

  test('不存在的详情页只显示纯文本，不拼 404 链接', async () => {
    const data = response();
    data.entityTypes.push({
      key: 'demo',
      description: '作品-接口返回值',
      isActive: true,
      routeTemplate: '/admin/demos/{id}',
    });
    data.items.push({
      ...data.items[0],
      id: 2,
      action: 'create',
      entityType: 'demo',
      entityId: 99,
      reason: '演示行',
    });
    vi.mocked(listAdminAudit).mockResolvedValue({ status: 200, data } as never);

    renderPage();

    expect(await screen.findByText('作品-接口返回值 #99')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '作品-接口返回值 #99' })).toBeNull();
  });

  test('没有人员下拉：操作者只作为列出现', async () => {
    vi.mocked(listAdminAudit).mockResolvedValue({ status: 200, data: response() } as never);
    renderPage();

    await screen.findByText('审计管理员');
    expect(screen.queryByRole('combobox', { name: /人员|操作者/ })).toBeNull();
  });
});
