import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { AdminSettingsPage } from './AdminSettingsPage';

const auth = vi.hoisted(() => ({
  me: null as null | { sub: string; username: string; permissions?: string[] },
  isLoading: false,
}));

vi.mock('@/features/auth/AuthContext', () => ({
  useAuth: () => ({ ...auth, isError: false, setMe: vi.fn(), signOut: vi.fn() }),
}));

const listAdminSettings = vi.hoisted(() => vi.fn());
const updateAdminSettings = vi.hoisted(() => vi.fn());

vi.mock('@/api', () => ({ listAdminSettings, updateAdminSettings }));

const SAMPLE_ITEMS = [
  {
    id: 42,
    key: 'demo.auto_approve',
    valueType: 'boolean' as const,
    description: '全局自动上架：新提交的作品跳过审核直接上架',
    value: false,
    defaultValue: false,
    isOverridden: true,
    updatedAt: '2026-12-01T00:00:00Z',
  },
  {
    id: null,
    key: 'demo.upload_package_mib',
    valueType: 'number' as const,
    description: '文件包单包大小上限 MiB',
    value: 200,
    defaultValue: 200,
    isOverridden: false,
    updatedAt: null,
  },
  {
    id: null,
    key: 'demo.upload_extracted_mib',
    valueType: 'number' as const,
    description: '文件包累计解压大小上限 MiB',
    value: 500,
    defaultValue: 500,
    isOverridden: false,
    updatedAt: null,
  },
];

function renderPage(initialEntry = '/admin/settings') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/admin/settings" element={<AdminSettingsPage />} />
          <Route path="/admin/settings/:id" element={<AdminSettingsPage />} />
          <Route path="/login" element={<div>登录页</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  auth.me = { sub: 'u1', username: 'admin', permissions: ['setting.write'] };
  auth.isLoading = false;
  listAdminSettings.mockReset();
  updateAdminSettings.mockReset();
  listAdminSettings.mockResolvedValue({ status: 200, data: { items: SAMPLE_ITEMS } });
});

describe('AdminSettingsPage', () => {
  test('未登录跳转登录页', () => {
    auth.me = null;
    renderPage();
    expect(screen.getByText('登录页')).toBeInTheDocument();
    expect(listAdminSettings).not.toHaveBeenCalled();
  });

  test('按接口返回的 setting_keys 动态渲染键名、说明、当前值与默认值，并支持部分更新', async () => {
    updateAdminSettings.mockResolvedValue({
      status: 200,
      data: {
        items: [{ ...SAMPLE_ITEMS[0], value: true }, SAMPLE_ITEMS[1]],
      },
    });

    renderPage();

    expect(await screen.findByText('demo.auto_approve')).toBeInTheDocument();
    expect(screen.getByText('demo.upload_package_mib')).toBeInTheDocument();
    expect(screen.getByText('demo.upload_extracted_mib')).toBeInTheDocument();
    expect(screen.getByText('全局自动上架：新提交的作品跳过审核直接上架')).toBeInTheDocument();
    expect(screen.getByText(/部署上限（UPLOAD_MAX_PACKAGE_MIB）中的较小值/)).toBeInTheDocument();
    expect(screen.getByText(/解压安全硬上限中的较小值/)).toBeInTheDocument();
    expect(screen.getAllByText(/保存成功后，新请求开始时读取/)).toHaveLength(2);

    const checkbox = screen.getByRole('checkbox');
    fireEvent.click(checkbox);
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));

    await waitFor(() => {
      expect(updateAdminSettings).toHaveBeenCalledWith({ 'demo.auto_approve': true });
    });
    expect(await screen.findByText(/只影响后续/)).toBeInTheDocument();
  });

  test('无 setting.write 权限时仍可查看，保存收到 403 显示明确说明', async () => {
    auth.me = { sub: 'u2', username: 'normal-user', permissions: [] };
    updateAdminSettings.mockResolvedValue({
      status: 403,
      data: { code: 'FORBIDDEN', message: '没有站点参数修改权限' },
    });

    renderPage();

    const numberInput = await screen.findByLabelText('demo.upload_package_mib');
    fireEvent.change(numberInput, { target: { value: '300' } });
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('没有站点参数修改权限');
  });

  test('审计深链支持文本 key 与数字 id 高亮目标行', async () => {
    const { container, unmount } = renderPage('/admin/settings/demo.upload_package_mib');
    await screen.findByText('demo.upload_package_mib');
    expect(container.querySelector('[data-setting-key="demo.upload_package_mib"]')).toHaveAttribute(
      'data-highlighted',
      'true',
    );
    unmount();

    const second = renderPage('/admin/settings/42');
    await screen.findByText('demo.auto_approve');
    expect(
      second.container.querySelector('[data-setting-key="demo.auto_approve"]'),
    ).toHaveAttribute('data-highlighted', 'true');
  });
});
