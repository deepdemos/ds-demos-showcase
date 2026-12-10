import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, expect, test, vi } from 'vitest';
import { getPublicStats, getVisitStats } from '@/api';
import type { PublicSiteStats, SiteVisitStats } from '@/api';
import { AboutPage } from './AboutPage';

vi.mock('@/api', () => ({
  getPublicStats: vi.fn(),
  getVisitStats: vi.fn(),
}));

const publicStats: PublicSiteStats = {
  demoTotal: 12,
  demosByType: [
    { code: 'web', name: '网页', count: 9 },
    { code: 'zip', name: '压缩包', count: 3 },
  ],
  authorTotal: 4,
  recentDemoTotal: 2,
  recentDays: 7,
  classificationTotal: 6,
  classificationsByDimension: { genre: 3, technique: 2, subject: 1 },
  communityContentTotal: null,
};

const visitStats: SiteVisitStats = {
  today: { day: '2026-12-08', count: 5 },
  yesterday: { day: '2026-12-07', count: 4 },
  total: 20,
  last7Days: [
    { day: '2026-12-02', count: 1 },
    { day: '2026-12-03', count: 2 },
    { day: '2026-12-04', count: 3 },
    { day: '2026-12-05', count: 2 },
    { day: '2026-12-06', count: 3 },
    { day: '2026-12-07', count: 4 },
    { day: '2026-12-08', count: 5 },
  ],
  onlineSources: {
    count: 3,
    windowSeconds: 120,
    note: '最近 2 分钟有作品浏览记录的不同来源数；不是全站在线人数',
  },
};

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AboutPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(getPublicStats).mockReset();
  vi.mocked(getVisitStats).mockReset();
});

test('关于页展示公开概况与访问统计，口径分开', async () => {
  vi.mocked(getPublicStats).mockResolvedValue({
    data: publicStats,
    status: 200,
    headers: new Headers(),
  });
  vi.mocked(getVisitStats).mockResolvedValue({
    data: visitStats,
    status: 200,
    headers: new Headers(),
  });

  renderPage();

  expect(screen.getByRole('heading', { level: 1, name: '关于' })).toBeInTheDocument();
  expect(await screen.findByText('：12')).toBeInTheDocument();
  expect(screen.getByText(/网页 9 \/ 压缩包 3/)).toBeInTheDocument();
  expect(screen.getAllByText('：4')).toHaveLength(2);
  expect(screen.getByText('：2')).toBeInTheDocument();
  expect(screen.getByText(/形态 3 \/ 技术 2 \/ 题材 1/)).toBeInTheDocument();
  expect(screen.getByText('：—（暂无来源）')).toBeInTheDocument();
  expect(screen.getByText('：5')).toBeInTheDocument();
  expect(screen.getAllByText('：20')).toHaveLength(2);
  expect(screen.getByText(/在线来源/)).toBeInTheDocument();
  expect(screen.getByText(/不是全站在线人数/)).toBeInTheDocument();
  expect(screen.getByText(/不等于访客人数/)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: '模型目录' })).toHaveAttribute('href', '/models');
});

test('概况读取失败时访问区块照常显示，页面不整页报错', async () => {
  vi.mocked(getPublicStats).mockRejectedValue(new Error('503'));
  vi.mocked(getVisitStats).mockResolvedValue({
    data: visitStats,
    status: 200,
    headers: new Headers(),
  });

  renderPage();

  expect(await screen.findByText('统计暂时读不到。')).toBeInTheDocument();
  expect(screen.getByText('：5')).toBeInTheDocument();
  expect(screen.getByText('作品从哪来')).toBeInTheDocument();
});
