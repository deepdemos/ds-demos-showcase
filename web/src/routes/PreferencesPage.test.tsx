import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { getMyPreferences, updateMyPreferences } from '@/api';
import {
  HISTORY_LIMIT_STORAGE_KEY,
  HISTORY_STORAGE_KEY,
  readHistory,
  readLimit,
} from '@/features/history/local-history';
import { PreferencesPage } from './PreferencesPage';

const auth = vi.hoisted(() => ({
  me: null as null | { sub: string; username: string; displayName: string },
}));

vi.mock('@/features/auth/AuthContext', () => ({
  useAuth: () => ({ ...auth, isLoading: false, isError: false, setMe: vi.fn(), signOut: vi.fn() }),
}));

vi.mock('@/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api')>();
  return {
    ...actual,
    getMyPreferences: vi.fn(),
    updateMyPreferences: vi.fn(),
  };
});

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/me/settings/preferences']}>
        <Routes>
          <Route path="/me/settings/preferences" element={<PreferencesPage />} />
          <Route path="/login" element={<div>登录页</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  auth.me = { sub: 'sub-1', username: 'alice', displayName: 'Alice' };
  vi.mocked(getMyPreferences).mockReset();
  vi.mocked(updateMyPreferences).mockReset();
});

describe('PreferencesPage', () => {
  test('未登录跳转登录页', () => {
    auth.me = null;
    renderPage();
    expect(screen.getByText('登录页')).toBeInTheDocument();
  });

  test('读取账号偏好并展示本机条数（标注只存在这台设备）', async () => {
    vi.mocked(getMyPreferences).mockResolvedValue({
      status: 200,
      data: { 'history.record': true, 'collection.public_default': false },
      headers: new Headers(),
    });

    renderPage();

    const historyToggle = await screen.findByLabelText('浏览历史形成账号记录');
    const publicToggle = screen.getByLabelText('新建收藏夹默认公开');
    expect(historyToggle).toBeChecked();
    expect(publicToggle).not.toBeChecked();

    const limitInput = screen.getByLabelText(/本机历史保留条数（只存在这台设备）/);
    expect(limitInput).toHaveValue(100);
    expect(screen.getByText(/不会提交到服务端/)).toBeInTheDocument();
  });

  test('关闭账号历史时明确说明旧记录仍在，保存仅提交变更键且不带本机条数', async () => {
    vi.mocked(getMyPreferences).mockResolvedValue({
      status: 200,
      data: { 'history.record': true, 'collection.public_default': false },
      headers: new Headers(),
    });
    vi.mocked(updateMyPreferences).mockResolvedValue({
      status: 204,
      data: undefined,
      headers: new Headers(),
    });

    renderPage();

    const historyToggle = await screen.findByLabelText('浏览历史形成账号记录');
    fireEvent.click(historyToggle);
    expect(screen.getByText(/旧记录仍在/)).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText('新建收藏夹默认公开'));
    fireEvent.click(screen.getByRole('button', { name: '保存账号偏好' }));

    await waitFor(() => {
      expect(updateMyPreferences).toHaveBeenCalledWith({
        'history.record': false,
        'collection.public_default': true,
      });
    });
    expect(await screen.findByRole('status')).toHaveTextContent('账号偏好已保存。');
  });

  test('修改本机历史保留条数只写 localStorage 并立即裁剪，不调用服务端偏好接口', async () => {
    localStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify([
        { slug: 'a', title: 'A', coverUrl: null, viewedAt: '2026-12-01T03:00:00Z' },
        { slug: 'b', title: 'B', coverUrl: null, viewedAt: '2026-12-01T02:00:00Z' },
        { slug: 'c', title: 'C', coverUrl: null, viewedAt: '2026-12-01T01:00:00Z' },
      ]),
    );
    vi.mocked(getMyPreferences).mockResolvedValue({
      status: 200,
      data: { 'history.record': true, 'collection.public_default': false },
      headers: new Headers(),
    });

    renderPage();
    await screen.findByLabelText('浏览历史形成账号记录');

    const input = screen.getByLabelText(/本机历史保留条数（只存在这台设备）/);
    fireEvent.change(input, { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: '保存本机上限' }));

    expect(localStorage.getItem(HISTORY_LIMIT_STORAGE_KEY)).toBe('2');
    expect(readLimit()).toBe(2);
    expect(readHistory().map((entry) => entry.slug)).toEqual(['a', 'b']);
    expect(updateMyPreferences).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('仅保存在这台设备');
  });

  test('本机条数越界提示错误且不改 localStorage', async () => {
    vi.mocked(getMyPreferences).mockResolvedValue({
      status: 200,
      data: { 'history.record': true, 'collection.public_default': false },
      headers: new Headers(),
    });

    renderPage();
    await screen.findByLabelText('浏览历史形成账号记录');

    const input = screen.getByLabelText(/本机历史保留条数（只存在这台设备）/);
    fireEvent.change(input, { target: { value: '999' } });
    fireEvent.submit(input.closest('form')!);

    expect(screen.getByRole('alert')).toHaveTextContent('1 到 500');
    expect(localStorage.getItem(HISTORY_LIMIT_STORAGE_KEY)).toBeNull();
  });

  test('读取失败展示错误态并可重试', async () => {
    vi.mocked(getMyPreferences)
      .mockResolvedValueOnce({
        status: 503,
        data: { code: 'unavailable', message: '服务暂不可用' },
        headers: new Headers(),
      })
      .mockResolvedValueOnce({
        status: 200,
        data: { 'history.record': true, 'collection.public_default': false },
        headers: new Headers(),
      });

    renderPage();

    expect(await screen.findByText('偏好设置加载失败')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByLabelText('浏览历史形成账号记录')).toBeInTheDocument();
  });
});
