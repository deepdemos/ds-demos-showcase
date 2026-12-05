import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, expect, test, vi } from 'vitest';
import {
  addCollectionItem,
  deleteDemoRating,
  getCollectionStatus,
  getDemo,
  listCollections,
  listDemoTimeline,
  listRelatedDemos,
  putDemoRating,
  removeCollectionItem,
} from '@/api';
const auth = vi.hoisted(() => ({
  me: null as null | { sub: string; username: string },
}));

vi.mock('@/features/auth/AuthContext', () => ({
  useAuth: () => ({ ...auth, isLoading: false, isError: false, setMe: vi.fn(), signOut: vi.fn() }),
}));

import { DemoDetailPage } from './DemoDetailPage';

vi.mock('@/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api')>();
  return {
    ...actual,
    getDemo: vi.fn(),
    // 记浏览是 fire-and-forget：不 mock 就会去打真 fetch，落进 catch 里静默失败，
    // 测试仍是绿的但控制台会有一串噪音。
    postDemoView: () => Promise.resolve({ status: 204 }),
    putDemoRating: vi.fn(),
    deleteDemoRating: vi.fn(),
    // 作品动态：作者视图会挂这个区块，不 mock 就会去发真请求。
    listDemoTimeline: vi.fn(),
    // 相关作品同理：详情页尾部总会挂它。
    listRelatedDemos: vi.fn(),
    // 收藏入口：访客态不该请求，登录态用例自己设置返回值。
    getCollectionStatus: vi.fn(),
    listCollections: vi.fn(),
    addCollectionItem: vi.fn(),
    removeCollectionItem: vi.fn(),
  };
});

beforeEach(() => {
  auth.me = null;
  vi.mocked(getCollectionStatus).mockReset();
  vi.mocked(listCollections).mockReset();
  vi.mocked(addCollectionItem).mockReset();
  vi.mocked(removeCollectionItem).mockReset();
});

// 默认「没有任何动作」：绝大多数用例关心的是详情本身，不是动态。
// 需要动作的用例自己 mockResolvedValue 覆盖。
const timelineEmpty = { status: 200, data: { items: [] } };

const detail = (over: Record<string, unknown> = {}) => ({
  slug: 'demo-a',
  title: '钢琴卷帘',
  description: '把 MIDI 画成瀑布的样子。',
  coverUrl: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  publishedAt: '2026-02-03T00:00:00Z',
  lifecycleState: 'published',
  demoType: 'web',
  downloadable: false,
  canEdit: false,
  isAuthor: false,
  moderationState: 'approved',
  viewCount: 0,
  downloadCount: 0,
  rating: { average: 0, count: 0, mine: null },
  lifecycleActions: { edit: false, archive: false, restore: false, delete: false },
  author: { username: 'alice', displayName: 'Alice' },
  models: [],
  classifications: [],
  ...over,
});

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/demos/demo-a']}>
        <Routes>
          <Route path="/demos/:slug" element={<DemoDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/**
 * 详情页附页区的用例：评分、作品动态、相关作品、收藏。
 * 与 DemoDetailPage.test.tsx 共用同一套 mock 与夹具（两个文件各自 vi.mock，写法保持一致）；
 * 拆开只为守住单文件 800 行上限。
 */
/**
 * 评分区的三件事。缺任何一条这块就是摆设：显示不出来 = 没人知道有评分；
 * 点星不写 = 打了等于没打；错误不显示 = 用户以为打上了。
 */
test('详情显示平均分与票数', async () => {
  vi.mocked(getDemo).mockResolvedValue({
    status: 200,
    data: detail({ rating: { average: 4.5, count: 12, mine: null } }),
  } as never);
  renderPage();
  await waitFor(() => expect(screen.getByText(/平均 4\.50 分，12 人评过/)).toBeTruthy());
});

test('点星会把分数写回去', async () => {
  vi.mocked(putDemoRating).mockResolvedValue({
    status: 200,
    data: { average: 5, count: 1, mine: 5 },
  } as never);
  vi.mocked(getDemo).mockResolvedValue({
    status: 200,
    data: detail({ rating: { average: 0, count: 0, mine: null } }),
  } as never);
  renderPage();
  await waitFor(() => expect(screen.getByText(/还没有人评分/)).toBeTruthy());
  screen.getByRole('radio', { name: '打 5 分' }).click();
  await waitFor(() =>
    expect(vi.mocked(putDemoRating)).toHaveBeenCalledWith('demo-a', { score: 5 }),
  );
});

test('点已选中的那颗星是撤销', async () => {
  vi.mocked(deleteDemoRating).mockResolvedValue({
    status: 200,
    data: { average: 0, count: 0, mine: null },
  } as never);
  vi.mocked(getDemo).mockResolvedValue({
    status: 200,
    data: detail({ rating: { average: 3, count: 1, mine: 3 } }),
  } as never);
  renderPage();
  const selected = await screen.findByRole('radio', { name: /取消评分/ });
  selected.click();
  await waitFor(() => expect(vi.mocked(deleteDemoRating)).toHaveBeenCalledWith('demo-a'));
});

test('打分失败时把原因显示出来', async () => {
  vi.mocked(putDemoRating).mockResolvedValue({ status: 503 } as never);
  vi.mocked(getDemo).mockResolvedValue({
    status: 200,
    data: detail({ rating: { average: 0, count: 0, mine: null } }),
  } as never);
  renderPage();
  // 等数据到位再点：详情是异步查询，抢在渲染前点会点到空气（这也是
  // 「点了没反应」在真实页面里最容易被误判成实现坏了的场景）。
  await waitFor(() => expect(screen.getByText(/还没有人评分/)).toBeTruthy());
  screen.getByRole('radio', { name: '打 2 分' }).click();
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('打分失败'));
});

// 作品动态：服务端只给作者，所以这里要钉两件事——作者看得到，访客连请求都不发。
test('作者能看到作品动态，按时间倒序显示动作与操作人', async () => {
  vi.mocked(listDemoTimeline).mockResolvedValue({
    status: 200,
    data: {
      items: [
        {
          kind: 'publish',
          at: '2026-02-03T10:00:00Z',
          message: '发布到 deep',
          actorName: null,
        },
        {
          kind: 'approve',
          at: '2026-02-03T09:58:00Z',
          message: '内容合格',
          actorName: 'Alice',
        },
      ],
    },
  } as never);
  vi.mocked(getDemo).mockResolvedValue({
    status: 200,
    data: detail({ isAuthor: true, canEdit: true }),
  } as never);

  renderPage();

  await waitFor(() => expect(screen.getByText('作品动态')).toBeTruthy());
  // 等动态本身渲染出来：标题在 isPending 时就已经在了，
  // 只等标题会抢在列表渲染之前断言（第一版就红在这里）。
  await waitFor(() => expect(screen.getByText('发布到 deep')).toBeTruthy());
  // 已知动作给中文，未知动作显示原始 kind（不要显示「未知动作」）。
  expect(screen.getByText('发布', { selector: 'span.font-medium' })).toBeTruthy();
  expect(screen.getByText('审核通过')).toBeTruthy();
  expect(screen.getByText('· Alice')).toBeTruthy();
  expect(vi.mocked(listDemoTimeline)).toHaveBeenCalledWith('demo-a');
});

test('访客不发作品动态请求', async () => {
  vi.mocked(getDemo).mockResolvedValue({
    status: 200,
    data: detail({ isAuthor: false }),
  } as never);

  renderPage();

  await waitFor(() => expect(screen.getByText('钢琴卷帘')).toBeTruthy());
  expect(vi.mocked(listDemoTimeline)).not.toHaveBeenCalled();
  expect(screen.queryByText('作品动态')).toBeNull();
});

test('还没有动作时说明「这里会记录什么」而不是空白', async () => {
  vi.mocked(listDemoTimeline).mockResolvedValue(timelineEmpty as never);
  vi.mocked(getDemo).mockResolvedValue({
    status: 200,
    data: detail({ isAuthor: true, canEdit: true }),
  } as never);

  renderPage();

  await waitFor(() => expect(screen.getByText('还没有动作')).toBeTruthy());
});

test('相关作品与分类标签一起显示', async () => {
  vi.mocked(getDemo).mockResolvedValue({ status: 200, data: detail() } as never);
  vi.mocked(listRelatedDemos).mockResolvedValue({
    status: 200,
    data: {
      items: [
        {
          slug: 'demo-b',
          title: '同分类的邻居',
          matchedIn: 'title',
          createdAt: '2026-01-05T00:00:00.000Z',
          lifecycleState: 'published',
          classifications: [{ dimension: 'genre', slug: 'game', label: '小游戏' }],
        },
      ],
    },
  } as never);

  renderPage();

  // 列表是查出来的，标题要等一次渲染。
  expect(await screen.findByText('相关作品')).toBeTruthy();
  expect(screen.getByText('同分类的邻居')).toBeTruthy();
  expect(screen.getByText('小游戏')).toBeTruthy();
  expect(screen.getByRole('link', { name: /同分类的邻居/ }).getAttribute('href')).toBe(
    '/demos/demo-b',
  );
});

test('没有相关作品时不渲染那个区块', async () => {
  vi.mocked(getDemo).mockResolvedValue({ status: 200, data: detail() } as never);
  vi.mocked(listRelatedDemos).mockResolvedValue({ status: 200, data: { items: [] } } as never);

  renderPage();

  await waitFor(() => expect(vi.mocked(listRelatedDemos)).toHaveBeenCalled());
  // 空区块比「暂无相关作品」更便宜：读者不该为一个空框付出注意力。
  expect(screen.queryByText('相关作品')).toBeNull();
});
// #438：详情页的收藏入口。两条路径分开：按钮切默认夹，勾选加指定夹。
test('登录后可以把作品收藏到默认夹', async () => {
  auth.me = { sub: 'u1', username: 'alice' };
  vi.mocked(getDemo).mockResolvedValue({ status: 200, data: detail() } as never);
  vi.mocked(listRelatedDemos).mockResolvedValue({ status: 200, data: { items: [] } } as never);
  vi.mocked(getCollectionStatus).mockResolvedValue({
    status: 200,
    data: { slug: 'demo-a', inDefault: false, collectionIds: [] },
  } as never);
  vi.mocked(listCollections).mockResolvedValue({
    status: 200,
    data: {
      items: [
        {
          id: 1,
          name: '默认收藏',
          description: '',
          isDefault: true,
          visibility: 'private',
          itemCount: 0,
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        },
      ],
    },
  } as never);
  vi.mocked(addCollectionItem).mockResolvedValue({ status: 204, data: undefined } as never);

  renderPage();
  fireEvent.click(await screen.findByRole('button', { name: '收藏' }));

  await waitFor(() => expect(addCollectionItem).toHaveBeenCalledWith(1, { slug: 'demo-a' }));
});

test('已收藏时按钮是「已收藏」，点击移出默认夹', async () => {
  auth.me = { sub: 'u1', username: 'alice' };
  vi.mocked(getDemo).mockResolvedValue({ status: 200, data: detail() } as never);
  vi.mocked(listRelatedDemos).mockResolvedValue({ status: 200, data: { items: [] } } as never);
  vi.mocked(getCollectionStatus).mockResolvedValue({
    status: 200,
    data: { slug: 'demo-a', inDefault: true, collectionIds: [] },
  } as never);
  vi.mocked(listCollections).mockResolvedValue({
    status: 200,
    data: {
      items: [
        {
          id: 1,
          name: '默认收藏',
          description: '',
          isDefault: true,
          visibility: 'private',
          itemCount: 1,
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        },
      ],
    },
  } as never);
  vi.mocked(removeCollectionItem).mockResolvedValue({ status: 204, data: undefined } as never);

  renderPage();
  fireEvent.click(await screen.findByRole('button', { name: '已收藏' }));

  await waitFor(() => expect(removeCollectionItem).toHaveBeenCalledWith(1, 'demo-a'));
});

test('加入指定夹：勾选自定义夹会调 addCollectionItem', async () => {
  auth.me = { sub: 'u1', username: 'alice' };
  vi.mocked(getDemo).mockResolvedValue({ status: 200, data: detail() } as never);
  vi.mocked(listRelatedDemos).mockResolvedValue({ status: 200, data: { items: [] } } as never);
  vi.mocked(getCollectionStatus).mockResolvedValue({
    status: 200,
    data: { slug: 'demo-a', inDefault: false, collectionIds: [] },
  } as never);
  vi.mocked(listCollections).mockResolvedValue({
    status: 200,
    data: {
      items: [
        {
          id: 1,
          name: '默认收藏',
          description: '',
          isDefault: true,
          visibility: 'private',
          itemCount: 0,
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        },
        {
          id: 2,
          name: '灵感夹',
          description: '',
          isDefault: false,
          visibility: 'private',
          itemCount: 0,
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        },
      ],
    },
  } as never);
  vi.mocked(addCollectionItem).mockResolvedValue({ status: 204, data: undefined } as never);

  renderPage();
  fireEvent.click(await screen.findByText('加入指定夹'));
  fireEvent.click(await screen.findByRole('checkbox', { name: '灵感夹' }));

  await waitFor(() => expect(addCollectionItem).toHaveBeenCalledWith(2, { slug: 'demo-a' }));
});
