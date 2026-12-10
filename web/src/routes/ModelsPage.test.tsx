import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, expect, test, vi } from 'vitest';
import { listModels, type Model } from '@/api';
import { ModelsPage } from './ModelsPage';

vi.mock('@/api', () => ({ listModels: vi.fn() }));

function model(
  name: string,
  slug: string,
  vendor: string,
  extra: Partial<Pick<Model, 'status' | 'aliases' | 'mergedIntoSlug'>> = {},
): Model {
  return {
    name,
    slug,
    vendor,
    status: 'active',
    aliases: [],
    mergedIntoSlug: '',
    ...extra,
  } as Model;
}

function renderPage(initialEntry = '/models') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <ModelsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(listModels).mockReset();
});

test('默认请求全部状态，名称搜索仍可用', async () => {
  vi.mocked(listModels).mockResolvedValue({
    status: 200,
    data: {
      items: [
        model('DeepSeek Chat', 'deepseek-chat', 'DeepSeek'),
        model('Claude', 'claude', 'Anthropic'),
      ],
    },
  } as never);

  renderPage();
  expect(await screen.findByRole('link', { name: 'DeepSeek Chat' })).toHaveAttribute(
    'href',
    '/models/deepseek-chat',
  );
  expect(listModels).toHaveBeenCalledWith();

  fireEvent.change(screen.getByLabelText('搜索模型'), { target: { value: 'claude' } });
  fireEvent.click(screen.getByRole('button', { name: '搜索' }));
  expect(await screen.findByRole('link', { name: 'Claude' })).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'DeepSeek Chat' })).toBeNull();
});

test('别名参与关键词搜索，且大小写不敏感', async () => {
  vi.mocked(listModels).mockResolvedValue({
    status: 200,
    data: {
      items: [
        model('DeepSeek Chat', 'deepseek-chat', 'DeepSeek', { aliases: ['deepseek-v3'] }),
        model('Claude', 'claude', 'Anthropic'),
      ],
    },
  } as never);

  renderPage();
  await screen.findByRole('link', { name: 'DeepSeek Chat' });

  fireEvent.change(screen.getByLabelText('搜索模型'), { target: { value: 'V3' } });
  fireEvent.click(screen.getByRole('button', { name: '搜索' }));

  expect(await screen.findByRole('link', { name: 'DeepSeek Chat' })).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Claude' })).toBeNull();
});

test('非法 status 按全部处理', async () => {
  vi.mocked(listModels).mockResolvedValue({
    status: 200,
    data: { items: [model('DeepSeek Chat', 'deepseek-chat', 'DeepSeek')] },
  } as never);

  renderPage('/models?status=bogus');

  expect(await screen.findByRole('link', { name: 'DeepSeek Chat' })).toBeInTheDocument();
  expect(listModels).toHaveBeenCalledWith();
  expect(screen.getByLabelText('状态')).toHaveValue('all');
});

test('选择已退役后按 status 请求，并显示徽章与并入链接', async () => {
  const active = model('Current Chat', 'current-chat', 'Acme');
  const retired = model('Legacy Chat', 'legacy-chat', 'Acme', {
    status: 'deprecated',
    mergedIntoSlug: 'new-chat',
  });
  vi.mocked(listModels).mockImplementation((params) =>
    Promise.resolve({
      status: 200,
      data: { items: params?.status === 'deprecated' ? [retired] : [active] },
    } as never),
  );

  renderPage();
  await screen.findByRole('link', { name: 'Current Chat' });

  fireEvent.change(screen.getByLabelText('状态'), { target: { value: 'deprecated' } });

  await waitFor(() => expect(listModels).toHaveBeenCalledWith({ status: 'deprecated' }));
  const item = await screen.findByRole('listitem');
  expect(within(item).getByRole('link', { name: 'Legacy Chat' })).toBeInTheDocument();
  expect(within(item).getByText('已退役')).toBeInTheDocument();
  expect(within(item).queryByText('可用')).toBeNull();
  expect(within(item).getByRole('link', { name: '已并入 new-chat' })).toHaveAttribute(
    'href',
    '/models/new-chat',
  );
  expect(screen.queryByRole('link', { name: 'Current Chat' })).toBeNull();
});

test('空状态区分关键词无匹配与该状态为空', async () => {
  vi.mocked(listModels).mockImplementation((params) =>
    Promise.resolve({
      status: 200,
      data: {
        items:
          params?.status === 'candidate'
            ? []
            : [model('DeepSeek Chat', 'deepseek-chat', 'DeepSeek')],
      },
    } as never),
  );

  renderPage();
  await screen.findByRole('link', { name: 'DeepSeek Chat' });

  fireEvent.change(screen.getByLabelText('搜索模型'), { target: { value: 'zzz' } });
  fireEvent.click(screen.getByRole('button', { name: '搜索' }));
  expect(await screen.findByText('没有匹配的模型')).toBeInTheDocument();
  expect(screen.queryByText('这个状态下还没有模型')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: '清除' }));
  await screen.findByRole('link', { name: 'DeepSeek Chat' });
  fireEvent.change(screen.getByLabelText('状态'), { target: { value: 'candidate' } });

  expect(await screen.findByText('这个状态下还没有模型')).toBeInTheDocument();
  expect(screen.queryByText('模型目录还是空的')).toBeNull();
});

test('厂商为空时显示「厂商未标注」，不是「厂商未知」', async () => {
  vi.mocked(listModels).mockResolvedValue({
    status: 200,
    data: { items: [model('私有微调', 'private-finetune', '')] },
  } as never);

  renderPage();

  // 空厂商是**未标注**（没人填），不是**未知**（不知道用了什么）——两种话在界面上
  // 会引导出不同的动作，模型页与列表必须说同一句。
  expect(await screen.findByText(/厂商未标注/)).toBeInTheDocument();
  expect(screen.queryByText(/厂商未知/)).toBeNull();
});

test('目录是一张附页：耳签写「模型目录」与个数，搜索后改写「搜索结果」', async () => {
  vi.mocked(listModels).mockResolvedValue({
    status: 200,
    data: {
      items: [model('DeepSeek Chat', 'deepseek-chat', 'DeepSeek'), model('Claude', 'claude', 'P')],
    },
  } as never);

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/models']}>
        <ModelsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );

  const sheet = await screen.findByRole('region', { name: /模型目录/ });
  await waitFor(() => expect(sheet).toHaveTextContent('2 个模型'));

  fireEvent.change(screen.getByLabelText('搜索模型'), { target: { value: 'claude' } });
  fireEvent.click(screen.getByRole('button', { name: '搜索' }));

  const results = await screen.findByRole('region', { name: /搜索结果/ });
  await waitFor(() => expect(results).toHaveTextContent('1 个模型'));
  expect(screen.queryByRole('region', { name: /模型目录/ })).toBeNull();
});
