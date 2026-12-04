import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { ClassificationPicker } from './classification-picker';

const catalog = vi.hoisted(() => ({
  dimensions: [
    { dimension: 'genre', label: '形态', description: '作品是什么形态', mode: 'fixed' },
    { dimension: 'technique', label: '技术', mode: 'fixed' },
    { dimension: 'subject', label: '题材', mode: 'open' },
  ],
  items: [
    { dimension: 'genre', slug: 'game', label: '小游戏', demoCount: 5 },
    { dimension: 'genre', slug: 'PuzzleGame', label: '解谜游戏', demoCount: 2 },
    { dimension: 'genre', slug: 'viz', label: '数据可视化', demoCount: 4 },
    { dimension: 'technique', slug: 'webgl', label: 'WebGL 渲染', demoCount: 3 },
    { dimension: 'subject', slug: 'math', label: '数学教育', demoCount: 1 },
  ],
}));

const listClassificationsMock = vi.hoisted(() => vi.fn());

vi.mock('@/api', () => ({
  listClassifications: listClassificationsMock,
}));

function renderPicker(props: {
  value: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
  extra?: string[];
}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ClassificationPicker {...props} />
    </QueryClientProvider>,
  );
}

function ControlledPicker({
  initialValue = [],
  onChange,
  disabled,
  extra,
}: {
  initialValue?: string[];
  onChange?: (next: string[]) => void;
  disabled?: boolean;
  extra?: string[];
}) {
  const [value, setValue] = useState<string[]>(initialValue);
  return (
    <ClassificationPicker
      value={value}
      disabled={disabled}
      extra={extra}
      onChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
    />
  );
}

describe('ClassificationPicker', () => {
  beforeEach(() => {
    listClassificationsMock.mockReset();
    listClassificationsMock.mockResolvedValue({ status: 200, data: catalog });
  });

  test('默认按维度收起，未选项和筛选框不展示', async () => {
    renderPicker({ value: [], onChange: vi.fn() });

    const genreBtn = await screen.findByRole('button', { name: '展开 形态' });
    const techBtn = screen.getByRole('button', { name: '展开 技术' });
    const subjectBtn = screen.getByRole('button', { name: '展开 题材' });

    expect(genreBtn).toHaveAttribute('aria-expanded', 'false');
    expect(techBtn).toHaveAttribute('aria-expanded', 'false');
    expect(subjectBtn).toHaveAttribute('aria-expanded', 'false');

    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(screen.queryByLabelText('小游戏')).toBeNull();
    expect(screen.queryByLabelText('WebGL 渲染')).toBeNull();
    expect(screen.queryByLabelText('数学教育')).toBeNull();
  });

  test('已选项在收起状态下显示名称与计数，且可直接取消勾选', async () => {
    const onChange = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ControlledPicker initialValue={['game', 'PuzzleGame']} onChange={onChange} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText('形态（已选 2）')).toBeInTheDocument();
    const genreBtn = screen.getByRole('button', { name: '展开 形态' });
    expect(genreBtn).toHaveAttribute('aria-expanded', 'false');

    const gameBox = screen.getByLabelText('小游戏');
    const puzzleBox = screen.getByLabelText('解谜游戏');
    expect(gameBox).toBeChecked();
    expect(puzzleBox).toBeChecked();
    // 同维度未选项仍然保持收起隐藏。
    expect(screen.queryByLabelText('数据可视化')).toBeNull();

    fireEvent.click(gameBox);
    expect(onChange).toHaveBeenLastCalledWith(['PuzzleGame']);
    expect(screen.getByText('形态（已选 1）')).toBeInTheDocument();
  });

  test('展开维度后可按 label 与 slug 大小写不敏感过滤，回车不提交表单', async () => {
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <form onSubmit={onSubmit}>
          <ControlledPicker />
        </form>
      </QueryClientProvider>,
    );

    const expandBtn = await screen.findByRole('button', { name: '展开 形态' });
    expect(expandBtn).not.toHaveAttribute('aria-controls');

    fireEvent.click(expandBtn);
    const collapseBtn = screen.getByRole('button', { name: '收起 形态' });
    expect(collapseBtn).toHaveAttribute('aria-expanded', 'true');
    const panelId = collapseBtn.getAttribute('aria-controls');
    expect(panelId).toBeTruthy();

    // 其他维度保持收起。
    expect(screen.getByRole('button', { name: '展开 技术' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(screen.queryByLabelText('WebGL 渲染')).toBeNull();

    const filterInput = screen.getByLabelText('筛选形态');
    expect(document.getElementById(panelId ?? '')).toContainElement(filterInput);
    // 按 slug 大小写不敏感过滤。
    fireEvent.change(filterInput, { target: { value: 'puzzlegame' } });
    expect(screen.getByLabelText('解谜游戏')).toBeInTheDocument();
    expect(screen.queryByLabelText('小游戏')).toBeNull();
    expect(screen.queryByLabelText('数据可视化')).toBeNull();

    // 在筛选框内按回车不能触发表单提交。
    expect(fireEvent.keyDown(filterInput, { key: 'Enter' })).toBe(false);
    expect(onSubmit).not.toHaveBeenCalled();

    // 按 label 过滤。
    fireEvent.change(filterInput, { target: { value: '可视化' } });
    expect(screen.getByLabelText('数据可视化')).toBeInTheDocument();
    expect(screen.queryByLabelText('解谜游戏')).toBeNull();

    // 无匹配词条提示。
    fireEvent.change(filterInput, { target: { value: '不存在的词条' } });
    expect(screen.getByText('没有匹配「不存在的词条」的词条。')).toBeInTheDocument();

    // 收起后恢复隐藏筛选框与未选项，且不再保留悬空 aria-controls。
    fireEvent.click(collapseBtn);
    expect(screen.getByRole('button', { name: '展开 形态' })).not.toHaveAttribute('aria-controls');
    expect(screen.queryByLabelText('筛选形态')).toBeNull();
    expect(screen.queryByLabelText('数据可视化')).toBeNull();
  });

  test('过滤时已选项即使不匹配过滤词也保持可见，且不会重复渲染', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ControlledPicker initialValue={['game']} />
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: '展开 形态' }));
    const filterInput = screen.getByLabelText('筛选形态');

    // 过滤词只匹配「解谜游戏」，不匹配已选的「小游戏」。
    fireEvent.change(filterInput, { target: { value: 'puzzle' } });
    expect(screen.getByLabelText('解谜游戏')).toBeInTheDocument();
    const pickedBox = screen.getByLabelText('小游戏');
    expect(pickedBox).toBeChecked();

    // 过滤词完全不匹配任何项时，已选项仍可见。
    fireEvent.change(filterInput, { target: { value: 'totally-missing' } });
    expect(screen.getByLabelText('小游戏')).toBeChecked();
    expect(screen.getByText('没有匹配「totally-missing」的词条。')).toBeInTheDocument();

    // 过滤词恰好匹配已选项时，不能在「已选」与列表里重复出现。
    fireEvent.change(filterInput, { target: { value: '小游戏' } });
    expect(screen.getAllByLabelText('小游戏')).toHaveLength(1);
    expect(screen.getByText('没有其他匹配「小游戏」的词条。')).toBeInTheDocument();
  });

  test('disabled 状态在收起、展开与孤儿项下均不可绕过', async () => {
    const onChange = vi.fn();
    renderPicker({
      value: ['game', 'retired-slug'],
      extra: ['retired-slug'],
      disabled: true,
      onChange,
    });

    // 收起态已选项禁用。
    const pickedBox = await screen.findByLabelText('小游戏');
    expect(pickedBox).toBeDisabled();
    fireEvent.click(pickedBox);
    expect(onChange).not.toHaveBeenCalled();

    // 孤儿项禁用。
    const orphanBox = screen.getByLabelText('retired-slug（已不在目录中）');
    expect(orphanBox).toBeDisabled();
    fireEvent.click(orphanBox);
    expect(onChange).not.toHaveBeenCalled();

    // 展开后筛选框与词条复选框均禁用。
    fireEvent.click(screen.getByRole('button', { name: '展开 形态' }));
    expect(screen.getByLabelText('筛选形态')).toBeDisabled();
    const unpickedBox = screen.getByLabelText('解谜游戏');
    expect(unpickedBox).toBeDisabled();
    fireEvent.click(unpickedBox);
    expect(onChange).not.toHaveBeenCalled();

    // 过滤态下已选项同样禁用。
    fireEvent.change(screen.getByLabelText('筛选形态'), { target: { value: '小游戏' } });
    const pickedAfterExpand = screen.getByLabelText('小游戏');
    expect(pickedAfterExpand).toBeDisabled();
    fireEvent.click(pickedAfterExpand);
    expect(onChange).not.toHaveBeenCalled();
  });

  test('保留 extra 孤儿 slug 语义并支持目录加载失败重试', async () => {
    listClassificationsMock.mockResolvedValueOnce({ status: 503, data: { code: 'unavailable' } });
    const onChange = vi.fn();
    renderPicker({ value: ['retired-slug'], extra: ['retired-slug', 'extra-only'], onChange });

    expect(
      await screen.findByText('分类目录加载失败，可以这次先不打分类，稍后在编辑页补。'),
    ).toBeInTheDocument();

    listClassificationsMock.mockResolvedValueOnce({ status: 200, data: catalog });
    fireEvent.click(screen.getByRole('button', { name: '重试' }));

    const activeOrphan = await screen.findByLabelText('retired-slug（已不在目录中）');
    const extraOnlyOrphan = screen.getByLabelText('extra-only（已不在目录中）');
    expect(activeOrphan).toBeChecked();
    expect(extraOnlyOrphan).not.toBeChecked();

    fireEvent.click(activeOrphan);
    expect(onChange).toHaveBeenCalledWith([]);
  });
});
