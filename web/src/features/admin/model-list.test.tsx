import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, expect, test, vi } from 'vitest';

import {
  confirmModelCandidate,
  delistModel,
  listAdminModels,
  listModelCandidateSuggestions,
  restoreModel,
  type AdminModelRow,
} from '@/api';
import { ADMIN_MODEL_PAGE_SIZE, ModelList, type ModelListProps } from './model-list';

vi.mock('@/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api')>();
  return {
    ...actual,
    listAdminModels: vi.fn(),
    listModelCandidateSuggestions: vi.fn(),
    confirmModelCandidate: vi.fn(),
    delistModel: vi.fn(),
    restoreModel: vi.fn(),
  };
});

function makeRow(
  overrides: Partial<AdminModelRow['model']> & { specs?: AdminModelRow['specs'] },
): AdminModelRow {
  const { specs = null, ...model } = overrides;
  return {
    model: {
      slug: 'model-a',
      name: 'Model A',
      vendor: 'DeepSeek',
      status: 'active',
      resolution: 'exact',
      mergedIntoSlug: '',
      source: 'models.dev',
      aliases: [],
      description: '',
      checkpoint: null,
      ...model,
    },
    specs,
  };
}

function renderList(props?: Partial<ModelListProps>) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const merged: ModelListProps = {
    status: '',
    page: 1,
    onStatusChange: vi.fn(),
    onPageChange: vi.fn(),
    ...props,
  };
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ModelList {...merged} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return merged;
}

beforeEach(() => {
  vi.mocked(listAdminModels).mockReset();
  vi.mocked(listModelCandidateSuggestions).mockReset();
  vi.mocked(confirmModelCandidate).mockReset();
  vi.mocked(delistModel).mockReset();
  vi.mocked(restoreModel).mockReset();
});

test('展示全部状态、厂商未标注、档案完整度三档与已下架 / 已合并标记', async () => {
  vi.mocked(listAdminModels).mockResolvedValue({
    status: 200,
    data: {
      items: [
        makeRow({
          slug: 'ds-active',
          name: 'DeepSeek Active',
          vendor: 'DeepSeek',
          status: 'active',
          specs: { contextWindow: 128000, modalitiesIn: 'text' },
        }),
        makeRow({
          slug: 'ds-cand',
          name: 'DeepSeek Cand',
          vendor: '',
          status: 'candidate',
          specs: null,
        }),
        makeRow({
          slug: 'ds-unver',
          name: 'DeepSeek Unver',
          vendor: 'OpenAI',
          status: 'unverified',
          specs: { contextWindow: 64000 },
        }),
        makeRow({
          slug: 'ds-merged',
          name: 'DeepSeek Merged',
          vendor: 'DeepSeek',
          status: 'deprecated',
          mergedIntoSlug: 'ds-active',
          specs: null,
        }),
        makeRow({
          slug: 'ds-delisted',
          name: 'DeepSeek Delisted',
          vendor: 'DeepSeek',
          status: 'deprecated',
          mergedIntoSlug: '',
          specs: null,
        }),
      ],
    },
  } as never);

  renderList();

  expect(await screen.findByText('DeepSeek Active')).toBeTruthy();
  expect(screen.getByText('DeepSeek Cand')).toBeTruthy();
  expect(screen.getByText('DeepSeek Unver')).toBeTruthy();
  expect(screen.getByText('DeepSeek Merged')).toBeTruthy();
  expect(screen.getByText('DeepSeek Delisted')).toBeTruthy();

  expect(screen.getByText('厂商未标注')).toBeTruthy();
  expect(screen.getByText('档案完整')).toBeTruthy();
  expect(screen.getByText('档案部分')).toBeTruthy();
  expect(screen.getAllByText('档案缺失')).toHaveLength(3);

  // 只有无归宿的已退役模型显示「已下架」，已合并模型显示合并归宿链接。
  expect(screen.getAllByText('已下架')).toHaveLength(1);
  expect(screen.getByRole('link', { name: 'ds-active' })).toBeTruthy();
});

test('切换状态筛选通知父组件并传参查询', async () => {
  vi.mocked(listAdminModels).mockResolvedValue({
    status: 200,
    data: { items: [makeRow({ slug: 'c-1', name: 'Cand 1', status: 'candidate' })] },
  } as never);

  const props = renderList({ status: 'candidate' });
  await waitFor(() =>
    expect(vi.mocked(listAdminModels)).toHaveBeenCalledWith({ status: 'candidate' }),
  );

  fireEvent.change(screen.getByLabelText('状态'), { target: { value: 'deprecated' } });
  expect(props.onStatusChange).toHaveBeenCalledWith('deprecated');
});

test('超过单页条数时按页切片并回调页码变化', async () => {
  const items = Array.from({ length: ADMIN_MODEL_PAGE_SIZE + 2 }, (_, i) =>
    makeRow({ slug: `m-${i + 1}`, name: `Model ${i + 1}` }),
  );
  vi.mocked(listAdminModels).mockResolvedValue({ status: 200, data: { items } } as never);

  const props = renderList({ page: 1 });
  expect(await screen.findByText('Model 1')).toBeTruthy();
  expect(screen.queryByText(`Model ${ADMIN_MODEL_PAGE_SIZE + 1}`)).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: '下一页' }));
  expect(props.onPageChange).toHaveBeenCalledWith(2);
});

test('403 显示无查看权限说明，503 显示错误态与重试', async () => {
  vi.mocked(listAdminModels).mockResolvedValueOnce({ status: 403 } as never);
  renderList();
  expect(await screen.findByText('没有查看权限')).toBeTruthy();

  vi.mocked(listAdminModels).mockResolvedValueOnce({ status: 503 } as never);
  renderList({ status: 'active' });
  expect(await screen.findByText('模型列表加载失败')).toBeTruthy();
  expect(screen.getByRole('button', { name: '重试' })).toBeTruthy();
});

test('已加载列表后刷新失败时仅展示错误态，不同时残留旧数据', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  vi.mocked(listAdminModels)
    .mockResolvedValueOnce({
      status: 200,
      data: { items: [makeRow({ slug: 'stale-row', name: 'Stale Model' })] },
    } as never)
    .mockResolvedValueOnce({ status: 403 } as never);

  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ModelList status="" page={1} onStatusChange={vi.fn()} onPageChange={vi.fn()} />
      </MemoryRouter>
    </QueryClientProvider>,
  );

  expect(await screen.findByText('Stale Model')).toBeTruthy();

  await client.invalidateQueries({ queryKey: ['admin', 'models'] });

  expect(await screen.findByText('没有查看权限')).toBeTruthy();
  expect(screen.queryByText('Stale Model')).toBeNull();
});

test('治理人员可关联并确认，其他模型已认领的建议不可选', async () => {
  const linked = { source: 'models.dev', providerId: 'official', externalId: 'variant:free' };
  vi.mocked(listAdminModels)
    .mockResolvedValueOnce({
      status: 200,
      data: { items: [makeRow({ status: 'candidate', name: '候选甲' })] },
    } as never)
    .mockResolvedValue({
      status: 200,
      data: { items: [makeRow({ status: 'active', name: '候选甲' })] },
    } as never);
  vi.mocked(listModelCandidateSuggestions).mockResolvedValue({
    status: 200,
    data: {
      items: [
        {
          ref: linked,
          name: '官方版本',
          providerName: '官方厂商',
          official: true,
          ownerSlug: null,
        },
        {
          ref: { ...linked, providerId: 'aggregator' },
          name: '聚合版本',
          providerName: '聚合平台',
          official: false,
          ownerSlug: 'other-model',
        },
      ],
    },
  } as never);
  vi.mocked(confirmModelCandidate).mockResolvedValue({ status: 204 } as never);

  renderList({ canGovern: true });
  fireEvent.click(await screen.findByRole('button', { name: '确认候选' }));
  const panel = screen.getByRole('region', { name: '确认候选模型 候选甲' });
  expect(within(panel).getByText('档案缺失')).toBeInTheDocument();
  const select = await within(panel).findByRole('combobox', { name: '上游建议' });
  const linkedOption = within(select).getByRole<HTMLOptionElement>('option', { name: /官方版本/ });
  const claimed = within(select).getByRole<HTMLOptionElement>('option', {
    name: /已由 other-model 认领/,
  });
  expect(claimed).toBeDisabled();
  expect(within(select).getAllByRole('option').slice(1)).toEqual([linkedOption, claimed]);
  const confirm = within(panel).getByRole('button', { name: '关联并确认' });
  fireEvent.change(select, { target: { value: claimed.value } });
  expect(confirm).toBeDisabled();
  fireEvent.change(select, { target: { value: linkedOption.value } });
  fireEvent.click(confirm);
  expect(await screen.findByText('已确认模型 候选甲')).toBeInTheDocument();
  expect(confirmModelCandidate).toHaveBeenCalledWith('model-a', { upstream: linked });
  await waitFor(() => expect(screen.queryByRole('button', { name: '确认候选' })).toBeNull());
  expect(listAdminModels).toHaveBeenCalledTimes(2);
});

test('没有治理权限时隐藏确认入口；无建议也可仅确认', async () => {
  const candidate = makeRow({
    status: 'candidate',
    name: '无上游候选',
    specs: { contextWindow: 4000 },
  });
  vi.mocked(listAdminModels).mockResolvedValue({
    status: 200,
    data: { items: [candidate] },
  } as never);
  vi.mocked(listModelCandidateSuggestions).mockResolvedValue({
    status: 200,
    data: { items: [] },
  } as never);
  vi.mocked(confirmModelCandidate).mockResolvedValue({ status: 204 } as never);

  renderList();
  expect(await screen.findByText('无上游候选')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '确认候选' })).toBeNull();
  expect(listModelCandidateSuggestions).not.toHaveBeenCalled();

  renderList({ canGovern: true });
  fireEvent.click(await screen.findByRole('button', { name: '确认候选' }));
  const panel = screen.getByRole('region', { name: '确认候选模型 无上游候选' });
  expect(within(panel).getByText('档案部分')).toBeInTheDocument();
  expect(await within(panel).findByText('暂无上游建议')).toBeInTheDocument();
  fireEvent.click(within(panel).getByRole('button', { name: '仅确认' }));
  expect(await screen.findByText('已确认模型 无上游候选')).toBeInTheDocument();
  expect(confirmModelCandidate).toHaveBeenCalledWith('model-a', {});
});

// 归宿候选要整份列表：状态筛选是服务端做的，只拿本页 items 会让「筛选到候选」时只能合并到候选
// （设计文档 §4.7.2：合并的归宿从整个模型列表里挑）。
test('合并面板的归宿候选是未筛选的整份列表', async () => {
  const candidate = makeRow({ status: 'candidate', name: '候选甲' });
  const active = makeRow({ slug: 'model-b', name: 'Model B' });
  vi.mocked(listAdminModels).mockImplementation(
    async (params?: { status?: string }) =>
      ({
        status: 200,
        data: { items: params?.status ? [candidate] : [candidate, active] },
      }) as never,
  );

  renderList({ status: 'candidate', canGovern: true });
  fireEvent.click(await screen.findByRole('button', { name: '合并到…' }));
  const panel = await screen.findByRole('region', { name: '合并模型 候选甲' });
  const select = await within(panel).findByRole('combobox');
  await waitFor(() =>
    expect(within(select).getByRole('option', { name: /Model B/ })).toBeInTheDocument(),
  );
});

// 下架是「必填原因的有损动作」：没写原因就不给提交，写了才把 slug + 原因发出去
// （原因是审计里唯一说得清「为什么」的地方）。
test('下架入口要求先写原因，提交时按 slug 发出去', async () => {
  vi.mocked(listAdminModels).mockResolvedValue({
    status: 200,
    data: { items: [makeRow({ slug: 'model-gone', name: '待下架模型' })] },
  } as never);
  vi.mocked(delistModel).mockResolvedValue({ status: 200, data: {} } as never);

  renderList({ canGovern: true });
  fireEvent.click(await screen.findByRole('button', { name: '下架' }));
  const panel = await screen.findByRole('region', { name: '下架模型 待下架模型' });
  const submit = within(panel).getByRole('button', { name: '确认下架' });
  expect(submit).toBeDisabled();

  fireEvent.change(within(panel).getByRole('textbox'), {
    target: { value: '  上游停止维护  ' },
  });
  await waitFor(() => expect(submit).toBeEnabled());
  fireEvent.click(submit);

  await waitFor(() =>
    expect(vi.mocked(delistModel)).toHaveBeenCalledWith('model-gone', { reason: '上游停止维护' }),
  );
  expect(await screen.findByText('已下架 待下架模型')).toBeInTheDocument();
});

// 取消不是成功：点「取消」只收起面板，既不发请求也不报「已下架 X」。
test('下架面板点取消不报结果、不发请求', async () => {
  vi.mocked(listAdminModels).mockResolvedValue({
    status: 200,
    data: { items: [makeRow({ slug: 'model-cancel', name: '取消下架模型' })] },
  } as never);

  renderList({ canGovern: true });
  fireEvent.click(await screen.findByRole('button', { name: '下架' }));
  const panel = await screen.findByRole('region', { name: '下架模型 取消下架模型' });
  fireEvent.click(within(panel).getByRole('button', { name: '取消' }));

  expect(screen.queryByText(/已下架 取消下架模型/)).toBeNull();
  expect(vi.mocked(delistModel)).not.toHaveBeenCalled();
});

// 「已下架」（已退役且没有归宿）给的是重新上架；「已合并」（已退役且有归宿）两个入口都不给，
// 要改回来走撤销合并（那条在合并面板里）。
test('已下架行给重新上架，已合并行两个入口都不给', async () => {
  vi.mocked(listAdminModels).mockResolvedValue({
    status: 200,
    data: {
      items: [
        makeRow({ slug: 'it-gone', name: '已下架模型', status: 'deprecated', mergedIntoSlug: '' }),
        makeRow({
          slug: 'it-merged',
          name: '已合并模型',
          status: 'deprecated',
          mergedIntoSlug: 'model-a',
        }),
      ],
    },
  } as never);
  vi.mocked(restoreModel).mockResolvedValue({ status: 200, data: {} } as never);

  renderList({ canGovern: true });
  expect(await screen.findByRole('button', { name: '重新上架' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '下架' })).toBeNull();
  expect(screen.queryByRole('button', { name: '合并到…' })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: '重新上架' }));
  await waitFor(() => expect(vi.mocked(restoreModel)).toHaveBeenCalledWith('it-gone'));
  expect(await screen.findByText('已重新上架 已下架模型')).toBeInTheDocument();
});
