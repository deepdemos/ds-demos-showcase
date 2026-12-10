import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { submitFeedback } from '@/api';
import { countFeedbackChars, FeedbackForm } from './feedback-form';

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

function renderForm() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <FeedbackForm />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const label = '反馈内容（10–2000 字）';

beforeEach(() => {
  auth.me = { sub: 'u1', username: 'alice' };
  vi.mocked(submitFeedback).mockReset();
});

describe('countFeedbackChars', () => {
  test('按码点计长：emoji 是一个字，与后端 rune 口径一致', () => {
    expect(countFeedbackChars('站内反馈')).toBe(4);
    expect(countFeedbackChars('😀')).toBe(1);
    expect(countFeedbackChars('😀😀')).toBe(2);
    // UTF-16 码元数会把这里算成 4，那正是不能用 string.length 的原因。
    expect('😀😀'.length).toBe(4);
  });
});

describe('FeedbackForm', () => {
  test('未登录：只给登录引导，不发请求', () => {
    auth.me = null;
    renderForm();
    expect(screen.getByText(/站内反馈需要登录后提交/)).toBeInTheDocument();
    expect(screen.getByText('去登录')).toHaveAttribute(
      'href',
      '/login?return_to=%2Fcommunity-guidelines%23feedback',
    );
    expect(screen.queryByLabelText(label)).toBeNull();
    expect(submitFeedback).not.toHaveBeenCalled();
  });

  test('少于 10 字禁用提交，并说清还差多少', () => {
    renderForm();
    const input = screen.getByLabelText(label);
    fireEvent.change(input, { target: { value: '一二三四五六七八九' } });

    expect(screen.getByTestId('feedback-count')).toHaveTextContent('9 / 2000 · 还需 1 个字。');
    expect(screen.getByRole('button', { name: '提交反馈' })).toBeDisabled();
    expect(submitFeedback).not.toHaveBeenCalled();
  });

  test('回车提交也拦在客户端，越界正文不出门', () => {
    renderForm();
    const input = screen.getByLabelText(label);
    fireEvent.change(input, { target: { value: '太短了' } });
    fireEvent.submit(input.closest('form') as HTMLFormElement);
    expect(submitFeedback).not.toHaveBeenCalled();
  });

  test('超过 2000 字禁用提交，并给出超出字数', () => {
    renderForm();
    fireEvent.change(screen.getByLabelText(label), { target: { value: '字'.repeat(2001) } });

    expect(screen.getByTestId('feedback-count')).toHaveTextContent('2001 / 2000 · 超出 1 字');
    expect(screen.getByRole('button', { name: '提交反馈' })).toBeDisabled();
  });

  test('正文够 10 字就提交，成功后给回执并清空输入', async () => {
    vi.mocked(submitFeedback).mockResolvedValue({
      status: 201,
      data: { id: 7, status: 'open', createdAt: '2026-12-11T10:00:00Z' },
    } as never);

    renderForm();
    const input = screen.getByLabelText(label);
    fireEvent.change(input, {
      target: { value: '  规范页的申诉流程写得不清楚，希望能补一段说明。  ' },
    });
    fireEvent.click(screen.getByRole('button', { name: '提交反馈' }));

    await waitFor(() =>
      expect(submitFeedback).toHaveBeenCalledWith({
        body: '规范页的申诉流程写得不清楚，希望能补一段说明。',
      }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent('已收到反馈 #7');
    expect(input).toHaveValue('');
  });

  test('提交失败时把服务端的说明显示出来', async () => {
    vi.mocked(submitFeedback).mockResolvedValue({
      status: 503,
      data: { code: 'unavailable', message: '服务暂时不可用' },
    } as never);

    renderForm();
    fireEvent.change(screen.getByLabelText(label), {
      target: { value: '这里是一段足够长的反馈正文。' },
    });
    fireEvent.click(screen.getByRole('button', { name: '提交反馈' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('服务暂时不可用');
  });
});
