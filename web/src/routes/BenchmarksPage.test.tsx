import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BenchmarksPage } from './BenchmarksPage';

const listBenchmarks = vi.hoisted(() => vi.fn());

vi.mock('@/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api')>();
  return { ...actual, listBenchmarks };
});

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <BenchmarksPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  listBenchmarks.mockReset();
});

describe('BenchmarksPage', () => {
  it('没有榜时给空态，不给「即将上线」', async () => {
    listBenchmarks.mockResolvedValue({ status: 200, data: { items: [] } });
    renderPage();

    expect(await screen.findByText('还没有接入任何基准榜')).toBeInTheDocument();
  });

  it('目录页给出「基准来源」入口，来源速查表才找得到', async () => {
    listBenchmarks.mockResolvedValue({ status: 200, data: { items: [] } });
    renderPage();

    expect(await screen.findByRole('link', { name: '基准来源' })).toHaveAttribute(
      'href',
      '/benchmarks/sources',
    );
  });

  it('按档位如实标注：cite 档显示「仅引用」，不会让人以为缺了分数', async () => {
    listBenchmarks.mockResolvedValue({
      status: 200,
      data: {
        items: [
          {
            slug: 'swe-bench',
            name: 'SWE-bench Verified',
            publisher: 'OpenAI',
            category: 'coding',
            displayTier: 'table',
            latestAsOf: '2026-11-01',
          },
          {
            slug: 'aa-index',
            name: 'Artificial Analysis',
            publisher: '',
            category: '',
            displayTier: 'cite',
            latestAsOf: null,
          },
        ],
      },
    });
    renderPage();

    expect(await screen.findByRole('link', { name: 'SWE-bench Verified' })).toHaveAttribute(
      'href',
      '/benchmarks/swe-bench',
    );
    expect(screen.getByText('有分数')).toBeInTheDocument();
    expect(screen.getByText('仅引用')).toBeInTheDocument();
    // 发布方与方向留空时显示占位，而不是空白单元格。
    expect(screen.getByText('Artificial Analysis')).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByText('—').length).toBeGreaterThan(0));
  });
  it('目录是一张附页：耳签写「基准目录」与张数，方向列对外名称', async () => {
    listBenchmarks.mockResolvedValue({
      status: 200,
      data: {
        items: [
          {
            slug: 'swe-bench',
            name: 'SWE-bench Verified',
            publisher: 'OpenAI',
            category: 'coding',
            displayTier: 'table',
            latestAsOf: '2026-11-01',
          },
          {
            slug: 'gaia',
            name: 'GAIA',
            publisher: '',
            category: '',
            displayTier: 'cite',
            latestAsOf: null,
          },
        ],
      },
    });
    renderPage();

    const sheet = await screen.findByRole('region', { name: /基准目录/ });
    // 附页在加载态就在（纸不跳出来），旁注要等数据落定
    await waitFor(() => expect(sheet).toHaveTextContent('2 张榜'));
    // 「方向」列写读者看得懂的名称，不列站内分类键；空分类按 general 讲
    expect(within(sheet).getByText('编码与软件工程')).toBeInTheDocument();
    expect(within(sheet).getByText('通用与综合')).toBeInTheDocument();
    expect(within(sheet).queryByText('coding')).toBeNull();
    expect(within(sheet).queryByText('general')).toBeNull();
  });
});
