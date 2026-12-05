import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { beforeEach, expect, test, vi } from 'vitest';
import { listClassifications, listDemos, listModels } from '@/api';
import { SearchPage } from './SearchPage';

vi.mock('@/api', () => ({
  listDemos: vi.fn(),
  listModels: vi.fn(),
  listClassifications: vi.fn(),
}));

const ok = (data: unknown) => ({ status: 200, data }) as never;
const demoPage = (items: Array<{ slug: string; title: string }>, total = items.length, page = 1) =>
  ok({
    items: items.map((i) => ({ ...i, coverUrl: null, createdAt: '2026-01-01T00:00:00Z' })),
    page,
    pageSize: 20,
    total,
  });
const modelsRes = (
  items: Array<{ slug: string; name: string; vendor: string; aliases?: string[] }>,
) => ok({ items: items.map((i) => ({ aliases: [], ...i })) });
const clsRes = (
  items: Array<{ dimension: 'genre' | 'technique' | 'subject'; slug: string; label: string }>,
) =>
  ok({
    dimensions: [
      { dimension: 'genre', label: '形态', mode: 'fixed' },
      { dimension: 'technique', label: '技术', mode: 'fixed' },
      { dimension: 'subject', label: '题材', mode: 'open' },
    ],
    items: items.map((i) => ({ demoCount: 1, ...i })),
  });

function LocationProbe() {
  const { pathname, search } = useLocation();
  return <output data-testid="location">{pathname + search}</output>;
}

beforeEach(() => {
  vi.mocked(listDemos).mockReset().mockResolvedValue(demoPage([]));
  vi.mocked(listModels).mockReset().mockResolvedValue(modelsRes([]));
  vi.mocked(listClassifications).mockReset().mockResolvedValue(clsRes([]));
});

function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <LocationProbe />
        <SearchPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

test('把关键词带给列表接口并显示结果', async () => {
  vi.mocked(listDemos).mockResolvedValue(demoPage([{ slug: 'demo-a', title: '钢琴卷帘' }]));
  renderAt('/search?q=钢琴');
  expect(await screen.findByRole('link', { name: /钢琴卷帘/ })).toHaveAttribute(
    'href',
    '/demos/demo-a',
  );
  expect(listDemos).toHaveBeenCalledWith(
    expect.objectContaining({ q: '钢琴', page: 1, pageSize: 20 }),
  );
  expect(screen.getByRole('link', { name: '查看全部作品' })).toHaveAttribute(
    'href',
    '/demos?q=' + encodeURIComponent('钢琴'),
  );
});

test('空关键词只显示输入提示，不发请求', async () => {
  renderAt('/search');
  expect(await screen.findByText('还没有搜索')).toBeInTheDocument();
  expect(listDemos).not.toHaveBeenCalled();
  expect(listModels).not.toHaveBeenCalled();
  expect(listClassifications).not.toHaveBeenCalled();
});
test('提交搜索词后更新 URL', async () => {
  renderAt('/search');
  await screen.findByText('还没有搜索');
  fireEvent.change(screen.getByLabelText('搜索作品'), { target: { value: '探针' } });
  fireEvent.click(screen.getByRole('button', { name: '搜索' }));
  await waitFor(() =>
    expect(listDemos).toHaveBeenLastCalledWith(expect.objectContaining({ q: '探针' })),
  );
  expect(screen.getByTestId('location')).toHaveTextContent(
    '/search?q=' + encodeURIComponent('探针'),
  );
});
test.each([
  { path: '/search?q=flux', headings: ['作品', '模型', '分类'], pressed: '全部' },
  { path: '/search?type=models&q=flux', headings: ['模型'], pressed: '模型' },
  { path: '/search?type=lol&q=flux', headings: ['作品', '模型', '分类'], pressed: '全部' },
])('按 type 分组与非法 type 回落：$path', async ({ path, headings, pressed }) => {
  vi.mocked(listDemos).mockResolvedValue(demoPage([{ slug: 'flux-demo', title: 'Flux 演示' }]));
  vi.mocked(listModels).mockResolvedValue(
    modelsRes([{ slug: 'flux-1', name: 'Flux.1', vendor: 'BFL' }]),
  );
  renderAt(path);
  await screen.findByRole('link', { name: 'Flux.1' });
  expect(
    screen
      .getAllByRole('heading', { level: 2, name: /^(作品|模型|分类)$/ })
      .map((h) => h.textContent),
  ).toEqual(headings);
  expect(screen.getByRole('button', { name: pressed })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('link', { name: '查看全部模型' })).toHaveAttribute('href', '/models');
  if (headings.includes('分类')) {
    expect(screen.getByText('没有匹配的分类。')).toBeInTheDocument();
  }
});
test('切换 type 只改 URL，不重新请求接口', async () => {
  vi.mocked(listDemos).mockResolvedValue(demoPage([{ slug: 'flux-demo', title: 'Flux 演示' }]));
  vi.mocked(listModels).mockResolvedValue(
    modelsRes([{ slug: 'flux-1', name: 'Flux.1', vendor: 'BFL' }]),
  );
  vi.mocked(listClassifications).mockResolvedValue(
    clsRes([{ dimension: 'technique', slug: 'flux-sim', label: '通量模拟' }]),
  );
  renderAt('/search?q=flux');
  await screen.findByRole('link', { name: 'Flux.1' });
  fireEvent.click(screen.getByRole('button', { name: '模型' }));
  fireEvent.click(screen.getByRole('button', { name: '分类' }));
  expect(screen.getByTestId('location')).toHaveTextContent('/search?q=flux&type=classifications');
  expect(screen.getByRole('link', { name: '通量模拟' })).toBeInTheDocument();
  expect(listDemos).toHaveBeenCalledTimes(1);
  expect(listModels).toHaveBeenCalledTimes(1);
  expect(listClassifications).toHaveBeenCalledTimes(1);
});
test('模型与分类前端过滤且各最多展示 20 条', async () => {
  const models = Array.from({ length: 22 }, (_, i) => ({
    slug: 'm-' + i,
    name: i === 0 ? 'Alpha' : 'Other ' + i,
    vendor: i === 1 ? 'AlphaLabs' : 'Vendor',
    aliases: i === 2 ? ['alpha-pro'] : ['alpha-' + i],
  }));
  models.push({ slug: 'unrelated', name: 'Beta', vendor: 'Gamma', aliases: [] });
  vi.mocked(listModels).mockResolvedValue(modelsRes(models));
  const classifications: Array<{
    dimension: 'genre' | 'technique' | 'subject';
    slug: string;
    label: string;
  }> = [
    ...Array.from({ length: 21 }, (_, i) => ({
      dimension: 'technique' as const,
      slug: 'alpha-t-' + i,
      label: '技术项 ' + i,
    })),
    { dimension: 'genre', slug: 'alpha-genre', label: '着色器' },
    { dimension: 'subject', slug: 'chess', label: '国际象棋' },
  ];
  vi.mocked(listClassifications).mockResolvedValue(clsRes(classifications));
  const first = renderAt('/search?q=ALPHA');
  const modelSec = (await screen.findByRole('heading', { name: '模型' })).closest('section')!;
  expect(await within(modelSec).findByText('共 22 条')).toBeInTheDocument();
  expect(within(modelSec).getAllByRole('listitem')).toHaveLength(20);
  expect(within(modelSec).queryByRole('link', { name: 'Beta' })).toBeNull();
  const clsSec = screen.getByRole('heading', { name: '分类' }).closest('section')!;
  expect(within(clsSec).getByText('共 22 条')).toBeInTheDocument();
  expect(within(clsSec).getAllByRole('listitem')).toHaveLength(20);
  expect(within(clsSec).getByRole('link', { name: '技术项 0' })).toHaveAttribute(
    'href',
    '/classifications/technique/alpha-t-0',
  );
  first.unmount();
  renderAt('/search?type=classifications&q=技术');
  expect(await screen.findByText('共 21 条')).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: '国际象棋' })).toBeNull();
});

/**
 * 搜索词要「可见可清除」：工具条里的「清除」连页码一起清（与作品库同名同义），
 * 清完回到「还没有搜索」，而不是停在一份没有关键词的结果里。
 */
test('有关键词时工具条出现「清除」，点击后回到还没有搜索', async () => {
  vi.mocked(listDemos).mockResolvedValue(demoPage([]));
  renderAt('/search?q=探针');

  // 工具条按钮叫「清除」，空态里的动作叫「清除搜索」——两个名字不撞车。
  fireEvent.click(await screen.findByRole('button', { name: '清除' }));

  await waitFor(() => expect(screen.getByText('还没有搜索')).toBeInTheDocument());
  expect(screen.getByLabelText('搜索作品')).toHaveProperty('value', '');
});
