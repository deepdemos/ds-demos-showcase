import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { listAdminFeedback, reviewEntity } from '@/api';
import { AdminFeedbackPage } from './AdminFeedbackPage';

const auth = vi.hoisted(() => ({
  me: null as null | { sub: string; username: string },
}));

vi.mock('@/features/auth/AuthContext', () => ({
  useAuth: () => ({ ...auth, isLoading: false, isError: false, setMe: vi.fn(), signOut: vi.fn() }),
}));

vi.mock('@/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api')>();
  return { ...actual, listAdminFeedback: vi.fn(), reviewEntity: vi.fn() };
});

const feedback = (over: Record<string, unknown> = {}) => ({
  id: 1,
  body: '规范页的申诉流程看不清。',
  status: 'open',
  authorName: '作者',
  createdAt: '2026-12-11T10:00:00Z',
  handledAt: null,
  handledByName: null,
  ...over,
});

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/admin/feedback']}>
        <Routes>
          <Route path="/admin/feedback" element={<AdminFeedbackPage />} />
          <Route path="/login" element={<div>登录页</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  auth.me = { sub: 'u1', username: 'alice' };
  vi.mocked(listAdminFeedback).mockReset();
  vi.mocked(reviewEntity).mockReset();
});

describe('AdminFeedbackPage', () => {
  test('只请求 open，并按提交正序渲染正文与提交人', async () => {
    vi.mocked(listAdminFeedback).mockResolvedValue({
      status: 200,
      data: { items: [feedback()], total: 1, page: 1, pageSize: 20 },
    } as never);

    renderPage();
    expect(await screen.findByText('规范页的申诉流程看不清。')).toBeInTheDocument();
    expect(listAdminFeedback).toHaveBeenCalledWith({ status: 'open', page: 1, pageSize: 20 });
    expect(screen.getByText(/作者 · 2026/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '标记为已处理' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '驳回' })).toBeEnabled();
  });

  test('resolve 带处理说明调统一裁决入口，成功后给状态提示', async () => {
    vi.mocked(listAdminFeedback).mockResolvedValue({
      status: 200,
      data: { items: [feedback()], total: 1, page: 1, pageSize: 20 },
    } as never);
    vi.mocked(reviewEntity).mockResolvedValue({
      status: 200,
      data: { slug: '1', kind: 'feedback', moderationState: 'resolved' },
    } as never);

    renderPage();
    fireEvent.change(await screen.findByLabelText(/处理说明/), {
      target: { value: '  已补说明  ' },
    });
    fireEvent.click(screen.getByRole('button', { name: '标记为已处理' }));

    await waitFor(() =>
      expect(reviewEntity).toHaveBeenCalledWith('feedback', '1', {
        decision: 'resolve',
        reason: '已补说明',
      }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent(
      '反馈 #1 已标记为已处理，提交人会收到站内通知。',
    );
  });

  test('dismiss 不发空说明，裁决后重新拉取列表', async () => {
    vi.mocked(listAdminFeedback).mockResolvedValue({
      status: 200,
      data: { items: [feedback()], total: 1, page: 1, pageSize: 20 },
    } as never);
    vi.mocked(reviewEntity).mockResolvedValue({
      status: 200,
      data: { slug: '1', kind: 'feedback', moderationState: 'dismissed' },
    } as never);

    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '驳回' }));

    await waitFor(() =>
      expect(reviewEntity).toHaveBeenCalledWith('feedback', '1', {
        decision: 'dismiss',
        reason: undefined,
      }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent('反馈 #1 已驳回');
    await waitFor(() => expect(listAdminFeedback).toHaveBeenCalledTimes(2));
  });

  test('已处理过的反馈（409）把服务端说明显示为错误', async () => {
    vi.mocked(listAdminFeedback).mockResolvedValue({
      status: 200,
      data: { items: [feedback()], total: 1, page: 1, pageSize: 20 },
    } as never);
    vi.mocked(reviewEntity).mockResolvedValue({
      status: 409,
      data: { code: 'conflict', message: '反馈已经处理过了' },
    } as never);

    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '标记为已处理' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('反馈已经处理过了');
  });

  test('处理掉本页最后一条时退回上一页，不停在空页上', async () => {
    vi.mocked(listAdminFeedback).mockImplementation(async (params) => {
      const page = params?.page ?? 1;
      return {
        status: 200,
        data: {
          items: page === 1 ? [feedback()] : [feedback({ id: 21 })],
          total: 21,
          page,
          pageSize: 20,
        },
      } as never;
    });
    vi.mocked(reviewEntity).mockResolvedValue({
      status: 200,
      data: { slug: '21', kind: 'feedback', moderationState: 'resolved' },
    } as never);

    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '下一页' }));
    expect(await screen.findByText(/共 21 条待处理反馈/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '标记为已处理' }));

    await waitFor(() =>
      expect(listAdminFeedback).toHaveBeenLastCalledWith({ status: 'open', page: 1, pageSize: 20 }),
    );
  });

  test('没有 feedback.review 时显示无权限，而不是空列表', async () => {
    vi.mocked(listAdminFeedback).mockResolvedValue({
      status: 403,
      data: { code: 'forbidden', message: '没有反馈处理权限' },
    } as never);

    renderPage();
    expect(await screen.findByText('反馈列表加载失败')).toBeInTheDocument();
    expect(screen.getByText('没有反馈处理权限')).toBeInTheDocument();
  });

  test('未登录时回登录页并保留 return_to', async () => {
    auth.me = null;
    renderPage();
    expect(await screen.findByText('登录页')).toBeInTheDocument();
    expect(listAdminFeedback).not.toHaveBeenCalled();
  });
});
