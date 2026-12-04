import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BenchmarkProposePage } from './BenchmarkProposePage';

const submitProposal = vi.hoisted(() => vi.fn());

vi.mock('@/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api')>();
  return { ...actual, submitProposal };
});

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/benchmarks/propose']}>
        <BenchmarkProposePage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  submitProposal.mockReset();
});

describe('BenchmarkProposePage', () => {
  it('填名称、发布方、官网、方向后提交，发送精确 payload 并显示成功提示', async () => {
    submitProposal.mockResolvedValue({
      status: 202,
      data: { id: 12, status: 'pending', created: true },
    });
    renderPage();

    fireEvent.change(screen.getByLabelText('名称'), {
      target: { value: '  SWE-bench Verified  ' },
    });
    fireEvent.change(screen.getByLabelText('发布方'), {
      target: { value: '  OpenAI  ' },
    });
    fireEvent.change(screen.getByLabelText('官网'), {
      target: { value: '  https://www.swebench.com/  ' },
    });
    fireEvent.change(screen.getByLabelText('方向'), {
      target: { value: 'coding' },
    });

    fireEvent.click(screen.getByRole('button', { name: '提交基准' }));

    await waitFor(() => {
      expect(submitProposal).toHaveBeenCalledWith({
        kind: 'new_benchmark',
        payload: {
          name: 'SWE-bench Verified',
          publisher: 'OpenAI',
          homepage_url: 'https://www.swebench.com/',
          category: 'coding',
        },
      });
    });

    expect(await screen.findByText('已提交，等待管理员审核。')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '回基准目录' })).toHaveAttribute('href', '/benchmarks');
  });

  it('202 created=false 时提示已在审核队列并写出提案 id', async () => {
    submitProposal.mockResolvedValue({
      status: 202,
      data: { id: 88, status: 'pending', created: false },
    });
    renderPage();

    fireEvent.change(screen.getByLabelText('名称'), {
      target: { value: 'SWE-bench Verified' },
    });
    fireEvent.click(screen.getByRole('button', { name: '提交基准' }));

    expect(await screen.findByText('这条已经在审核队列里了（提案 #88）。')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '回基准目录' })).toHaveAttribute('href', '/benchmarks');
  });

  it('409 时原样展示服务端冲突文案', async () => {
    submitProposal.mockResolvedValue({
      status: 409,
      data: {
        code: 'conflict',
        message: '基准已存在，见 /benchmarks/swe-bench-verified',
      },
    });
    renderPage();

    fireEvent.change(screen.getByLabelText('名称'), {
      target: { value: 'SWE-bench Verified' },
    });
    fireEvent.click(screen.getByRole('button', { name: '提交基准' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '基准已存在，见 /benchmarks/swe-bench-verified',
    );
  });

  it('401 时提示登录并给出带 return_to 的登录链接，且不锁死页面', async () => {
    submitProposal.mockResolvedValue({
      status: 401,
      data: { code: 'unauthorized', message: '请先登录' },
    });
    renderPage();

    fireEvent.change(screen.getByLabelText('名称'), {
      target: { value: 'LiveCodeBench' },
    });
    fireEvent.click(screen.getByRole('button', { name: '提交基准' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('请先登录后再提交');
    expect(screen.getByRole('link', { name: '去登录' })).toHaveAttribute(
      'href',
      '/login?return_to=%2Fbenchmarks%2Fpropose',
    );
    expect(screen.getByRole('button', { name: '提交基准' })).toBeEnabled();
  });

  it('提交中禁用按钮并显示「提交中…」', async () => {
    let resolveSubmit!: (value: unknown) => void;
    submitProposal.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSubmit = resolve;
        }),
    );
    renderPage();

    fireEvent.change(screen.getByLabelText('名称'), {
      target: { value: 'AIME 2026' },
    });
    fireEvent.click(screen.getByRole('button', { name: '提交基准' }));

    const pendingButton = await screen.findByRole('button', { name: '提交中…' });
    expect(pendingButton).toBeDisabled();

    resolveSubmit({
      status: 202,
      data: { id: 99, status: 'pending', created: true },
    });
    expect(await screen.findByText('已提交，等待管理员审核。')).toBeInTheDocument();
  });
});
