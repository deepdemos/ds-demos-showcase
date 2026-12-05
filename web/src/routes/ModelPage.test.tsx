import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ModelPage } from './ModelPage';

const getModel = vi.hoisted(() => vi.fn());

const auth = vi.hoisted(() => ({
  me: null as { role: string; permissions: string[] } | null,
}));

vi.mock('@/features/auth/AuthContext', () => ({
  useAuth: () => ({ me: auth.me, isLoading: false }),
}));

vi.mock('@/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api')>();
  return { ...actual, getModel };
});

/** 一个「有档案、有票、有基准」的完整模型页。 */
function profile(overrides: Record<string, unknown> = {}) {
  return {
    model: {
      slug: 'deepseek-chat',
      name: 'DeepSeek Chat',
      vendor: 'DeepSeek',
      status: 'active',
      resolution: 'exact',
      mergedIntoSlug: '',
      source: 'manual',
      aliases: [],
      // 目录里的模型永远没有版本：checkpoint 是「某个作品声明用的是哪一版」，
      // 不是模型本身的属性。
      checkpoint: null,
      description: '对话模型',
    },
    specs: {
      contextWindow: 131072,
      maxOutput: 8192,
      paramTotalB: null,
      paramActiveB: null,
      paramKind: null,
      releaseDate: '2026-01-15',
      knowledgeCutoff: null,
      openWeights: 0,
      costIn: null,
      costOut: null,
      license: null,
      modalitiesIn: 'text',
      modalitiesOut: 'text',
      source: 'manual',
      note: null,
    },
    site: { demoCount: 2, votes: 3, scored: true, score: 4.25, priorWeight: 2 },
    demos: [
      {
        slug: 'demo-a',
        title: '钢琴卷帘',
        createdAt: '2026-02-01T00:00:00+08:00',
        ratingAverage: 4.5,
        ratingCount: 2,
      },
    ],
    providers: [
      {
        providerId: null,
        providerSlug: '',
        providerName: '',
        demoCount: 2,
        votes: 3,
        avgRating: 4.25,
      },
    ],
    benchmarks: [],
    ...overrides,
  };
}

function renderPage(slug = 'deepseek-chat') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/models/${slug}`]}>
        <Routes>
          <Route path="/models/:slug" element={<ModelPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('模型页', () => {
  beforeEach(() => {
    getModel.mockReset();
    auth.me = null;
  });

  it('显示档案、站内表现与作品链接', async () => {
    getModel.mockResolvedValue({ status: 200, data: profile() });
    renderPage();

    await waitFor(() => expect(screen.getByText('DeepSeek Chat')).toBeInTheDocument());
    expect(screen.getByText('131,072 tokens')).toBeInTheDocument();
    expect(screen.getByText('2 件')).toBeInTheDocument();
    expect(screen.getByText('4.25')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '钢琴卷帘' })).toHaveAttribute('href', '/demos/demo-a');
  });

  it('厂商为空时抬头写「厂商未标注」，不是「厂商未知」', async () => {
    getModel.mockResolvedValue({
      status: 200,
      data: profile({ model: { ...profile().model, vendor: '' } }),
    });
    renderPage();

    // 空厂商是「没人标注」，不是「不知道是哪家」——两者对读者是两件事。
    await waitFor(() => expect(screen.getByText(/厂商未标注/)).toBeInTheDocument());
    expect(screen.queryByText(/厂商未知/)).toBeNull();
  });

  it('页面顶部给出回作品库的出口', async () => {
    getModel.mockResolvedValue({ status: 200, data: profile() });
    renderPage();

    await waitFor(() => expect(screen.getByText('DeepSeek Chat')).toBeInTheDocument());
    expect(screen.getByRole('link', { name: '← 返回模型目录' })).toHaveAttribute('href', '/models');
  });

  it('作品数链到作品库的模型筛选，而不是一个死数字', async () => {
    getModel.mockResolvedValue({ status: 200, data: profile() });
    renderPage();

    await waitFor(() => expect(screen.getByText('DeepSeek Chat')).toBeInTheDocument());
    expect(screen.getByRole('link', { name: '2 件' })).toHaveAttribute(
      'href',
      '/demos?model=deepseek-chat',
    );
  });

  it('没有公开作品时作品数保持纯文本，不给空列表入口', async () => {
    getModel.mockResolvedValue({
      status: 200,
      data: profile({ site: { demoCount: 0, votes: 0, scored: false, score: 0, priorWeight: 1 } }),
    });
    renderPage();

    await waitFor(() => expect(screen.getByText('0 件')).toBeInTheDocument());
    // 关键断言：0 件时不能变成链接——点进去只会看到「没有匹配的作品」。
    expect(screen.queryByRole('link', { name: '0 件' })).not.toBeInTheDocument();
  });

  it('没有票时说「还没有人评分」，不显示 0 分', async () => {
    getModel.mockResolvedValue({
      status: 200,
      data: profile({ site: { demoCount: 1, votes: 0, scored: false, score: 0, priorWeight: 1 } }),
    });
    renderPage();

    await waitFor(() => expect(screen.getByText('还没有人评分')).toBeInTheDocument());
    // 关键断言：不能出现一个看起来像真数据的 0.00。
    expect(screen.queryByText('0.00')).not.toBeInTheDocument();
  });

  it('没有档案时说「还没有档案」，而不是排一排 0', async () => {
    getModel.mockResolvedValue({ status: 200, data: profile({ specs: null }) });
    renderPage();

    await waitFor(() => expect(screen.getByText(/还没有这个模型的档案/)).toBeInTheDocument());
  });

  it('没有基准时说「还没有接入任何基准榜」', async () => {
    getModel.mockResolvedValue({ status: 200, data: profile() });
    renderPage();

    await waitFor(() => expect(screen.getByText(/还没有接入任何基准榜/)).toBeInTheDocument());
  });

  it('404 时显示「没有这个模型」并给出一条真能走的出口', async () => {
    getModel.mockResolvedValue({ status: 404, data: undefined });
    renderPage('nope');

    await waitFor(() => expect(screen.getByText('没有这个模型')).toBeInTheDocument());
    expect(screen.getByRole('link', { name: '去模型目录' })).toHaveAttribute('href', '/models');
  });

  it('接口失败时显示错误并允许重试', async () => {
    getModel.mockResolvedValue({ status: 503, data: undefined });
    renderPage();

    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
  });

  it('合并到别的模型时给出归宿链接', async () => {
    const merged = profile();
    merged.model.status = 'deprecated';
    merged.model.mergedIntoSlug = 'deepseek-chat-v2';
    getModel.mockResolvedValue({ status: 200, data: merged });
    renderPage();

    await waitFor(() =>
      expect(screen.getByRole('link', { name: 'deepseek-chat-v2' })).toHaveAttribute(
        'href',
        '/models/deepseek-chat-v2',
      ),
    );
    // 有归宿是「已合并」，不是「已下架」——同一个状态值的两种情形，提示不能互相串。
    expect(screen.queryByText(/已下架/)).toBeNull();
  });

  // 已下架（#599）= 已退役 **且** 没有归宿。旧链接仍能打开，但不能给出一个「看起来像正常模型」
  // 的页面：要说清它已经下架、也不再能被声明。
  it('已下架时明确告知，而不是一个像正常模型的页面', async () => {
    const gone = profile();
    gone.model.status = 'deprecated';
    gone.model.mergedIntoSlug = '';
    getModel.mockResolvedValue({ status: 200, data: gone });
    renderPage();

    await waitFor(() => expect(screen.getByText(/这个模型已下架/)).toBeInTheDocument());
    expect(screen.getByText(/不能再被声明/)).toBeInTheDocument();
    // 抬头状态徽章也换成「已下架」，别只说「已弃用」——后者读起来像「不推荐」而不是「下架」。
    expect(screen.getByText('已下架')).toBeInTheDocument();
    expect(screen.queryByText(/已合并到/)).toBeNull();
  });

  // 档案为空时原本文案是「管理员可以从导入页补录」：管理员读了还得手敲地址，
  // 普通用户读到的是一句他自己无从来执行的指示（issue #374）。
  it('档案为空时，管理员拿到带模型名的导入页链接', async () => {
    auth.me = { role: 'admin', permissions: ['model.import'] };
    getModel.mockResolvedValue({ status: 200, data: profile({ specs: null }) });
    renderPage();

    await waitFor(() => expect(screen.getByText('DeepSeek Chat')).toBeInTheDocument());
    expect(screen.getByRole('link', { name: '导入页' })).toHaveAttribute(
      'href',
      '/admin/models?q=deepseek-chat',
    );
    expect(screen.queryByText(/管理员可以从导入页补录/)).toBeNull();
  });

  it('档案为空时，普通访客不看到管理员才有的指示', async () => {
    getModel.mockResolvedValue({ status: 200, data: profile({ specs: null }) });
    renderPage();

    await waitFor(() => expect(screen.getByText(/等它被收录/)).toBeInTheDocument());
    expect(screen.queryByRole('link', { name: '导入页' })).toBeNull();
    expect(screen.queryByText(/管理员可以从导入页补录/)).toBeNull();
  });

  it('模型状态是徽章，文案与管理端列表出自同一张表', async () => {
    getModel.mockResolvedValue({
      status: 200,
      data: profile({
        model: { ...profile().model, status: 'deprecated', mergedIntoSlug: 'deepseek-chat-v2' },
      }),
    });
    renderPage();

    await waitFor(() => expect(screen.getByText('DeepSeek Chat')).toBeInTheDocument());
    const badge = screen.getByText('已退役');
    expect(badge.className).toMatch(/badge/);
    // 本地那份 statusLabel 已删：「已弃用」「未核验」这两种写法不再出现
    expect(screen.queryByText(/已弃用|未核验/)).toBeNull();
  });

  /** 一条第三方基准分数：让「第三方基准」那张表真的画出来。 */
  const HUMANEVAL_SCORE = {
    benchmarkSlug: 'humaneval',
    benchmarkName: 'HumanEval',
    version: 'v1',
    metricKey: 'pass@1',
    metricLabel: 'Pass@1',
    rawScore: 84.1,
    unit: '%',
    rank: 1,
    participantCount: 10,
  };

  it('档案、站内表现、第三方基准各是一张带耳签的附页', async () => {
    getModel.mockResolvedValue({
      status: 200,
      data: profile({ benchmarks: [HUMANEVAL_SCORE] }),
    });
    renderPage();

    await waitFor(() => expect(screen.getByText('DeepSeek Chat')).toBeInTheDocument());
    for (const ear of ['标本卡', '站内表现', '第三方基准']) {
      expect(screen.getByRole('region', { name: ear })).toBeInTheDocument();
    }
  });

  it('两张数据表都包在横向滚动容器里：窄屏不撑破纸页', async () => {
    getModel.mockResolvedValue({
      status: 200,
      data: profile({ benchmarks: [HUMANEVAL_SCORE] }),
    });
    renderPage();

    // 第一张是档案的属性表（两列，不需要滚）；后两张是来源分布与第三方基准
    await waitFor(() => expect(screen.getAllByRole('table')).toHaveLength(3));
    for (const table of screen.getAllByRole('table').slice(1)) {
      expect(table.parentElement?.className, table.className).toMatch(/overflow-x-auto/);
      expect(table.className).toMatch(/min-w-\[32rem\]/);
    }
  });
  // 前端只按权限键判，不按角色字符串猜（IA §7.2）：以后把 model.import 给别的角色，这里不用改。
  it('导入页链接跟着权限键走：角色是 admin 但没有权限键就看不到，反之看得到', async () => {
    auth.me = { role: 'admin', permissions: [] };
    getModel.mockResolvedValue({ status: 200, data: profile({ specs: null }) });
    const first = renderPage();
    await waitFor(() => expect(screen.getByText(/等它被收录/)).toBeInTheDocument());
    expect(screen.queryByRole('link', { name: '导入页' })).toBeNull();
    first.unmount();

    auth.me = { role: 'model-curator', permissions: ['model.import'] };
    renderPage();
    await waitFor(() => expect(screen.getByRole('link', { name: '导入页' })).toBeInTheDocument());
  });
});
