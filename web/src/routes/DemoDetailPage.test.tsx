import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import {
  addCollectionItem,
  getCollectionStatus,
  getDemo,
  listCollections,
  listRelatedDemos,
  removeCollectionItem,
} from '@/api';
import { readHistory } from '@/features/history/local-history';
const auth = vi.hoisted(() => ({
  me: null as null | { sub: string; username: string },
}));

vi.mock('@/features/auth/AuthContext', () => ({
  useAuth: () => ({ ...auth, isLoading: false, isError: false, setMe: vi.fn(), signOut: vi.fn() }),
}));

import {
  DemoDetailPage,
  DemoDownload,
  DemoPreview,
  hasInAppHistory,
  tombstoneText,
} from './DemoDetailPage';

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
 * 墓碑文案按「怎么消失的」分三种。标准对象 §ST-2 要求 archived 与 removed 的墓碑内容
 * **必须不同**——一个是作者自己下架，一个是平台移除，混成一句「作品不存在」会让作者
 * 以为自己的东西被删了。
 */
test('归档：文案说的是作者自己下架', () => {
  const text = tombstoneText({ lifecycleState: 'archived' });
  expect(text.title).toContain('作者已下架');
});

test('移除：文案说的是平台移除，不能与归档同句', () => {
  const archived = tombstoneText({ lifecycleState: 'archived' });
  const removed = tombstoneText({ lifecycleState: 'removed' });
  expect(removed.title).toContain('已被移除');
  expect(removed.title).not.toBe(archived.title);
  expect(removed.description).not.toBe(archived.description);
});

/**
 * 软删不再是墓碑。
 *
 * 旧断言写「已删除但 lifecycle 仍是 published 时走三种文案之一」，那是把
 * `deleted_at` 当成了墓碑的一种。生命周期 §4.1 相反：删了就是不存在（对访客 404），
 * 墓碑只属于 `archived` / `removed`。所以这里改为钉「非墓碑状态给兜底文案」，
 * 并确保兜底文案**不与 archived/removed 混同**——真走到它说明前后端假设不一致。
 */
test('非墓碑状态走兜底文案，且不与下架/移除混同', () => {
  const fallback = tombstoneText({ lifecycleState: 'published' });
  const archived = tombstoneText({ lifecycleState: 'archived' });
  const removed = tombstoneText({ lifecycleState: 'removed' });
  expect(fallback.title).not.toBe(archived.title);
  expect(fallback.title).not.toBe(removed.title);
});

/**
 * 预览的 sandbox 属性是第二道隔离（第一道是服务端 CSP）。
 * 这两条断言不是形式检查：`allow-same-origin` 一加，脚本就能读主站的
 * cookie 与 localStorage，然后带着访问者身份去调任何接口。
 */
test('预览 iframe 不带 allow-same-origin', () => {
  render(
    <MemoryRouter>
      <DemoPreview slug="demo-abc" />
    </MemoryRouter>,
  );
  const frame = screen.getByTitle('作品预览');
  const sandbox = frame.getAttribute('sandbox') ?? '';
  expect(sandbox).toContain('allow-scripts');
  expect(sandbox).not.toContain('allow-same-origin');
  expect(sandbox).not.toContain('allow-top-navigation');
});

test('预览 iframe 指向该作品的预览路径', () => {
  render(
    <MemoryRouter>
      <DemoPreview slug="demo-abc" />
    </MemoryRouter>,
  );
  expect(screen.getByTitle('作品预览')).toHaveAttribute('src', '/preview/demo-abc/');
});

test('外链作品不嵌 iframe，只给一个跳出去的入口', async () => {
  vi.mocked(getDemo).mockResolvedValue({
    status: 200,
    data: detail({ demoType: 'link', lifecycleState: 'published', downloadable: false }),
  } as never);
  renderPage();

  // 外部站点自己的 X-Frame-Options / frame-ancestors 不归我们决定，嵌进去只会白屏。
  expect(screen.queryByTitle('作品预览')).toBeNull();
  const link = await screen.findByRole('link', { name: '打开作品' });
  expect(link).toHaveAttribute('href', '/preview/demo-a/');
  expect(link).toHaveAttribute('target', '_blank');
  expect(link.getAttribute('rel')).toContain('noreferrer');
});

/**
 * 下载入口的 href 必须是 /download/{slug}。
 *
 * 这条断言钉的是「与 `/preview` 分家」这个决定：把下载塞回预览路径，
 * 浏览器会按 Content-Type 渲染而不是落盘，作品里的脚本就跑到页面里来了。
 */
test('下载入口指向该作品的下载路径', () => {
  render(
    <MemoryRouter>
      <DemoDownload slug="demo-abc" />
    </MemoryRouter>,
  );
  expect(screen.getByRole('link', { name: '下载作品' })).toHaveAttribute(
    'href',
    '/download/demo-abc',
  );
});

/**
 * 作者、发布时间、模型声明这三项是 DEMO-042 九项里最容易被漏掉的三项——
 * 它们在库里一直有值，只是没人读出来过。
 *
 * 发布时间断言的是「渠道发布时间」而不是 `createdAt`：两个日期故意给成不同的月份，
 * 取错了断言会红。
 */
test('详情显示作者、发布时间与模型声明', async () => {
  vi.mocked(getDemo).mockResolvedValue({
    status: 200,
    data: detail({
      models: [{ slug: 'deepseek-chat', name: 'DeepSeek Chat', vendor: 'DeepSeek' }],
      classifications: [
        { dimension: 'genre', slug: 'game', label: '小游戏' },
        { dimension: 'technique', slug: '3D建模', label: '3D建模' },
      ],
    }),
  } as never);

  renderPage();

  await waitFor(() => expect(screen.getByRole('link', { name: 'Alice' })).toBeInTheDocument());
  // createdAt 是 1 月、publishedAt 是 2 月：页面必须显示后者。
  expect(screen.getByText(/发布 2026\/2\/3/)).toBeInTheDocument();
  // 模型名现在是链接（点进模型页），所以「模型声明：」与模型名不在同一个文本节点里。
  expect(screen.getByText(/模型声明：/)).toBeInTheDocument();
  const modelLink = screen.getByRole('link', { name: 'DeepSeek Chat' });
  expect(modelLink).toHaveAttribute('href', '/models/deepseek-chat');
  expect(screen.getByText(/作者自述，未经核验/)).toBeInTheDocument();
});

/**
 * 模型声明还要带「用的是哪一版」：作者选了就显示 label，没选就显示「未固定」。
 *
 * 没填**不能**顺手写成「最新版」——那是替作者说一句他没说过的话（E06）。所以两条
 * 断言必须同时存在：一条钉住 label 出来，一条钉住 null 变成「未固定」。
 */
test('模型声明显示作者选定的版本，没填的显示未固定', async () => {
  vi.mocked(getDemo).mockResolvedValue({
    status: 200,
    data: detail({
      models: [
        {
          slug: 'glm-5',
          name: 'GLM-5',
          vendor: '智谱',
          checkpoint: { label: '1017', releasedOn: '2026-10-17' },
        },
        { slug: 'deepseek-chat', name: 'DeepSeek Chat', vendor: 'DeepSeek', checkpoint: null },
      ],
    }),
  } as never);

  renderPage();

  const fixed = await screen.findByText('1017 版');
  expect(fixed.getAttribute('title')).toBe('发布于 2026-10-17');

  const unfixed = screen.getByText('未固定');
  // 同一段声明里：既有版本标记，也有没填的那个模型名。
  const paragraph = unfixed.closest('p');
  expect(paragraph?.textContent).toContain('DeepSeek Chat');
  expect(paragraph?.textContent).toContain('1017 版');
  // 「未固定」不是默认成最新版的另一种写法：页面上不许出现「最新版」。
  expect(screen.queryByText(/最新版/)).toBeNull();
});

/**
 * 没有对外版本时 `publishedAt` 是 null。拿 `createdAt` 顶上却仍写「发布」，
 * 草稿页就成了「未发布却标着发布日」（issue #375）。
 */
test('未发布的作品显示创建时间，不写「发布」', async () => {
  vi.mocked(getDemo).mockResolvedValue({
    status: 200,
    data: detail({
      publishedAt: null,
      lifecycleState: 'draft',
      moderationState: 'pending',
      isAuthor: true,
      canEdit: true,
      lifecycleActions: { edit: true, archive: false, restore: false, delete: true },
    }),
  } as never);

  renderPage();

  await waitFor(() => expect(screen.getByRole('link', { name: 'Alice' })).toBeInTheDocument());
  expect(screen.getByText(/创建于 2026\/1\/1/)).toBeInTheDocument();
  expect(screen.queryByText(/发布 2026/)).toBeNull();
});

/**
 * 软删之后服务端不再返回标题，`h1` 会整个空掉——作者只能凭 URL 认人（issue #372）。
 * 占位只在 `restore` 动作存在时启用，别把普通缺标题的作品也说成已删除。
 */
test('已删除的作品有标题占位，作者还能认出来', async () => {
  vi.mocked(getDemo).mockResolvedValue({
    status: 200,
    data: detail({
      title: '',
      isAuthor: true,
      lifecycleActions: { edit: false, archive: false, restore: true, delete: false },
    }),
  } as never);

  renderPage();

  expect(await screen.findByRole('heading', { name: '已删除的作品' })).toBeInTheDocument();
});

/**
 * 没有声明时不出现「模型声明：」这一行。
 *
 * 空数组还渲染的话，页面会出现一行「模型声明：」后面什么都没有——
 * 读者会以为加载失败。
 */
/**
 * 分类要显示出来。
 *
 * 分类挂作品、模型挂版本，两处渲染的是不同的数据。漏掉分类的表现是
 * 「作者打了标签但页面上什么都没有」，而且不报任何错。
 *
 * 链接也一起断言：分类标签是入口，指错了地方（比如少 encode 中文）
 * 会把用户带到 404，而页面本身看起来完全正常。
 */
test('详情显示作品分类，并链到对应筛选', async () => {
  vi.mocked(getDemo).mockResolvedValue({
    status: 200,
    data: detail({
      classifications: [
        { dimension: 'genre', slug: 'game', label: '小游戏' },
        { dimension: 'technique', slug: '3D建模', label: '3D建模' },
      ],
    }),
  } as never);
  renderPage();

  expect(await screen.findByText('分类')).toBeInTheDocument();
  // 主分类有两处入口：封面耳签的面包屑、档案信息里的分类签，链到同一处
  const primaryLinks = screen.getAllByRole('link', { name: '小游戏' });
  expect(primaryLinks).toHaveLength(2);
  for (const link of primaryLinks) {
    expect(link).toHaveAttribute('href', '/classifications/genre/game');
  }
  expect(screen.getByRole('link', { name: '作品库' })).toHaveAttribute('href', '/demos');
  // 耳签里的分类名前带色带圆点，圆点不进链接的可访问名
  expect(screen.getByRole('link', { name: '3D建模' })).toHaveAttribute(
    'href',
    '/classifications/technique/' + encodeURIComponent('3D建模'),
  );
});

test('没有模型声明时不渲染那一行', async () => {
  vi.mocked(getDemo).mockResolvedValue({ status: 200, data: detail() } as never);
  renderPage();
  await waitFor(() => expect(screen.getByRole('link', { name: 'Alice' })).toBeInTheDocument());
  expect(screen.queryByText(/模型声明：/)).toBeNull();
});

/**
 * 作者看自己还没过审的作品时，页面必须说出「审核中」。
 *
 * 不说的话，作者看到的是一个正常的详情页（标题、简介、统计全在），
 * 会以为作品已经上线，然后到作品库里找不到自己。
 */
test('作者看待审作品时看到审核中', async () => {
  vi.mocked(getDemo).mockResolvedValue({
    status: 200,
    data: detail({ canEdit: true, moderationState: 'pending', lifecycleState: 'draft' }),
  } as never);

  renderPage();

  await waitFor(() => expect(screen.getByText(/审核中/)).toBeInTheDocument());
});

/**
 * 「已发布 + 待审」是作者改稿的正常状态：对外内容由 published_revision_id 决定，
 * 审核态只描述当前版本。那时作品还在库里、也还发布着——文案必须说这件事，
 * 否则作者会以为自己的作品下线了，下一步就是再去点一次发布。
 */
test('已发布的作品改稿待审时，文案说的是「线上仍是上一版」', async () => {
  vi.mocked(getDemo).mockResolvedValue({
    status: 200,
    data: detail({ canEdit: true, moderationState: 'pending', lifecycleState: 'published' }),
  } as never);

  renderPage();

  await waitFor(() => expect(screen.getByText(/新版本审核中/)).toBeInTheDocument());
  expect(screen.getByText(/线上仍是上一版/)).toBeInTheDocument();
  expect(screen.queryByText(/不会出现在作品库里/)).toBeNull();
});

test('已发布的作品改稿被驳回时，也先说线上仍在服务', async () => {
  vi.mocked(getDemo).mockResolvedValue({
    status: 200,
    data: detail({ canEdit: true, moderationState: 'rejected', lifecycleState: 'published' }),
  } as never);

  renderPage();

  await waitFor(() => expect(screen.getByText(/新版本未通过审核/)).toBeInTheDocument());
  expect(screen.getByText(/线上仍是上一版/)).toBeInTheDocument();
});

/**
 * 已通过的作品不显示这条——否则每个作者打开自己的作品都会看到一句「审核中」。
 */
test('已通过的作品不显示审核提示', async () => {
  vi.mocked(getDemo).mockResolvedValue({
    status: 200,
    data: detail({ canEdit: true, moderationState: 'approved' }),
  } as never);

  renderPage();

  await waitFor(() => expect(screen.getByRole('link', { name: 'Alice' })).toBeInTheDocument());
  expect(screen.queryByText(/审核中/)).toBeNull();
  expect(screen.queryByText(/审核未通过/)).toBeNull();
});

describe('返回上一页', () => {
  // 事故现场：从排行榜点进详情，点「← 返回作品库」被送去作品库，来路丢了。
  test('只有站内有上一层时才退，站外与直达都算没有', () => {
    expect(hasInAppHistory({ idx: 2 })).toBe(true);
    expect(hasInAppHistory({ idx: 0 })).toBe(false);
    expect(hasInAppHistory({})).toBe(false);
    expect(hasInAppHistory(null)).toBe(false);
    expect(hasInAppHistory(undefined)).toBe(false);
  });

  test('直达详情页（无站内历史）时兜底回作品库', async () => {
    vi.mocked(getDemo).mockResolvedValue({ status: 200, data: detail() } as never);
    vi.mocked(listRelatedDemos).mockResolvedValue({ status: 200, data: { items: [] } } as never);
    // jsdom 里 history.state 默认为 null，等价于从地址栏打开这一页。
    window.history.replaceState(null, '');

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/demos/demo-a']}>
          <Routes>
            <Route path="/demos/:slug" element={<DemoDetailPage />} />
            <Route path="/demos" element={<div>作品库列表</div>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: /返回上一页/ }));

    expect(await screen.findByText('作品库列表')).toBeTruthy();
  });
});

/**
 * 本机历史（#426）：详情能打开才记，墓碑与不存在不是「看过」。
 * 这里只钉副作用，历史页自己的用例在 HistoryPage.test.tsx。
 */
test('浏览已发布的作品会写一条本机历史', async () => {
  localStorage.clear();
  vi.mocked(getDemo).mockResolvedValue({ status: 200, data: detail() } as never);
  vi.mocked(listRelatedDemos).mockResolvedValue({ status: 200, data: { items: [] } } as never);

  renderPage();
  await screen.findByText('钢琴卷帘');

  await waitFor(() => {
    const entries = readHistory();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ slug: 'demo-a', title: '钢琴卷帘' });
  });
  localStorage.clear();
});

test('墓碑不写本机历史', async () => {
  localStorage.clear();
  vi.mocked(getDemo).mockResolvedValue({
    status: 200,
    data: detail({ lifecycleState: 'archived', isAuthor: true }),
  } as never);
  vi.mocked(listRelatedDemos).mockResolvedValue({ status: 200, data: { items: [] } } as never);

  renderPage();
  await screen.findByText(/作者已下架/);

  expect(readHistory()).toEqual([]);
  localStorage.clear();
});

// #425：作者名是进作者页的入口（DEMO-043「从详情继续到作者」）。
test('作者名链到作者主页', async () => {
  vi.mocked(getDemo).mockResolvedValue({ status: 200, data: detail() } as never);
  vi.mocked(listRelatedDemos).mockResolvedValue({ status: 200, data: { items: [] } } as never);

  renderPage();

  expect(await screen.findByRole('link', { name: 'Alice' })).toHaveAttribute('href', '/u/alice');
});

// ---- 三段式：封面页 → 运行台 → 附页（方案 §4.2）----
// 以前封面耳签和运行台耳签都写分类，读者以为有两个分类。现在封面写「编号 · 分类」，运行台写「运行台 · slug」。
test('封面耳签写编号与分类，运行台耳签写运行台与 slug，不再重复分类', async () => {
  vi.mocked(getDemo).mockResolvedValue({
    status: 200,
    data: detail({
      no: 33,
      classifications: [{ dimension: 'genre', slug: 'game', label: '小游戏' }],
    }),
  } as never);
  const { container } = renderPage();
  // 等作品题名出来（加载中的页头也有一级标题，只等「有一级标题」会过早放行）
  await screen.findByRole('heading', { level: 1, name: '钢琴卷帘' });

  const coverEar = container.querySelector('.pp-filed__ear');
  expect(coverEar).toHaveTextContent('NO.033');
  expect(coverEar).toHaveTextContent('小游戏');

  const stageEar = container.querySelector('.pp-stage-frame .pp-tab');
  expect(stageEar).toHaveTextContent('运行台');
  expect(stageEar).toHaveTextContent('demo-a');
  expect(stageEar).not.toHaveTextContent('小游戏');
});

test('老服务端不带编号时封面耳签写「作品档案 · 分类」，也没有编号水印', async () => {
  vi.mocked(getDemo).mockResolvedValue({
    status: 200,
    data: detail({
      classifications: [{ dimension: 'genre', slug: 'game', label: '小游戏' }],
    }),
  } as never);
  const { container } = renderPage();
  await screen.findByRole('heading', { level: 1, name: '钢琴卷帘' });

  expect(container.querySelector('.pp-filed__ear')).toHaveTextContent('作品档案');
  expect(container.querySelector('[class*="archiveMark"]')).toBeNull();
});

test('编号水印压在封面上：四位补零，对辅助技术隐藏', async () => {
  vi.mocked(getDemo).mockResolvedValue({ status: 200, data: detail({ no: 33 }) } as never);
  const { container } = renderPage();
  await screen.findByRole('heading', { level: 1, name: '钢琴卷帘' });

  const mark = container.querySelector('[class*="archiveMark"]');
  expect(mark).toHaveTextContent('0033');
  expect(mark).toHaveAttribute('aria-hidden', 'true');
});

test('作者注销后封面写「匿名作者」，不再写「未知作者」', async () => {
  vi.mocked(getDemo).mockResolvedValue({
    status: 200,
    data: detail({ author: { username: '', displayName: '' } }),
  } as never);
  const { container } = renderPage();
  await screen.findByRole('heading', { level: 1, name: '钢琴卷帘' });

  expect(container.textContent).toContain('匿名作者');
  expect(container.textContent).not.toContain('未知作者');
});

test('封面只在有人评过分时带评分摘要；没人评过时这句留给评分附页', async () => {
  vi.mocked(getDemo).mockResolvedValue({
    status: 200,
    data: detail({ rating: { average: 4.86, count: 12, mine: null } }),
  } as never);
  const first = renderPage();
  await screen.findByRole('heading', { level: 1, name: '钢琴卷帘' });
  expect(first.container.querySelector('.pp-filed__ear')?.closest('section')).toHaveTextContent(
    '4.9 分 · 12 人评过',
  );
  first.unmount();

  vi.mocked(getDemo).mockResolvedValue({ status: 200, data: detail() } as never);
  const second = renderPage();
  await screen.findByRole('heading', { level: 1, name: '钢琴卷帘' });
  const cover = second.container.querySelector('.pp-filed__ear')?.closest('section');
  expect(cover).not.toHaveTextContent('评分');
  // 评分附页自己说明还没人评分，而且只说一次
  expect(second.getAllByText('还没有人评分')).toHaveLength(1);
});

// 「宽屏展开」曾经不改宽度。现在它真的把运行台推出正文，再点一次收回来。
test('「宽屏展开」真的把运行台推出版心，再点一次收回', async () => {
  renderPage();
  const toggle = await screen.findByRole('button', { name: '宽屏展开' });
  const section = () => screen.getByTitle('作品预览').closest('section');

  expect(section()?.className).not.toContain('stageWide');
  fireEvent.click(toggle);
  expect(await screen.findByRole('button', { name: '收起宽屏' })).toBeInTheDocument();
  expect(section()?.className).toContain('stageWide');

  fireEvent.click(screen.getByRole('button', { name: '收起宽屏' }));
  expect(await screen.findByRole('button', { name: '宽屏展开' })).toBeInTheDocument();
  expect(section()?.className).not.toContain('stageWide');
});

test.each([true, false])('仅下载包不创建预览框，下载入口遵循权限 %s', async (downloadable) => {
  vi.mocked(getDemo).mockResolvedValue({
    status: 200,
    data: detail({
      demoType: 'zip',
      lifecycleState: 'published',
      downloadOnly: true,
      downloadable,
    }),
  } as never);
  renderPage();
  expect(await screen.findByText(/本版仅供下载/)).toBeInTheDocument();
  expect(screen.queryByTitle('作品预览')).toBeNull();
  const download = screen.queryByRole('link', { name: '下载作品' });
  if (downloadable) expect(download).toHaveAttribute('href', '/download/demo-a');
  else expect(download).toBeNull();
});
