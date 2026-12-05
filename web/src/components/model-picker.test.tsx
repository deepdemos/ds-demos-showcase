import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { ModelPicker, serializeModelProposals, type ModelProposalDraft } from './model-picker';

const catalog = vi.hoisted(() => ({
  items: [
    { slug: 'deepseek-chat', name: 'DeepSeek Chat', vendor: 'DeepSeek', aliases: ['ds-v3'] },
  ] as {
    slug: string;
    name: string;
    vendor?: string;
    aliases?: string[];
  }[],
}));

const listModelsMock = vi.hoisted(() => vi.fn());
const searchUpstreamModelsMock = vi.hoisted(() => vi.fn());

vi.mock('@/api', () => ({
  listModels: listModelsMock,
  searchUpstreamModels: searchUpstreamModelsMock,
}));

function renderPicker(props: {
  value: string[];
  extra?: string[];
  onChange: (next: string[]) => void;
  proposals?: ModelProposalDraft[];
  onProposalsChange?: (next: ModelProposalDraft[]) => void;
}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ModelPicker {...props} />
    </QueryClientProvider>,
  );
}

/** 受控包装：便于验证连续添加多条提案与移除行为。 */
function ControlledPicker({
  initialSlugs = [],
  onSlugs,
  onProposals,
}: {
  initialSlugs?: string[];
  onSlugs?: (next: string[]) => void;
  onProposals?: (next: ModelProposalDraft[]) => void;
}) {
  const [slugs, setSlugs] = useState<string[]>(initialSlugs);
  const [proposals, setProposals] = useState<ModelProposalDraft[]>([]);
  return (
    <ModelPicker
      value={slugs}
      onChange={(next) => {
        setSlugs(next);
        onSlugs?.(next);
      }}
      proposals={proposals}
      onProposalsChange={(next) => {
        setProposals(next);
        onProposals?.(next);
      }}
    />
  );
}

describe('ModelPicker', () => {
  beforeEach(() => {
    catalog.items = [
      { slug: 'deepseek-chat', name: 'DeepSeek Chat', vendor: 'DeepSeek', aliases: ['ds-v3'] },
    ];
    listModelsMock.mockReset();
    listModelsMock.mockImplementation(() => Promise.resolve({ status: 200, data: catalog }));
    searchUpstreamModelsMock.mockReset();
    searchUpstreamModelsMock.mockResolvedValue({ status: 200, data: { items: [] } });
  });

  test('目录外的声明仍显示且可取消', async () => {
    const onChange = vi.fn();
    renderPicker({ value: ['deepseek-chat', 'retired-model'], extra: ['retired-model'], onChange });

    const orphan = await screen.findByLabelText('retired-model（不在可选目录中）');
    expect((orphan as HTMLInputElement).checked).toBe(true);
    expect(screen.getByLabelText('DeepSeek Chat（DeepSeek）')).toBeTruthy();

    fireEvent.click(orphan);
    expect(onChange).toHaveBeenCalledWith(['deepseek-chat']);
  });

  test('未启用提案模式且目录为空时不给手填入口', async () => {
    catalog.items = [];
    const onChange = vi.fn();
    renderPicker({ value: [], onChange });

    expect(await screen.findByText('模型目录还没有内容，暂时无法声明模型。')).toBeTruthy();
    expect(screen.queryAllByRole('textbox')).toEqual([]);
    expect(screen.queryByRole('button', { name: '加入收录提案' })).toBeNull();
  });

  test('三层顺序：同名模型站内层排在上游层之前，已收录上游条目归入站内层不重复出现在上游层', async () => {
    searchUpstreamModelsMock.mockResolvedValue({
      status: 200,
      data: {
        items: [
          // 已被站内 active 模型认领（slug 非空）：必须归入站内层，绝不出现在上游层。
          {
            source: 'models.dev',
            providerId: 'deepseek',
            providerName: 'DeepSeek',
            externalId: 'deepseek-chat',
            name: 'DeepSeek Chat',
            canonicalId: 'deepseek/deepseek-chat',
            upstreamStatus: '',
            slug: 'deepseek-chat',
          },
          // 已被站内非 active 模型认领（slug 非空但不在 active 目录）：同样提升至站内层，不出现在上游层。
          {
            source: 'models.dev',
            providerId: 'deepseek',
            providerName: 'DeepSeek',
            externalId: 'deepseek-cand',
            name: 'DeepSeek Candidate',
            canonicalId: 'deepseek/deepseek-cand',
            upstreamStatus: '',
            slug: 'deepseek-cand',
          },
          // 未收录且与站内同名（slug === null）：留在上游层，排在站内层之后。
          {
            source: 'models.dev',
            providerId: 'openrouter',
            providerName: 'OpenRouter',
            externalId: 'deepseek/deepseek-chat:free',
            name: 'DeepSeek Chat',
            canonicalId: 'deepseek/deepseek-chat',
            upstreamStatus: '',
            slug: null,
          },
          // 未收录新型号（slug === null）：留在上游层可点选申请收录。
          {
            source: 'models.dev',
            providerId: 'deepseek',
            providerName: 'DeepSeek',
            externalId: 'deepseek-v4',
            name: 'DeepSeek V4',
            canonicalId: 'deepseek/deepseek-v4',
            upstreamStatus: '',
            slug: null,
          },
        ],
      },
    });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={client}>
        <ControlledPicker />
      </QueryClientProvider>,
    );

    const searchInput = await screen.findByLabelText(/搜索模型/);
    fireEvent.change(searchInput, { target: { value: 'DeepSeek' } });

    await waitFor(() => expect(searchUpstreamModelsMock).toHaveBeenCalledWith({ q: 'DeepSeek' }));
    expect(await screen.findByText('DeepSeek V4')).toBeInTheDocument();

    const siteLayer = container.querySelector('[data-layer="site"]') as HTMLElement;
    const upstreamLayer = container.querySelector('[data-layer="upstream"]') as HTMLElement;
    expect(siteLayer).toBeTruthy();
    expect(upstreamLayer).toBeTruthy();

    // DOM 顺序：站内层严格位于上游层之前。
    expect(
      siteLayer.compareDocumentPosition(upstreamLayer) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    // 站内层同时包含原有 active 模型与被提升的已收录上游条目。
    expect(within(siteLayer).getByLabelText('DeepSeek Chat（DeepSeek）')).toBeInTheDocument();
    expect(
      within(siteLayer).getByLabelText('DeepSeek Candidate（deepseek-cand · 已收录）'),
    ).toBeInTheDocument();

    // 上游层只含 slug === null 的条目，绝不出现已收录的 deepseek-chat 或 deepseek-cand。
    expect(within(upstreamLayer).queryByText(/deepseek-cand/)).toBeNull();
    expect(within(upstreamLayer).queryByText('DeepSeek · deepseek-chat')).toBeNull();
    expect(within(upstreamLayer).getByText(/deepseek\/deepseek-chat:free/)).toBeInTheDocument();
    expect(within(upstreamLayer).getByText('DeepSeek V4')).toBeInTheDocument();
  });

  test('支持同时添加上游条目与手填条目、IME 组合态回车不误触发、重复名字拦截与移除', async () => {
    searchUpstreamModelsMock.mockResolvedValue({
      status: 200,
      data: {
        items: [
          {
            source: 'models.dev',
            providerId: 'deepseek',
            providerName: 'DeepSeek',
            externalId: 'deepseek-v4',
            name: 'DeepSeek V4',
            canonicalId: 'deepseek/deepseek-v4',
            upstreamStatus: '',
            slug: null,
          },
        ],
      },
    });

    const latestProposals = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ControlledPicker onProposals={latestProposals} />
      </QueryClientProvider>,
    );

    const searchInput = await screen.findByLabelText(/搜索模型/);
    fireEvent.change(searchInput, { target: { value: 'DeepSeek V4' } });

    const upstreamBtn = await screen.findByRole('button', { name: '申请收录 DeepSeek V4' });
    fireEvent.click(upstreamBtn);

    expect(latestProposals).toHaveBeenLastCalledWith([
      {
        name: 'DeepSeek V4',
        vendor: 'DeepSeek',
        source: 'models.dev',
        providerId: 'deepseek',
        externalId: 'deepseek-v4',
      },
    ]);

    // 手填第二个模型：IME 组合态（keyCode 229）按回车不得提前加入。
    const manualName = screen.getByLabelText('模型名称');
    const manualVendor = screen.getByLabelText('厂商（可选）');
    fireEvent.change(manualName, { target: { value: 'Private-LLM-X' } });
    fireEvent.change(manualVendor, { target: { value: '自研团队' } });
    fireEvent.keyDown(manualName, { key: 'Enter', keyCode: 229 });
    expect(latestProposals).toHaveBeenCalledTimes(1);

    // 正常点击加入收录提案：队列里应有两条。
    fireEvent.click(screen.getByRole('button', { name: '加入收录提案' }));
    expect(latestProposals).toHaveBeenLastCalledWith([
      {
        name: 'DeepSeek V4',
        vendor: 'DeepSeek',
        source: 'models.dev',
        providerId: 'deepseek',
        externalId: 'deepseek-v4',
      },
      { name: 'Private-LLM-X', vendor: '自研团队' },
    ]);

    // 重复规范化名字会被拦截并提示，不产生重复项。
    fireEvent.change(manualName, { target: { value: '  private-llm-x  ' } });
    fireEvent.click(screen.getByRole('button', { name: '加入收录提案' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/已在本次待提交的收录提案中/);
    expect(latestProposals).toHaveBeenCalledTimes(2);

    // 移除其中一条后，只剩另一条。
    fireEvent.click(screen.getByRole('button', { name: '移除 DeepSeek V4' }));
    expect(latestProposals).toHaveBeenLastCalledWith([
      { name: 'Private-LLM-X', vendor: '自研团队' },
    ]);
  });

  test('serializeModelProposals 规整空白、按规范名去重并省略空可选字段', () => {
    const out = serializeModelProposals([
      {
        name: '  DeepSeek   V4 ',
        vendor: ' DeepSeek ',
        providerId: 'deepseek',
        externalId: 'deepseek-v4',
      },
      { name: 'deepseek v4' }, // 重复规范名
      { name: '   ' }, // 空白跳过
      { name: 'Solo Model', vendor: '  ' },
    ]);
    expect(out.map((s) => JSON.parse(s))).toEqual([
      {
        name: 'DeepSeek   V4',
        vendor: 'DeepSeek',
        source: 'models.dev',
        providerId: 'deepseek',
        externalId: 'deepseek-v4',
      },
      { name: 'Solo Model' },
    ]);
  });

  test('站内目录为空或上游搜索失败时，仍支持手填申请收录不挡投稿', async () => {
    catalog.items = [];
    searchUpstreamModelsMock.mockResolvedValue({ status: 503, data: { code: 'unavailable' } });

    const latestProposals = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ControlledPicker onProposals={latestProposals} />
      </QueryClientProvider>,
    );

    const searchInput = await screen.findByLabelText(/搜索模型/);
    fireEvent.change(searchInput, { target: { value: 'NewModel' } });

    expect(await screen.findByText(/上游目录暂时不可用/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '直接申请收录「NewModel」' }));
    expect(latestProposals).toHaveBeenLastCalledWith([{ name: 'NewModel' }]);
  });

  test('提案模式下站内目录加载失败时，已选模型只展示一次且不误标为不在可选目录中', async () => {
    listModelsMock.mockResolvedValue({ status: 503, data: { code: 'unavailable' } });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ControlledPicker initialSlugs={['deepseek-chat']} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText(/站内模型目录暂时读不到/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/搜索模型/), { target: { value: 'DeepSeek' } });

    expect(screen.getAllByRole('button', { name: '移除 deepseek-chat' })).toHaveLength(1);
    expect(screen.queryByText(/不在可选目录中/)).toBeNull();
  });

  test('已选模型展示摘要条并支持单项移除与一键清空', async () => {
    catalog.items = [
      { slug: 'deepseek-chat', name: 'DeepSeek Chat', vendor: 'DeepSeek' },
      { slug: 'deepseek-coder', name: 'DeepSeek Coder', vendor: 'DeepSeek' },
    ];
    const onChange = vi.fn();
    renderPicker({ value: ['deepseek-chat', 'deepseek-coder'], onChange });

    expect(await screen.findByText('已选 2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '移除模型 DeepSeek Chat（DeepSeek）' }));
    expect(onChange).toHaveBeenCalledWith(['deepseek-coder']);

    fireEvent.click(screen.getByRole('button', { name: '清空已选模型' }));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });
});
