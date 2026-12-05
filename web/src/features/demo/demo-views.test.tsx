import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { DemoSummary } from '@/api';
import { DemoResultList, DemoViewSwitcher, readDemoView } from './demo-views';

// 索引卡与目录行点开时走「先备详情再过场」；这里不点它们，getDemo 用不上，但模块要能导入。
vi.mock('@/api', () => ({ getDemo: vi.fn() }));

function demo(slug: string, over: Partial<DemoSummary> = {}): DemoSummary {
  return {
    slug,
    title: '题名 ' + slug,
    coverUrl: null,
    createdAt: '2026-06-01T00:00:00Z',
    matchedIn: 'title',
    classifications: [],
    ...over,
  } as DemoSummary;
}

const firstBatch = [
  demo('a', { title: '甲作品' }),
  demo('b', {
    title: '乙作品',
    no: 33,
    author: { username: '', displayName: '' },
    demoType: 'web',
    rating: { average: 4.86, count: 12 },
    classifications: [{ dimension: 'genre', slug: 'game', label: '小游戏' }],
  }),
];
const secondBatch = [demo('c', { title: '丙作品' }), demo('d', { title: '丁作品' })];

function renderList(
  items: readonly DemoSummary[],
  signature: string,
  view: 'grid' | 'index' | 'list',
) {
  return render(
    <MemoryRouter>
      <DemoResultList items={items} signature={signature} view={view} />
    </MemoryRouter>,
  );
}

const leavingOverlay = () => document.querySelector('[class*="gridLeaving"]');

describe('readDemoView', () => {
  test('只认三种摆法，其余一律回「架上」', () => {
    expect(readDemoView(null)).toBe('grid');
    expect(readDemoView('bogus')).toBe('grid');
    expect(readDemoView('index')).toBe('index');
    expect(readDemoView('list')).toBe('list');
  });
});

describe('DemoViewSwitcher', () => {
  test('三种摆法各一个钮，当前那种是按下态；点哪个报哪个', () => {
    const onChange = vi.fn();
    render(<DemoViewSwitcher value="index" onChange={onChange} />);

    const group = screen.getByRole('group', { name: '作品的摆放方式' });
    expect(within(group).getByRole('button', { name: '架上' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(within(group).getByRole('button', { name: '索引卡' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    fireEvent.click(within(group).getByRole('button', { name: '目录' }));
    expect(onChange).toHaveBeenCalledWith('list');
  });
});

describe('DemoResultList', () => {
  test('架上：每件作品一张文件夹卡', () => {
    renderList(firstBatch, 'p1', 'grid');
    expect(screen.getByRole('link', { name: /甲作品/ })).toHaveAttribute('href', '/demos/a');
    expect(screen.getByRole('link', { name: /乙作品/ })).toHaveAttribute('href', '/demos/b');
    expect(screen.queryByRole('table')).toBeNull();
  });

  test('索引卡：每张只露编号 · 分类、题名、一行作者 · 评分', () => {
    renderList(firstBatch, 'p1', 'index');
    const list = screen.getByRole('list', { name: '作品索引卡' });

    const card = within(list).getByRole('link', { name: /乙作品/ });
    expect(card).toHaveTextContent('NO.033');
    expect(card).toHaveTextContent('小游戏');
    expect(card).toHaveTextContent('乙作品');
    expect(card).toHaveTextContent('匿名作者 · 网页作品 · 4.9 分');
    // 老服务端不带编号：不冒充一个编号
    const plain = within(list).getByRole('link', { name: /甲作品/ });
    expect(plain).not.toHaveTextContent('NO.');
    expect(plain).toHaveTextContent('未分类');
  });

  test('目录：一行一件，列出编号 / 题名 / 作者 / 分类 / 评分 / 日期', () => {
    renderList(firstBatch, 'p1', 'list');
    const table = screen.getByRole('table');
    const headers = within(table)
      .getAllByRole('columnheader')
      .map((th) => th.textContent);
    expect(headers).toEqual(['编号', '题名', '作者', '分类', '评分', '日期']);

    const row = within(table).getByRole('row', { name: /乙作品/ });
    expect(within(row).getByRole('link', { name: '乙作品' })).toHaveAttribute('href', '/demos/b');
    expect(row).toHaveTextContent('NO.033');
    expect(row).toHaveTextContent('匿名作者');
    expect(row).toHaveTextContent('小游戏');
    expect(row).toHaveTextContent('4.9');
    // 没评分写「—」，不写 0 分
    expect(within(table).getByRole('row', { name: /甲作品/ })).toHaveTextContent('—');
  });

  test('加载中或没有结果时整块不画', () => {
    const { container } = render(
      <MemoryRouter>
        <DemoResultList items={[]} signature="p1" view="grid" hidden />
      </MemoryRouter>,
    );
    expect(container.querySelector('ul')).toBeNull();
  });

  describe('M-04 归档', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    test('换一批结果时，旧卡以余影的形式留在原地渐隐，随后移除', () => {
      const { rerender } = renderList(firstBatch, 'p1', 'grid');
      rerender(
        <MemoryRouter>
          <DemoResultList items={secondBatch} signature="p2" view="grid" />
        </MemoryRouter>,
      );

      const overlay = leavingOverlay();
      expect(overlay).not.toBeNull();
      // 余影不进无障碍树、不可聚焦：读屏软件不会把同一批作品念两遍
      expect(overlay).toHaveAttribute('aria-hidden', 'true');
      expect(overlay).toHaveAttribute('inert');
      expect(overlay).toHaveTextContent('甲作品');
      // 新卡已经在下面
      expect(screen.getByRole('link', { name: /丙作品/ })).toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(240);
      });
      expect(leavingOverlay()).toBeNull();
    });

    test('指纹没变（只是数据对象换了引用）就不算换了一批', () => {
      const { rerender } = renderList(firstBatch, 'p1', 'grid');
      rerender(
        <MemoryRouter>
          <DemoResultList items={[...firstBatch]} signature="p1" view="grid" />
        </MemoryRouter>,
      );
      expect(leavingOverlay()).toBeNull();
    });

    test('加载中的空结果覆盖上来时，旧卡的余影照样保留到渐隐结束', () => {
      const { rerender } = renderList(firstBatch, 'p1', 'grid');
      rerender(
        <MemoryRouter>
          <DemoResultList items={[]} signature="p2" view="grid" hidden />
        </MemoryRouter>,
      );
      rerender(
        <MemoryRouter>
          <DemoResultList items={secondBatch} signature="p2" view="grid" />
        </MemoryRouter>,
      );
      expect(leavingOverlay()).not.toBeNull();
      act(() => {
        vi.advanceTimersByTime(240);
      });
      expect(leavingOverlay()).toBeNull();
    });

    test('减少动态效果时不留余影，直接换成新卡', () => {
      const original = window.matchMedia;
      window.matchMedia = ((query: string) => ({
        matches: query.includes('reduce'),
      })) as typeof window.matchMedia;
      try {
        const { rerender } = renderList(firstBatch, 'p1', 'grid');
        rerender(
          <MemoryRouter>
            <DemoResultList items={secondBatch} signature="p2" view="grid" />
          </MemoryRouter>,
        );
        expect(leavingOverlay()).toBeNull();
        expect(screen.getByRole('link', { name: /丙作品/ })).toBeInTheDocument();
      } finally {
        window.matchMedia = original;
      }
    });
  });
});
