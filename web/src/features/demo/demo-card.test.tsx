import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { getDemo } from '@/api';
import { queryClient } from '@/lib/query-client';
import {
  BandDot,
  DemoCard,
  authorLabel,
  bandStyle,
  cardMetaParts,
  formatArchiveNo,
  primaryBand,
  titleGlyph,
} from './demo-card';
import { lastOpenedDemo, rememberOpenedDemo } from './shared-transition';

vi.mock('@/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api')>();
  return { ...actual, getDemo: vi.fn() };
});

afterEach(() => {
  delete (document as unknown as Record<string, unknown>).startViewTransition;
  rememberOpenedDemo(null);
  queryClient.clear();
  vi.mocked(getDemo).mockReset();
});

/** jsdom 没有 View Transitions：补上 startViewTransition 就当浏览器支持。 */
function enableViewTransitions() {
  Object.defineProperty(document, 'startViewTransition', { value: vi.fn(), configurable: true });
}

function renderCard(over: Partial<Parameters<typeof DemoCard>[0]['demo']> = {}) {
  return render(
    <MemoryRouter>
      <DemoCard
        demo={{
          slug: 'orbital-study',
          title: '轨道习作',
          coverUrl: null,
          createdAt: '2026-06-01T00:00:00Z',
          matchedIn: 'title',
          classifications: [
            { dimension: 'genre', slug: 'vfx', label: '视觉特效' },
            { dimension: 'technique', slug: 'webgl', label: 'WebGL' },
          ],
          ...over,
        }}
      />
    </MemoryRouter>,
  );
}

const tab = () => document.querySelector('.pp-tab');
const meta = () => document.querySelector('.pp-folder-card__meta');

describe('DemoCard', () => {
  test('渲染耳签分类、单行标题与完整 title 悬停提示', () => {
    const longTitle =
      '这是一个超过一百三十个字符的超长作品标题测试样本用于验证单行省略号截断与悬停完整题名展示效果_'.repeat(
        3,
      );
    renderCard({ title: longTitle });

    expect(tab()).toHaveTextContent('视觉特效');
    const heading = screen.getByRole('heading', { level: 2 });
    expect(heading).toHaveTextContent(longTitle);
    expect(heading).toHaveAttribute('title', longTitle);
    expect(screen.getByRole('link')).toHaveAttribute('href', '/demos/orbital-study');
  });

  test('有编号时耳签写「编号 · 分类」', () => {
    renderCard({ no: 33 });
    expect(tab()).toHaveTextContent('NO.033');
    expect(tab()).toHaveTextContent('视觉特效');
  });

  test('第二行是作者 · 类型 · 评分；作者注销后回退成匿名作者', () => {
    renderCard({
      author: { username: '', displayName: '' },
      demoType: 'web',
      rating: { average: 4.866, count: 260 },
    });
    expect(meta()).toHaveTextContent('匿名作者 · 网页作品 · 4.9 分');
  });

  test('老服务端不带摘要字段时退回「日期 · 其余分类」，不显示评分', () => {
    renderCard();
    expect(meta()).toHaveTextContent('2026/6/1 · WebGL');
    expect(meta()).not.toHaveTextContent(/分$/);
  });

  test('没有分类也没有编号时耳签写「未分类」，不冒充一个分类', () => {
    renderCard({ classifications: [] });
    expect(tab()).toHaveTextContent(/^未分类$/);
  });

  test('无封面图时渲染素封面（编号 + 题名首字），有封面图时渲染图片', () => {
    const { rerender } = renderCard({ coverUrl: null, no: 412 });
    const plain = document.querySelector('.pp-folder-card__plaincover');
    expect(plain).toHaveAttribute('aria-hidden', 'true');
    expect(plain).toHaveTextContent('NO.412轨');

    rerender(
      <MemoryRouter>
        <DemoCard
          demo={{
            slug: 'orbital-study',
            title: '轨道习作',
            coverUrl: 'https://example.com/cover.png',
            createdAt: '2026-06-01T00:00:00Z',
            matchedIn: 'description',
          }}
        />
      </MemoryRouter>,
    );
    expect(document.querySelector('.pp-folder-card__plaincover')).toBeNull();
    expect(document.querySelector('.pp-folder-card__art img')).toHaveAttribute(
      'src',
      'https://example.com/cover.png',
    );
    expect(screen.getByText('简介命中')).toBeInTheDocument();
  });

  test('点击后先等详情就绪：纸签改口「正在打开…」、标明 busy，夹体挂上共享名', async () => {
    enableViewTransitions();
    let resolve!: (value: never) => void;
    vi.mocked(getDemo).mockReturnValue(
      new Promise<never>((done) => {
        resolve = done;
      }),
    );
    renderCard();
    const link = screen.getByRole('link');
    fireEvent.click(link);

    expect(link).toHaveAttribute('aria-busy', 'true');
    expect(link).toHaveAttribute('data-pending');
    expect(link).toHaveAttribute('data-vt-shared');
    expect(document.querySelector('.pp-folder-card__body')).toHaveStyle({
      viewTransitionName: 'demo-folder',
    });
    expect(document.querySelector('.pp-folder-card__callout')).toHaveTextContent('正在打开…');
    expect(getDemo).toHaveBeenCalledWith('orbital-study');
    expect(lastOpenedDemo()).toBe('orbital-study');

    await act(async () => {
      resolve({ status: 200, data: { slug: 'orbital-study' } } as never);
    });
    // 导航已发出：pending 态收掉；共享名留到过场结束再摘
    await waitFor(() => expect(link).not.toHaveAttribute('data-pending'));
    expect(document.querySelector('.pp-folder-card__body')).toHaveStyle({
      viewTransitionName: 'demo-folder',
    });
  });

  test('浏览器不支持过场时点击不做任何拦截，卡片也没有 pending 态', () => {
    renderCard();
    const link = screen.getByRole('link');
    fireEvent.click(link);

    expect(link).not.toHaveAttribute('data-pending');
    expect(getDemo).not.toHaveBeenCalled();
  });
});

describe('卡片摘要的纯函数', () => {
  test('档案编号：三位补零；缺失、非整数、非正数一律没有编号', () => {
    expect(formatArchiveNo(33)).toBe('NO.033');
    expect(formatArchiveNo(4120)).toBe('NO.4120');
    expect(formatArchiveNo(undefined)).toBeNull();
    expect(formatArchiveNo(Number.NaN)).toBeNull();
    expect(formatArchiveNo(0)).toBeNull();
  });

  test('作者显示名：昵称优先于用户名，都没有才是匿名作者', () => {
    expect(authorLabel(undefined)).toBe('');
    expect(authorLabel({ username: 'lin', displayName: '林川' })).toBe('林川');
    expect(authorLabel({ username: 'lin', displayName: '' })).toBe('lin');
    expect(authorLabel({ username: '', displayName: '' })).toBe('匿名作者');
  });

  test('摘要行逐项省略：没评分就不出现评分，类型目录外的新类型显示原码', () => {
    expect(
      cardMetaParts({
        createdAt: '2026-06-01T00:00:00Z',
        author: { username: 'lin', displayName: '' },
        demoType: 'h5',
      }),
    ).toEqual(['lin', 'h5']);
  });

  test('一项摘要都没有时退回日期，不返回空行', () => {
    expect(
      cardMetaParts({ createdAt: '2026-06-01T00:00:00Z', rating: { average: 0, count: 0 } }),
    ).toEqual(['2026/6/1']);
  });

  test('题名首字按码点取，不会切半个表情', () => {
    expect(titleGlyph('轨道习作')).toBe('轨');
    expect(titleGlyph('🚀 satellite')).toBe('🚀');
    expect(titleGlyph(null)).toBe('档');
    expect(titleGlyph('   ')).toBe('档');
  });
});

describe('分类色带', () => {
  test('维度 → --band：三个分类维度各对一个色相，其余与未分类不配色带', () => {
    expect(bandStyle('genre')).toEqual({ '--band': 'var(--band-genre)' });
    expect(bandStyle('technique')).toEqual({ '--band': 'var(--band-technique)' });
    expect(bandStyle('subject')).toEqual({ '--band': 'var(--band-subject)' });
    expect(bandStyle('model')).toBeUndefined();
    expect(bandStyle(undefined)).toBeUndefined();
  });

  test('主分类的色带取第一个分类的维度', () => {
    expect(primaryBand([{ dimension: 'technique', slug: 'svg', label: 'SVG' }])).toEqual({
      '--band': 'var(--band-technique)',
    });
    expect(primaryBand([])).toBeUndefined();
    expect(primaryBand(undefined)).toBeUndefined();
  });

  test('圆点跟维度取色，对辅助技术隐藏；未分类或维度不在色带表里时不画', () => {
    const { container, rerender } = render(<BandDot dimension="genre" />);
    const dot = container.querySelector('.pp-band-dot') as HTMLElement;
    expect(dot).toHaveAttribute('aria-hidden', 'true');
    expect(dot.style.getPropertyValue('--band')).toBe('var(--band-genre)');

    rerender(<BandDot dimension="model" />);
    expect(container.querySelector('.pp-band-dot')).toBeNull();
  });

  test('作品卡把主分类的色带挂在卡上；没有分类时不挂', () => {
    const base = {
      slug: 'band-demo',
      title: '色带',
      coverUrl: null,
      createdAt: '2026-06-01T00:00:00Z',
      matchedIn: 'title' as const,
    };
    const { container, rerender } = render(
      <MemoryRouter>
        <DemoCard
          demo={{ ...base, classifications: [{ dimension: 'subject', slug: 'ai', label: 'AI' }] }}
        />
      </MemoryRouter>,
    );
    expect((container.firstElementChild as HTMLElement).style.getPropertyValue('--band')).toBe(
      'var(--band-subject)',
    );
    rerender(
      <MemoryRouter>
        <DemoCard demo={base} />
      </MemoryRouter>,
    );
    expect((container.firstElementChild as HTMLElement).style.getPropertyValue('--band')).toBe('');
  });
});

describe('PP 彩虹折射跟指针', () => {
  async function withHoverMedia(matches: boolean, run: () => Promise<void> | void) {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches,
      media: query,
    })) as typeof window.matchMedia;
    try {
      await run();
    } finally {
      window.matchMedia = original;
    }
  }

  function fakeRect(el: HTMLElement) {
    // DOMRect 的属性全是只读 getter，量出来的位置只能用一个普通对象冒充
    return vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
      left: 100,
      top: 0,
      right: 300,
      bottom: 100,
      width: 200,
      height: 100,
      x: 100,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
  }

  test('位置只在进入时量一次；移动时按横向位置写 --irid；离开后复位', async () => {
    await withHoverMedia(true, async () => {
      const { container } = renderCard();
      const card = container.firstElementChild as HTMLElement;
      const rectSpy = fakeRect(card);

      fireEvent.pointerEnter(card);
      expect(rectSpy).toHaveBeenCalledTimes(1);

      // 同一帧里连着移动两次：只写最后一次
      fireEvent.pointerMove(card, { clientX: 300 });
      fireEvent.pointerMove(card, { clientX: 100 });
      await waitFor(() => expect(card.style.getPropertyValue('--irid')).toBe('-24.0deg'));
      fireEvent.pointerMove(card, { clientX: 250 });
      await waitFor(() => expect(card.style.getPropertyValue('--irid')).toBe('12.0deg'));
      // pointermove 里从不量位置（动效词典 D.5 红线）
      expect(rectSpy).toHaveBeenCalledTimes(1);

      fireEvent.pointerLeave(card);
      expect(card.style.getPropertyValue('--irid')).toBe('');
    });
  });

  test('没进入过卡片就移动：不量位置，也不写', async () => {
    await withHoverMedia(true, async () => {
      const { container } = renderCard();
      const card = container.firstElementChild as HTMLElement;
      const rectSpy = fakeRect(card);

      fireEvent.pointerMove(card, { clientX: 300 });
      expect(rectSpy).not.toHaveBeenCalled();
      expect(card.style.getPropertyValue('--irid')).toBe('');
    });
  });

  test('不能悬停或要求减少动态效果时，折射层不跟指针', async () => {
    await withHoverMedia(false, async () => {
      const { container } = renderCard();
      const card = container.firstElementChild as HTMLElement;
      const rectSpy = fakeRect(card);

      fireEvent.pointerEnter(card);
      fireEvent.pointerMove(card, { clientX: 300 });
      expect(rectSpy).not.toHaveBeenCalled();
      expect(card.style.getPropertyValue('--irid')).toBe('');
    });
  });
});

test('外链封面加载失败时回退到素封面，不留破图', () => {
  const { container } = renderCard({
    title: '星轨',
    coverUrl: 'https://cdn.example/broken.png',
    no: 12,
  });
  const img = container.querySelector('img');
  expect(img).not.toBeNull();
  fireEvent.error(img!);
  expect(container.querySelector('img')).toBeNull();
  expect(container.querySelector('.pp-folder-card__plaincover')).not.toBeNull();
  expect(container.querySelector('.pp-folder-card__plaincover-glyph')?.textContent).toBe('星');
});
