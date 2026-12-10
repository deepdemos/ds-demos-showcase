import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { CommunityGuidelinesPage } from './CommunityGuidelinesPage';

const auth = vi.hoisted(() => ({
  me: null as null | { sub: string; username: string },
}));

vi.mock('@/features/auth/AuthContext', () => ({
  useAuth: () => ({ ...auth, isLoading: false, isError: false, setMe: vi.fn(), signOut: vi.fn() }),
}));

vi.mock('@/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api')>();
  return { ...actual, submitFeedback: vi.fn() };
});

function renderPage(path = '/community-guidelines') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <CommunityGuidelinesPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  auth.me = null;
});

describe('CommunityGuidelinesPage', () => {
  test('渲染规范与申诉说明', () => {
    renderPage();
    expect(screen.getByRole('heading', { name: '社区规范' })).toBeInTheDocument();
    expect(screen.getByText('处置与申诉')).toBeInTheDocument();
    expect(screen.getByText(/提交一次申诉/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'GitHub issues' })).toHaveAttribute(
      'href',
      'https://github.com/deepdemos/ds-demos-showcase/issues',
    );
  });

  // #523：这页点名的入口必须真实存在。站内反馈通道（#522）已上线，这里给的就是那张表。
  test('站内反馈入口真的可提交（未登录时给登录引导）', () => {
    renderPage();
    expect(screen.getByText('站内反馈')).toBeInTheDocument();
    expect(screen.getByText('10–2000 字')).toBeInTheDocument();
    expect(screen.getByText(/站内反馈需要登录后提交/)).toBeInTheDocument();
    expect(screen.getByText('去登录')).toHaveAttribute(
      'href',
      '/login?return_to=%2Fcommunity-guidelines%23feedback',
    );
  });

  test('带 #feedback 进来时滚到反馈表', () => {
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView');
    renderPage('/community-guidelines#feedback');
    expect(document.getElementById('feedback')).not.toBeNull();
    expect(scroll).toHaveBeenCalled();
    scroll.mockRestore();
  });
});
