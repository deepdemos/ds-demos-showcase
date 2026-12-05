import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { DemoSummary } from '@/api';
import { listRecommendations } from '@/api';
import { DemosFeaturedShowcase, buildCarouselItems } from './DemosFeaturedShowcase';

vi.mock('@/api', () => ({ listRecommendations: vi.fn(), getDemo: vi.fn() }));

function demo(slug: string, over: Partial<DemoSummary> = {}): DemoSummary {
  return {
    slug,
    title: '作品 ' + slug,
    coverUrl: null,
    createdAt: '2026-06-01T00:00:00Z',
    matchedIn: 'title',
    classifications: [],
    ...over,
  } as DemoSummary;
}

const items = [
  demo('one', { title: '第一件' }),
  demo('two', {
    title: '第二件',
    no: 33,
    author: { username: '', displayName: '' },
    demoType: 'web',
    rating: { average: 4.86, count: 12 },
  }),
  demo('three', { title: '第三件' }),
];

// 默认按访客处理：推荐接口 401 → 没有推荐条，只有大窗与精选目录。
function renderShowcase(pageDemos: readonly DemoSummary[] = items) {
  vi.mocked(listRecommendations).mockResolvedValue({ status: 401 } as never);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <DemosFeaturedShowcase pageDemos={pageDemos} showCarousel />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const stage = () => screen.getByRole('region', { name: '精选作品' });

beforeEach(() => {
  vi.mocked(listRecommendations).mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

test('buildCarouselItems：推荐在前，其余按有封面优先补齐，去重且最多 6 件', () => {
  const recs = [demo('r1'), demo('dup')];
  const page = [demo('dup'), demo('plain'), demo('with-cover', { coverUrl: 'https://x/c.png' })];
  expect(buildCarouselItems(recs, page).map((d) => d.slug)).toEqual([
    'r1',
    'dup',
    'with-cover',
    'plain',
  ]);
  expect(
    buildCarouselItems(
      [],
      Array.from({ length: 9 }, (_, i) => demo('p' + i)),
    ),
  ).toHaveLength(6);
});

test('大窗耳签写「精选」与位次，不再写会被截断的长副标', async () => {
  renderShowcase();
  await within(stage()).findByRole('heading', { name: '第一件' });

  const ear = stage().querySelector('.pp-tab');
  expect(ear).toHaveTextContent('精选');
  expect(ear).toHaveTextContent('1 / 3');
  expect(ear).not.toHaveTextContent('SPOTLIGHT');
});

test('编目卡带上编号与「作者 · 类型 · 评分」', async () => {
  renderShowcase();
  fireEvent.click(within(stage()).getByRole('button', { name: '下一件精选' }));
  await within(stage()).findByRole('heading', { name: '第二件' });

  expect(stage()).toHaveTextContent('NO.033');
  expect(stage()).toHaveTextContent('匿名作者 · 网页作品 · 4.9 分');
});

test('不自动轮播：放着不动，大窗一直停在同一件', async () => {
  renderShowcase();
  await within(stage()).findByRole('heading', { name: '第一件' });

  vi.useFakeTimers();
  fireEvent.focus(document.body);
  vi.advanceTimersByTime(60_000);
  expect(within(stage()).getByRole('heading').textContent).toBe('第一件');
});

test('靠按钮翻件：下一件、上一件与分段进度线都能换', async () => {
  renderShowcase();
  await within(stage()).findByRole('heading', { name: '第一件' });

  fireEvent.click(within(stage()).getByRole('button', { name: '下一件精选' }));
  expect(within(stage()).getByRole('heading').textContent).toBe('第二件');
  fireEvent.click(within(stage()).getByRole('button', { name: '上一件精选' }));
  expect(within(stage()).getByRole('heading').textContent).toBe('第一件');
  // 越过队首时绕到队尾
  fireEvent.click(within(stage()).getByRole('button', { name: '上一件精选' }));
  expect(within(stage()).getByRole('heading').textContent).toBe('第三件');

  const progress = within(stage()).getByRole('group', { name: '切换精选作品' });
  const segments = within(progress).getAllByRole('button');
  expect(segments).toHaveLength(3);
  expect(segments[2]).toHaveAttribute('aria-current', 'true');
  fireEvent.click(segments[0]);
  expect(within(stage()).getByRole('heading').textContent).toBe('第一件');
});

test('键盘左右键同样翻件', async () => {
  renderShowcase();
  await within(stage()).findByRole('heading', { name: '第一件' });

  fireEvent.keyDown(stage(), { key: 'ArrowRight' });
  expect(within(stage()).getByRole('heading').textContent).toBe('第二件');
});

test('访客态的精选目录点一下切到那一件', async () => {
  renderShowcase();
  fireEvent.click(await screen.findByRole('button', { name: '切换到 第三件' }));
  expect(within(stage()).getByRole('heading').textContent).toBe('第三件');
});
