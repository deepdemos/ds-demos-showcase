import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const api = vi.hoisted(() => ({
  getDemo: vi.fn(),
  listDemos: vi.fn(),
}));

const archive = vi.hoisted(() => ({
  preload: vi.fn(),
  guarded: false,
  mountCount: 0,
  lastProps: null as null | {
    records: Array<{
      id: string;
      en: string;
      lead: string;
      abstract: string;
      source: string;
      stats?: {
        sample?: string;
        downloads?: number;
        comments?: number;
      };
    }>;
    loading?: boolean;
    selectedId?: string;
    onSelectRecord: (record: { id: string; title: string }, index: number) => void;
  },
}));

vi.mock('@/api', () => ({
  getDemo: api.getDemo,
  listDemos: api.listDemos,
}));

vi.mock('@/components/ui/archive-showcase', async () => {
  const React = await import('react');
  return {
    abortSpeculativeCassette: vi.fn(),
    canAutoLoadExploreMedia: () => !archive.guarded,
    preloadArchiveShowcase: archive.preload,
    ArchiveShowcase: (props: NonNullable<typeof archive.lastProps>) => {
      React.useEffect(() => {
        archive.mountCount += 1;
      }, []);
      archive.lastProps = props;
      if (props.loading) {
        return React.createElement(
          'div',
          { role: 'status', 'aria-label': '正在加载档案场景' },
          'CONNECTING TO DEEPDEMOS',
        );
      }
      return React.createElement(
        'div',
        { 'data-testid': 'archive-showcase' },
        React.createElement('span', null, `当前 ${props.selectedId}`),
        ...props.records.map((record, index) =>
          React.createElement(
            'button',
            {
              key: record.id,
              type: 'button',
              onClick: () => props.onSelectRecord({ id: record.id, title: record.id }, index),
            },
            `选择 ${record.id}`,
          ),
        ),
      );
    },
  };
});

import { ExplorePage } from './ExplorePage';
import { explorePublicDetailQueryKey } from '@/features/explore/use-explore-data';

function summary(slug: string, title: string | null = `作品 ${slug}`) {
  return {
    slug,
    title,
    coverUrl: null,
    createdAt: '2026-12-02T00:00:00Z',
    classifications: [{ dimension: 'genre', slug: 'demo', label: '演示' }],
    lifecycleState: 'published',
    matchedIn: 'title',
  };
}

function detail(slug: string) {
  return {
    ...summary(slug),
    description: `简介 ${slug}`,
    updatedAt: '2026-12-02T01:00:00Z',
    demoType: 'web',
    canEdit: false,
    downloadable: true,
    lifecycleActions: {},
    viewCount: 12,
    downloadCount: 3,
    rating: { average: 4.5, count: 2 },
    author: { username: slug, displayName: `作者 ${slug}` },
    publishedAt: '2026-12-02T00:00:00Z',
    models: [],
    moderationState: 'approved',
  };
}

function pageResult(page: number, count = 2, total = 75) {
  return {
    status: 200 as const,
    data: {
      items: Array.from({ length: count }, (_, index) =>
        summary(page === 1 ? `alpha-${index}` : `beta-${index}`),
      ),
      page,
      pageSize: 50,
      total,
    },
  };
}

function renderPage(initialEntry = '/explore') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <ExplorePage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, client };
}

describe('ExplorePage', () => {
  beforeEach(() => {
    api.listDemos.mockReset();
    api.getDemo.mockReset();
    archive.preload.mockReset();
    archive.preload.mockResolvedValue({ moduleLoaded: true, cassetteLoaded: true });
    archive.guarded = false;
    archive.mountCount = 0;
    archive.lastProps = null;
  });

  test('使用匿名公开请求，缓存详情供切换且不逐条预拉', async () => {
    api.listDemos.mockResolvedValue(pageResult(1));
    api.getDemo.mockImplementation(async (slug: string) => ({
      status: 200,
      data: detail(slug),
    }));

    const { client } = renderPage();

    expect(await screen.findByTestId('archive-showcase')).toBeInTheDocument();
    expect(screen.queryByTestId('page')).not.toBeInTheDocument();
    await waitFor(() => expect(api.getDemo).toHaveBeenCalledTimes(1));
    expect(api.listDemos).toHaveBeenCalledWith(
      { page: 1, pageSize: 50, sort: 'latest' },
      { credentials: 'omit' },
    );
    expect(api.getDemo).toHaveBeenCalledWith('alpha-0', { credentials: 'omit' });
    expect(client.getQueryData(explorePublicDetailQueryKey('alpha-0'))).toMatchObject({
      slug: 'alpha-0',
    });
    expect(archive.lastProps?.records[0]).toMatchObject({
      id: 'alpha-0',
      en: '未声明模型',
      lead: '作者 alpha-0',
      abstract: '简介 alpha-0',
      source: `${window.location.origin}/demos/alpha-0`,
      stats: {
        sample: '4.5/5 · n=2',
        downloads: 3,
      },
    });
    expect(archive.lastProps?.records[0].stats?.comments).toBeUndefined();

    const recordsBeforeSwitchToPending = archive.lastProps?.records;
    fireEvent.click(screen.getByRole('button', { name: '选择 alpha-1' }));
    await waitFor(() => expect(archive.lastProps?.selectedId).toBe('alpha-1'));
    // alpha-1 尚未返回时，records 引用保持稳定，不会触发多余重算。
    expect(archive.lastProps?.records).toBe(recordsBeforeSwitchToPending);

    await waitFor(() => expect(api.getDemo).toHaveBeenCalledTimes(2));
    expect(api.getDemo).toHaveBeenLastCalledWith('alpha-1', {
      credentials: 'omit',
    });
    await waitFor(() => expect(archive.lastProps?.records[1].abstract).toBe('简介 alpha-1'));

    const recordsBeforeCachedSwitch = archive.lastProps?.records;
    fireEvent.click(screen.getByRole('button', { name: '选择 alpha-0' }));
    await waitFor(() => expect(archive.lastProps?.selectedId).toBe('alpha-0'));
    expect(api.getDemo).toHaveBeenCalledTimes(2);
    // 切回已缓存作品时，details 与 records 引用均严格保持不变。
    expect(archive.lastProps?.records).toBe(recordsBeforeCachedSwitch);
    expect(archive.lastProps?.records[0].abstract).toBe('简介 alpha-0');
    expect(archive.lastProps?.records[1].abstract).toBe('简介 alpha-1');
  });

  test('空列表显示空态并保留作品库入口', async () => {
    api.listDemos.mockResolvedValue(pageResult(1, 0, 0));

    renderPage();

    expect(await screen.findByText('还没有公开作品')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '返回作品库' })).toHaveAttribute('href', '/demos');
    expect(screen.queryByTestId('archive-showcase')).not.toBeInTheDocument();
    expect(api.getDemo).not.toHaveBeenCalled();
  });

  test('列表失败显示固定中文提示，重试走真实 handler', async () => {
    api.listDemos
      .mockRejectedValueOnce(new Error('raw internal message'))
      .mockResolvedValueOnce(pageResult(1));
    api.getDemo.mockResolvedValue({
      status: 200,
      data: detail('alpha-0'),
    });

    renderPage();

    expect(await screen.findByText('探索作品加载失败')).toBeInTheDocument();
    expect(screen.queryByText(/raw internal message/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));

    expect(await screen.findByTestId('archive-showcase')).toBeInTheDocument();
    expect(api.listDemos).toHaveBeenCalledTimes(2);
  });

  test('列表请求进行中时透传 loading={true} 到档案加载屏，不使用骨架屏且不预拉详情', () => {
    api.listDemos.mockImplementation(() => new Promise(() => {}));

    renderPage();

    expect(screen.getByRole('status', { name: '正在加载档案场景' })).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: '正在加载探索作品' })).not.toBeInTheDocument();
    expect(archive.lastProps?.loading).toBe(true);
    expect(api.getDemo).not.toHaveBeenCalled();
    expect(archive.preload).toHaveBeenCalledExactlyOnceWith('high', { speculative: false });
  });

  test('直达探索页立即与列表并行调度高优先级预加载，翻页不重复调度', async () => {
    let releaseList!: (value: ReturnType<typeof pageResult>) => void;
    const callOrder: string[] = [];
    api.listDemos.mockImplementation(() => {
      callOrder.push('listDemos');
      return new Promise((resolve) => {
        releaseList = resolve;
      });
    });
    api.getDemo.mockImplementation(async (slug: string) => ({
      status: 200,
      data: detail(slug),
    }));
    archive.preload.mockImplementation((priority: string) => {
      callOrder.push(`preload:${priority}`);
      return Promise.resolve({ moduleLoaded: true, cassetteLoaded: true });
    });

    renderPage();

    expect(api.listDemos).toHaveBeenCalledOnce();
    expect(archive.preload).toHaveBeenCalledExactlyOnceWith('high', { speculative: false });
    expect(callOrder).toEqual(['listDemos', 'preload:high']);
    expect(screen.getByRole('status', { name: '正在加载档案场景' })).toBeInTheDocument();

    releaseList(pageResult(1));
    expect(await screen.findByTestId('archive-showcase')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: '下一页' }));
    await waitFor(() => expect(api.listDemos).toHaveBeenCalledTimes(2));
    expect(archive.preload).toHaveBeenCalledOnce();
  });

  test('守卫受限时直达探索页不发起并行预加载，但列表/详情请求与组件挂载正常（真实场景由守卫 fallback 承接）', async () => {
    archive.guarded = true;
    api.listDemos.mockResolvedValue(pageResult(1, 1, 1));
    api.getDemo.mockResolvedValue({ status: 200, data: detail('alpha-0') });

    renderPage();

    expect(api.listDemos).toHaveBeenCalledOnce();
    expect(archive.preload).not.toHaveBeenCalled();
    expect(await screen.findByTestId('archive-showcase')).toBeInTheDocument();
    await waitFor(() => expect(archive.lastProps?.records[0].abstract).toBe('简介 alpha-0'));
  });

  test('详情是墓碑或空内容时不 hydrate，内嵌错误提示可重试', async () => {
    api.listDemos.mockResolvedValue(pageResult(1, 1, 1));
    api.getDemo
      .mockResolvedValueOnce({
        status: 200,
        data: {
          ...detail('alpha-0'),
          lifecycleState: 'removed',
          demoType: '',
          title: null,
        },
      })
      .mockResolvedValueOnce({
        status: 200,
        data: detail('alpha-0'),
      });

    renderPage();

    expect(await screen.findByText(/作品详情加载失败/)).toBeInTheDocument();
    expect(archive.lastProps?.records[0]).toMatchObject({
      id: 'alpha-0',
      en: '模型信息未加载',
      lead: '作者信息未加载',
    });

    fireEvent.click(screen.getByRole('button', { name: '重试' }));

    await waitFor(() => expect(api.getDemo).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(archive.lastProps?.records[0].en).toBe('未声明模型'));
  });

  test('publishedAt 为空的公开种子详情正常 hydrate；archived 或 demoType 为空时不 hydrate', async () => {
    api.listDemos.mockResolvedValue(pageResult(1, 3, 3));
    api.getDemo.mockImplementation(async (slug: string) => {
      if (slug === 'alpha-0') {
        return { status: 200, data: { ...detail(slug), publishedAt: null } };
      }
      if (slug === 'alpha-1') {
        return { status: 200, data: { ...detail(slug), lifecycleState: 'archived' } };
      }
      return { status: 200, data: { ...detail(slug), demoType: '' } };
    });

    renderPage();

    await waitFor(() => expect(archive.lastProps?.records[0].abstract).toBe('简介 alpha-0'));
    expect(screen.queryByText(/作品详情加载失败/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '选择 alpha-1' }));
    await waitFor(() => expect(archive.lastProps?.selectedId).toBe('alpha-1'));
    expect(await screen.findByText(/作品详情加载失败/)).toBeInTheDocument();
    expect(archive.lastProps?.records[1]).toMatchObject({
      id: 'alpha-1',
      en: '模型信息未加载',
      lead: '作者信息未加载',
    });

    fireEvent.click(screen.getByRole('button', { name: '选择 alpha-2' }));
    await waitFor(() => expect(archive.lastProps?.selectedId).toBe('alpha-2'));
    expect(await screen.findByText(/作品详情加载失败/)).toBeInTheDocument();
    expect(archive.lastProps?.records[2]).toMatchObject({
      id: 'alpha-2',
      en: '模型信息未加载',
      lead: '作者信息未加载',
    });
  });

  test('公开详情 refetch 失败后剔除旧详情，不只显示错误横幅', async () => {
    api.listDemos.mockResolvedValue(pageResult(1, 1, 1));
    api.getDemo
      .mockResolvedValueOnce({
        status: 200,
        data: detail('alpha-0'),
      })
      .mockRejectedValueOnce(new Error('permission changed'));

    const { client } = renderPage();

    await waitFor(() => expect(archive.lastProps?.records[0].abstract).toBe('简介 alpha-0'));
    await client.refetchQueries({
      queryKey: explorePublicDetailQueryKey('alpha-0'),
    });

    expect(await screen.findByText(/作品详情加载失败/)).toBeInTheDocument();
    expect(archive.lastProps?.records[0]).toMatchObject({
      en: '模型信息未加载',
      lead: '作者信息未加载',
      abstract: '作品简介未加载',
      stats: undefined,
    });
  });

  test('A 详情失败后切到 B，再切回 A 也不会从旧缓存重现', async () => {
    api.listDemos.mockResolvedValue(pageResult(1));
    api.getDemo.mockImplementation(async (slug: string) => {
      if (slug === 'alpha-0') {
        const calls = api.getDemo.mock.calls.filter(([value]) => value === slug).length;
        if (calls === 1) {
          return { status: 200, data: detail('alpha-0') };
        }
        throw new Error('non-public after refetch');
      }
      return { status: 200, data: detail(slug) };
    });

    const { client } = renderPage();

    await waitFor(() => expect(archive.lastProps?.records[0].abstract).toBe('简介 alpha-0'));
    await client.refetchQueries({
      queryKey: explorePublicDetailQueryKey('alpha-0'),
    });
    expect(await screen.findByText(/作品详情加载失败/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '选择 alpha-1' }));
    await waitFor(() => expect(archive.lastProps?.records[1].abstract).toBe('简介 alpha-1'));
    expect(archive.lastProps?.records[0]).toMatchObject({
      en: '模型信息未加载',
      lead: '作者信息未加载',
      abstract: '作品简介未加载',
      stats: undefined,
    });

    fireEvent.click(screen.getByRole('button', { name: '选择 alpha-0' }));
    await waitFor(() => expect(archive.lastProps?.selectedId).toBe('alpha-0'));
    expect(archive.lastProps?.records[0]).toMatchObject({
      en: '模型信息未加载',
      lead: '作者信息未加载',
      abstract: '作品简介未加载',
      stats: undefined,
    });
  });

  test('分页把页码写入 URL 并只读取下一页', async () => {
    api.listDemos.mockImplementation(async (params: { page: number }) => pageResult(params.page));
    api.getDemo.mockImplementation(async (slug: string) => ({
      status: 200,
      data: detail(slug),
    }));

    renderPage();

    expect(await screen.findByRole('button', { name: '下一页' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));

    await waitFor(() =>
      expect(api.listDemos).toHaveBeenLastCalledWith(
        { page: 2, pageSize: 50, sort: 'latest' },
        { credentials: 'omit' },
      ),
    );
    await waitFor(() => expect(archive.lastProps?.records[0].id).toBe('beta-0'));
    // 翻页就地替换数据集，不卸载重建 ArchiveShowcase / WebGL 上下文。
    expect(archive.mountCount).toBe(1);
  });

  test('画布按父容器 h-full 填满，详情错误条与分页共用左下纵向栈不重叠', async () => {
    api.listDemos.mockResolvedValue(pageResult(1, 2, 75));
    api.getDemo.mockRejectedValue(new Error('detail failed'));

    renderPage();

    const shell = await screen.findByTestId('explore-canvas-shell');
    expect(shell.className).toContain('h-full');
    expect(shell.className).not.toContain('h-dvh');

    const stack = await screen.findByTestId('explore-bottom-left-stack');
    expect(stack).toContainElement(await screen.findByRole('alert'));
    expect(stack).toContainElement(screen.getByRole('button', { name: '下一页' }));
    expect(screen.getByRole('navigation', { name: '次级入口' })).toBeInTheDocument();
  });
});
