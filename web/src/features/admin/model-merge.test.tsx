import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, expect, test, vi } from 'vitest';

import { mergeModel, unmergeModel, type AdminModelRow } from '@/api';
import { ModelMergePanel, ModelUnmergeButton } from './model-merge';

vi.mock('@/api', () => ({ mergeModel: vi.fn(), unmergeModel: vi.fn() }));

function row(overrides: {
  slug: string;
  name: string;
  status?: 'candidate' | 'active' | 'unverified' | 'deprecated';
  mergedIntoSlug?: string;
}): AdminModelRow {
  return {
    model: {
      slug: overrides.slug,
      name: overrides.name,
      vendor: '测试厂商',
      status: overrides.status ?? 'active',
      resolution: 'exact',
      mergedIntoSlug: overrides.mergedIntoSlug ?? '',
      source: 'manual',
      aliases: [],
      description: '',
      checkpoint: null,
    },
    specs: null,
  };
}

const SOURCE = row({ slug: 'it-dup', name: '重复的模型' });
const TARGET = row({ slug: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash' });
const GONE = row({ slug: 'it-gone', name: '已下架的模型', status: 'deprecated' });
const MERGED = row({
  slug: 'it-merged',
  name: '已合并的模型',
  status: 'deprecated',
  mergedIntoSlug: 'deepseek-v4-flash',
});

function renderPanel(candidates: AdminModelRow[] = [SOURCE, TARGET, GONE]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onDone = vi.fn();
  const onCancel = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ModelMergePanel row={SOURCE} candidates={candidates} onDone={onDone} onCancel={onCancel} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { onDone, onCancel };
}

function renderUnmerge(rowToUnmerge: AdminModelRow = MERGED) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onDone = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ModelUnmergeButton row={rowToUnmerge} onDone={onDone} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { onDone };
}

beforeEach(() => {
  vi.mocked(mergeModel).mockReset();
  vi.mocked(unmergeModel).mockReset();
  vi.mocked(mergeModel).mockResolvedValue({ status: 200, data: {} } as never);
  vi.mocked(unmergeModel).mockResolvedValue({ status: 200, data: {} } as never);
});

// 归宿只能是「没退役」的模型，且不能是自己：接在一条已退役的节点后面会让读侧多绕一层。
test('归宿下拉不含自己与已退役的模型', async () => {
  renderPanel();
  const select = (await screen.findByRole('combobox')) as HTMLSelectElement;
  await waitFor(() => expect(select.options.length).toBe(2));

  const values = Array.from(select.options).map((option) => option.value);
  expect(values).toEqual(['', 'deepseek-v4-flash']);
  expect(Array.from(select.options).map((option) => option.textContent)).toContain(
    'DeepSeek V4 Flash · deepseek-v4-flash',
  );
});

// 选中归宿才允许提交：空请求会把「没选」变成一个服务端看不懂的形状。
test('选中归宿后把 slug 发给服务端并收起面板', async () => {
  const { onDone } = renderPanel();
  const select = (await screen.findByRole('combobox')) as HTMLSelectElement;
  const submit = screen.getByRole('button', { name: '合并' });
  expect(submit).toBeDisabled();

  await waitFor(() => expect(select.options.length).toBe(2));
  fireEvent.change(select, { target: { value: 'deepseek-v4-flash' } });
  await waitFor(() => expect(screen.getByRole('button', { name: '合并' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: '合并' }));

  await waitFor(() =>
    expect(vi.mocked(mergeModel)).toHaveBeenCalledWith('it-dup', {
      targetSlug: 'deepseek-v4-flash',
    }),
  );
  await waitFor(() => expect(onDone).toHaveBeenCalled());
});

// 源已合并的 409 带 existingSlug：面板据此说「它现在已经并到哪」，而不是只说一句失败。
test('合并被拒时给出当前归宿的链接且不收起面板', async () => {
  vi.mocked(mergeModel).mockResolvedValue({
    status: 409,
    data: { code: 'conflict', message: '这条模型已经退役', existingSlug: 'deepseek-v4-flash' },
  } as never);
  const { onDone } = renderPanel();

  const select = (await screen.findByRole('combobox')) as HTMLSelectElement;
  await waitFor(() => expect(select.options.length).toBe(2));
  fireEvent.change(select, { target: { value: 'deepseek-v4-flash' } });
  fireEvent.click(screen.getByRole('button', { name: '合并' }));

  expect(await screen.findByText('这条模型已经退役')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'deepseek-v4-flash' })).toHaveAttribute(
    'href',
    '/models/deepseek-v4-flash',
  );
  expect(onDone).not.toHaveBeenCalled();
});

// 取消 = 只收起面板：它绝不能报「已合并」——那是对一个没发生的动作下结论。
test('点取消只收起面板，不报「已合并」', async () => {
  const { onDone, onCancel } = renderPanel();
  fireEvent.click(await screen.findByRole('button', { name: '取消' }));

  expect(onCancel).toHaveBeenCalled();
  expect(onDone).not.toHaveBeenCalled();
});

// 没有可选的归宿时按钮不可点，且下拉说清为什么空。
test('没有可选的归宿时不给提交', async () => {
  renderPanel([SOURCE, GONE]);
  const select = (await screen.findByRole('combobox')) as HTMLSelectElement;
  await waitFor(() => expect(select.options.length).toBe(1));
  expect(select.options[0].textContent).toBe('没有可用的归宿');
  expect(screen.getByRole('button', { name: '合并' })).toBeDisabled();
});

// 撤销合并：按模型 slug 发一次，成功后刷新（列表会重新读一遍归宿）。
test('撤销合并发出请求并在成功后回调', async () => {
  const { onDone } = renderUnmerge();
  fireEvent.click(await screen.findByRole('button', { name: '撤销合并' }));

  await waitFor(() => expect(vi.mocked(unmergeModel)).toHaveBeenCalledWith('it-merged'));
  await waitFor(() => expect(onDone).toHaveBeenCalled());
});

// 没有合并审计的合并撤不掉（服务端 409）：正文说清原因，按钮留着让人修好数据再来。
test('撤销被拒时正文说清原因', async () => {
  vi.mocked(unmergeModel).mockResolvedValue({
    status: 409,
    data: { code: 'conflict', message: '找不到当初的合并记录（多半是手工改库写下的合并）' },
  } as never);
  const { onDone } = renderUnmerge();

  fireEvent.click(await screen.findByRole('button', { name: '撤销合并' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/找不到当初的合并记录/);
  expect(onDone).not.toHaveBeenCalled();
});
