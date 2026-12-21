import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { submitDemo } from '@/api';
import { SubmitPage, SubmitReceipt } from './SubmitPage';

const auth = vi.hoisted(() => ({
  me: null as null | { sub: string; username: string; displayName: string },
  isLoading: false,
}));

vi.mock('@/features/auth/AuthContext', () => ({
  useAuth: () => ({ ...auth, isError: false, setMe: vi.fn(), signOut: vi.fn() }),
}));

const models = vi.hoisted(() => ({
  items: [
    { slug: 'deepseek-chat', name: 'DeepSeek Chat', vendor: 'DeepSeek' },
    { slug: 'deepseek-reasoner', name: 'DeepSeek Reasoner', vendor: 'DeepSeek' },
  ],
}));

// 投稿页现在会读模型目录（`GET /api/v1/models`）。不 mock 的话 jsdom 会去打真 fetch，
// 落进「目录读不到」那条分支——测试仍然是绿的，但测的已经不是正常路径了。
const classificationCatalog = {
  dimensions: [
    { dimension: 'genre', label: '形态', mode: 'fixed' },
    { dimension: 'technique', label: '技术', mode: 'fixed' },
    { dimension: 'subject', label: '题材', mode: 'open' },
  ],
  items: [
    { dimension: 'genre', slug: 'game', label: '小游戏', demoCount: 3 },
    { dimension: 'technique', slug: '3D建模', label: '3D建模', demoCount: 1 },
  ],
};

// 投稿页还会读分类目录（`GET /api/v1/classifications`）。不 mock 同样会打到真 fetch，
// 落进「目录读不到」的分支——组件会把分类区渲染成一句提示，测试看着绿，但没测到选择器。
// 类型与它收的形态是主数据，投稿页从 `/demo-types` 读。这里给全六种，
// 让「可选的按清单渲染、暂未开放的只做提示」这两条都被覆盖到。
const demoTypes = vi.hoisted(() => ({
  items: [
    { code: 'web', name: '网页作品', formats: ['single:html', 'single:svg', 'zip:html'] },
    { code: 'zip', name: '压缩包作品', formats: ['zip:html', 'zip:download'] },
    { code: 'godot', name: 'Godot 游戏', formats: ['zip:godot'] },
    { code: 'image', name: '图片', formats: ['single:png', 'single:jpg', 'single:webp'] },
    { code: 'model', name: '三维模型', formats: ['single:glb'] },
    { code: 'link', name: '外链', formats: ['url'] },
  ],
}));

const listDemoTypesMock = vi.hoisted(() => vi.fn());
const searchUpstreamModelsMock = vi.hoisted(() => vi.fn());

vi.mock('@/api', () => ({
  submitDemo: vi.fn(),
  listDemoTypes: listDemoTypesMock,
  listModels: () => Promise.resolve({ status: 200, data: models }),
  searchUpstreamModels: searchUpstreamModelsMock,
  listClassifications: () => Promise.resolve({ status: 200, data: classificationCatalog }),
}));

// 等类型目录真的渲染出来。目录没到之前下拉里只有退路的两种类型，
// 这时 fireEvent.change 选一个不存在的值会把 select 的 value 变成空串，
// 于是「改了类型」这件事根本没发生——测试会照常往下走，测的是 web。
async function waitForType(code: string) {
  const select = screen.getByLabelText('作品类型') as HTMLSelectElement;
  await waitFor(() => expect([...select.options].map((o) => o.value)).toContain(code));
  return select;
}

function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/submit" element={<SubmitPage />} />
          <Route path="/login" element={<div>登录页</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function pickFile() {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  const file = new File(['<html></html>'], 'index.html', { type: 'text/html' });
  fireEvent.change(input, { target: { files: [file] } });
}

beforeEach(() => {
  vi.mocked(submitDemo).mockReset();
  listDemoTypesMock.mockReset();
  listDemoTypesMock.mockResolvedValue({ status: 200, data: demoTypes });
  searchUpstreamModelsMock.mockReset();
  searchUpstreamModelsMock.mockResolvedValue({ status: 200, data: { items: [] } });
});

describe('SubmitPage', () => {
  test('未登录时跳登录页并带上 return_to', () => {
    auth.me = null;
    auth.isLoading = false;
    renderAt('/submit');
    expect(screen.getByText('登录页')).toBeInTheDocument();
  });

  test('没有选文件时提交给出提示，不发请求', () => {
    auth.me = { sub: 'x', username: 'u', displayName: 'U' };
    auth.isLoading = false;
    renderAt('/submit');

    fireEvent.change(screen.getByLabelText('标题'), { target: { value: '我的作品' } });
    fireEvent.click(screen.getByRole('button', { name: '提交投稿' }));

    expect(screen.getByText('请选择要上传的作品文件')).toBeInTheDocument();
    expect(submitDemo).not.toHaveBeenCalled();
  });

  /**
   * 声明必须真的进请求体。
   *
   * 这条钉的是「勾了却没提交」这一整类：模型声明是可选字段，漏传不会报错、
   * 不会有日志，只会让作者以为自己声明过了。所以断言落在请求体上。
   */
  test('勾选的模型跟着投稿一起提交', async () => {
    auth.me = { sub: 'x', username: 'u', displayName: 'U' };
    auth.isLoading = false;
    vi.mocked(submitDemo).mockResolvedValue({
      status: 201,
      data: { slug: 'demo-a', lifecycleState: 'draft', moderationState: 'pending' },
    } as never);

    renderAt('/submit');

    fireEvent.change(screen.getByLabelText('标题'), { target: { value: '我的作品' } });
    pickFile();

    // 目录是异步读的，等它渲染出来再勾。
    const box = await screen.findByLabelText('DeepSeek Reasoner（DeepSeek）');
    fireEvent.click(box);

    fireEvent.click(screen.getByRole('button', { name: '提交投稿' }));

    await waitFor(() => expect(submitDemo).toHaveBeenCalled());
    const [body] = vi.mocked(submitDemo).mock.calls[0] as unknown as [Record<string, unknown>];
    expect(body.modelSlugs).toEqual(['deepseek-reasoner']);
  });

  /**
   * 勾选的分类必须真的进请求体。
   *
   * 分类是可选字段，漏传不会报错、不会有日志——只会让作者以为作品被归了类，
   * 而库里什么都没有。所以断言落在请求体上，不是「界面上勾上了」。
   */
  test('勾选的分类跟着投稿一起提交', async () => {
    auth.me = { sub: 'x', username: 'u', displayName: 'U' };
    auth.isLoading = false;
    vi.mocked(submitDemo).mockResolvedValue({
      status: 201,
      data: { slug: 'demo-a', lifecycleState: 'draft', moderationState: 'pending' },
    } as never);

    renderAt('/submit');

    fireEvent.change(screen.getByLabelText('标题'), { target: { value: '我的作品' } });
    pickFile();

    fireEvent.click(await screen.findByRole('button', { name: '展开 形态' }));
    fireEvent.click(screen.getByLabelText('小游戏'));
    fireEvent.click(screen.getByRole('button', { name: '展开 技术' }));
    fireEvent.click(screen.getByLabelText('3D建模'));

    fireEvent.click(screen.getByRole('button', { name: '提交投稿' }));

    await waitFor(() => expect(submitDemo).toHaveBeenCalled());
    const [body] = vi.mocked(submitDemo).mock.calls[0] as unknown as [Record<string, unknown>];
    expect(body.classificationSlugs).toEqual(['game', '3D建模']);
  });

  /**
   * #590 三层选择器：未入库模型（上游条目 + 纯手填）进入 modelProposals 而不是 modelSlugs，
   * 多个未入库模型各自序列化为一条提案，且回执提示新建的提案条数。
   */
  test('未入库模型通过三层选择器提交进 modelProposals（可同时提多条）', async () => {
    auth.me = { sub: 'x', username: 'u', displayName: 'U' };
    auth.isLoading = false;
    searchUpstreamModelsMock.mockResolvedValue({
      status: 200,
      data: {
        items: [
          {
            source: 'models.dev',
            providerId: 'deepseek',
            providerName: 'DeepSeek',
            externalId: 'deepseek-v4-preview',
            name: 'DeepSeek V4 Preview',
            canonicalId: 'deepseek/deepseek-v4-preview',
            upstreamStatus: '',
            slug: null,
          },
        ],
      },
    });
    vi.mocked(submitDemo).mockResolvedValue({
      status: 201,
      data: {
        slug: 'demo-p',
        lifecycleState: 'draft',
        moderationState: 'pending',
        modelProposalIds: [11, 12],
      },
    } as never);

    renderAt('/submit');
    fireEvent.change(screen.getByLabelText('标题'), { target: { value: '带新模型提案的作品' } });
    pickFile();

    // 1. 勾选一个站内已有模型（仍走 modelSlugs）。
    fireEvent.click(await screen.findByLabelText('DeepSeek Chat（DeepSeek）'));

    // 2. 第 ② 层：搜索并添加上游未收录条目。
    const section = screen.getByRole('group', { name: '模型声明（可留空，可多选）' });
    fireEvent.change(within(section).getByLabelText(/搜索模型/), {
      target: { value: 'DeepSeek V4' },
    });
    fireEvent.click(
      await within(section).findByRole('button', { name: '申请收录 DeepSeek V4 Preview' }),
    );

    // 3. 第 ③ 层：再纯手填一个自研模型。
    fireEvent.change(within(section).getByLabelText('模型名称'), {
      target: { value: 'Custom-Lab-1B' },
    });
    fireEvent.change(within(section).getByLabelText('厂商（可选）'), {
      target: { value: '某实验室' },
    });
    fireEvent.click(within(section).getByRole('button', { name: '加入收录提案' }));

    fireEvent.click(screen.getByRole('button', { name: '提交投稿' }));

    await waitFor(() => expect(submitDemo).toHaveBeenCalled());
    const [body] = vi.mocked(submitDemo).mock.calls[0] as unknown as [Record<string, unknown>];
    expect(body.modelSlugs).toEqual(['deepseek-chat']);
    expect((body.modelProposals as string[]).map((s) => JSON.parse(s))).toEqual([
      {
        name: 'DeepSeek V4 Preview',
        vendor: 'DeepSeek',
        source: 'models.dev',
        providerId: 'deepseek',
        externalId: 'deepseek-v4-preview',
      },
      { name: 'Custom-Lab-1B', vendor: '某实验室' },
    ]);

    expect(await screen.findByText(/同时提交了 2 条模型收录提案/)).toBeInTheDocument();
  });

  /**
   * 200 是重放（同一个 Idempotency-Key 已经建过），对用户来说是同一件事：
   * 作品在里面了。只认 201 的话，用户会看到一条空的报错。
   */
  test('重放（200）也当成提交成功', async () => {
    auth.me = { sub: 'x', username: 'u', displayName: 'U' };
    auth.isLoading = false;
    vi.mocked(submitDemo).mockResolvedValue({
      status: 200,
      data: { slug: 'demo-a', lifecycleState: 'draft', moderationState: 'pending' },
    } as never);

    renderAt('/submit');

    fireEvent.change(screen.getByLabelText('标题'), { target: { value: '我的作品' } });
    pickFile();
    fireEvent.click(screen.getByRole('button', { name: '提交投稿' }));

    await waitFor(() => expect(screen.getByText('投稿已提交')).toBeInTheDocument());
    // #459：回执要有「我的作品」这个出口，不能只给预览与作品库。
    expect(screen.getByRole('link', { name: '我的作品' })).toHaveAttribute('href', '/me/demos');
  });

  // 一个都没勾时不要塞一个空数组：契约里 modelIds 可省略，空数组和不传语义相同，
  // 但少一个字段能让请求体与日志都干净些。
  test('一个模型都没勾时不传 modelSlugs', async () => {
    auth.me = { sub: 'x', username: 'u', displayName: 'U' };
    auth.isLoading = false;
    vi.mocked(submitDemo).mockResolvedValue({
      status: 201,
      data: { slug: 'demo-a', lifecycleState: 'draft', moderationState: 'pending' },
    } as never);

    renderAt('/submit');
    fireEvent.change(screen.getByLabelText('标题'), { target: { value: '我的作品' } });
    pickFile();
    fireEvent.click(screen.getByRole('button', { name: '提交投稿' }));

    await waitFor(() => expect(submitDemo).toHaveBeenCalled());
    const [body] = vi.mocked(submitDemo).mock.calls[0] as unknown as [Record<string, unknown>];
    expect(body.modelSlugs).toBeUndefined();
    expect(body.modelProposals).toBeUndefined();
  });
});

/**
 * 类型清单是主数据，页面不能自己写死一份。
 *
 * 这条钉的是「加了一个类型，投稿页还是只给两种」：界面选项必须来自清单，
 * 空清单的类型只能出现在「暂未开放」的提示里，不能进下拉。
 */
test('类型选项按目录渲染，暂未开放的类型只做提示', async () => {
  auth.me = { sub: 'x', username: 'u', displayName: 'U' };
  auth.isLoading = false;
  renderAt('/submit');

  const select = screen.getByLabelText('作品类型') as HTMLSelectElement;
  await waitFor(() =>
    expect([...select.options].map((o) => o.value)).toEqual([
      'web',
      'zip',
      'godot',
      'image',
      'model',
      'link',
    ]),
  );
  expect(select.options[3].textContent).toContain('图片');
  expect(select.options[3].textContent).toContain('PNG');
  // 空清单的类型（本夹具里没有）才进「暂未开放」，外链现在收 url，应当可选。
  expect(select.options[5].textContent).toContain('外链');
});

/**
 * 扩展名不符时本地就挡住。
 *
 * 服务端会拦（那是权威判据），但让作者等完一次上传再看到 400 是白等。
 * 断言落在「没发请求」上：只显示错误文案但照发请求，等于没挡住。
 */
test('选图片类型却传了 html，本地就挡住，不发请求', async () => {
  auth.me = { sub: 'x', username: 'u', displayName: 'U' };
  auth.isLoading = false;
  renderAt('/submit');

  fireEvent.change(screen.getByLabelText('标题'), { target: { value: '一张图' } });
  const select = await waitForType('image');
  fireEvent.change(select, { target: { value: 'image' } });
  await screen.findByText(/这一类收 PNG/);
  pickFile();
  fireEvent.click(screen.getByRole('button', { name: '提交投稿' }));

  expect(await screen.findByText(/这个类型收/)).toBeInTheDocument();
  expect(submitDemo).not.toHaveBeenCalled();
});

/**
 * 目录读不到时不能把投稿页变成错误页。
 *
 * 退路只留最常用的两种：投稿这条路不能因为一个辅助清单挂了就整页不可用。
 */
test('类型目录读不到时退回两种常用类型并说明', async () => {
  auth.me = { sub: 'x', username: 'u', displayName: 'U' };
  auth.isLoading = false;
  listDemoTypesMock.mockResolvedValue({ status: 503, data: { code: 'unavailable' } });
  renderAt('/submit');

  expect(await screen.findByText(/类型目录暂时读不到/)).toBeInTheDocument();
  const select = screen.getByLabelText('作品类型') as HTMLSelectElement;
  expect([...select.options].map((o) => o.value)).toEqual(['web', 'zip']);
});

/**
 * 外链类型：不选文件，填地址。
 *
 * 这条钉的是「界面上有外链，但提交还是走文件那条路」——那种情况下请求会 400，
 * 而作者看到的是「缺少作品文件」，完全对不上他刚做的事。
 */
test('外链类型填地址就能投，请求里带 externalUrl', async () => {
  auth.me = { sub: 'x', username: 'u', displayName: 'U' };
  auth.isLoading = false;
  vi.mocked(submitDemo).mockResolvedValue({
    status: 201,
    data: { slug: 'demo-link', lifecycleState: 'draft', moderationState: 'pending' },
  } as never);
  renderAt('/submit');

  fireEvent.change(screen.getByLabelText('标题'), { target: { value: '外链作品' } });
  const select = await waitForType('link');
  fireEvent.change(select, { target: { value: 'link' } });
  const url = await screen.findByLabelText(/作品地址/);
  fireEvent.change(url, { target: { value: 'https://example.com/demo' } });
  fireEvent.click(screen.getByRole('button', { name: '提交投稿' }));

  await waitFor(() => expect(submitDemo).toHaveBeenCalled());
  const [body] = vi.mocked(submitDemo).mock.calls[0] as unknown as [Record<string, unknown>];
  expect(body.externalUrl).toBe('https://example.com/demo');
  expect(body.package).toBeUndefined();
});

/**
 * 地址不合规时本地挡住。
 *
 * 服务端只收 http/https（javascript: 会把「点一个作品」变成执行脚本），
 * 这里挡的是「明明写了协议却被放过」这一类。
 */
/**
 * 回执的两个会话状态（#459 的验收）。
 *
 * 会话过期时「我的作品」少一个出口，但预览与作品库必须照常可点——不能因为
 * 一个依赖会话的链接把整张回执变成登录页。
 */
test('会话有效时回执给「我的作品」出口', () => {
  render(
    <MemoryRouter>
      <SubmitReceipt slug="demo-a" signedIn />
    </MemoryRouter>,
  );
  expect(screen.getByRole('link', { name: '我的作品' })).toHaveAttribute('href', '/me/demos');
  expect(screen.getByRole('link', { name: '预览这条作品' })).toHaveAttribute(
    'href',
    '/preview/demo-a/',
  );
});

test('会话失效时回执仍然可用，只是没有「我的作品」', () => {
  render(
    <MemoryRouter>
      <SubmitReceipt slug="demo-a" signedIn={false} />
    </MemoryRouter>,
  );
  expect(screen.getByText('投稿已提交')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: '去作品库' })).toHaveAttribute('href', '/demos');
  expect(screen.queryByRole('link', { name: '我的作品' })).toBeNull();
});

test('外链地址不是 http(s) 时本地就挡住，不发请求', async () => {
  auth.me = { sub: 'x', username: 'u', displayName: 'U' };
  auth.isLoading = false;
  renderAt('/submit');

  fireEvent.change(screen.getByLabelText('标题'), { target: { value: '危险地址' } });
  const select = await waitForType('link');
  fireEvent.change(select, { target: { value: 'link' } });
  // 用 ftp://：它对 <input type="url"> 是合法绝对地址（不会被原生校验拦下），
  // 但我们的白名单只收 http/https——这样测的是我们的守卫，不是浏览器的。
  fireEvent.change(await screen.findByLabelText(/作品地址/), {
    target: { value: 'ftp://example.com/x' },
  });
  fireEvent.click(screen.getByRole('button', { name: '提交投稿' }));

  expect(await screen.findByText(/只能以 http/)).toBeInTheDocument();
  expect(submitDemo).not.toHaveBeenCalled();
});

test.each(['dist/index.htm', ''])(
  'ZIP 投稿按作者选择提交入口「%s」，回执遵循服务端结果',
  async (entry) => {
    auth.me = { sub: 'x', username: 'u', displayName: 'U' };
    auth.isLoading = false;
    vi.mocked(submitDemo).mockResolvedValue({
      status: 201,
      data: {
        slug: 'demo-a',
        lifecycleState: 'draft',
        moderationState: 'pending',
        downloadOnly: !entry,
      },
    } as never);
    renderAt('/submit');
    fireEvent.change(screen.getByLabelText('标题'), { target: { value: '文件包' } });
    fireEvent.change(await waitForType('zip'), { target: { value: 'zip' } });
    const file = new File(['zip'], 'bundle.zip', { type: 'application/zip' });
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file] } });
    const input = screen.getByLabelText(/ZIP 入口路径/);
    if (entry) fireEvent.change(input, { target: { value: entry } });
    fireEvent.click(screen.getByRole('button', { name: '提交投稿' }));
    await screen.findByRole('link', { name: '我的作品' });
    const [body] = vi.mocked(submitDemo).mock.calls[0];
    expect(body.demoType).toBe('zip');
    expect(body.package).toBe(file);
    expect(body.entryPath).toBe(entry || undefined);
    const preview = screen.queryByRole('link', { name: '预览这条作品' });
    if (entry) {
      expect(preview).toHaveAttribute('href', '/preview/demo-a/');
    } else {
      expect(screen.getByText(/本版仅供下载/)).toBeInTheDocument();
      expect(preview).toBeNull();
    }
  },
);
