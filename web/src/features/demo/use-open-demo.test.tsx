import { useRef } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { getDemo, type DemoDetail } from '@/api';
import { queryClient } from '@/lib/query-client';
import { lastOpenedDemo, rememberOpenedDemo } from './shared-transition';
import { useOpenDemo } from './use-open-demo';

vi.mock('@/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api')>();
  return { ...actual, getDemo: vi.fn() };
});

const SLUG = 'orbital-study';
const NAME = 'demo-folder';
const detail = { slug: SLUG, title: '轨道习作' } as unknown as DemoDetail;

/** jsdom 没有 View Transitions：补上 startViewTransition 就当浏览器支持。 */
function setViewTransitions(enabled: boolean) {
  const doc = document as unknown as Record<string, unknown>;
  if (enabled) doc.startViewTransition = vi.fn();
  else delete doc.startViewTransition;
}

/** 最小化的一张「卡」：链接带夹体，接线方式与 DemoCard 一致。 */
function OpenLink({ slug = SLUG, target }: { slug?: string; target?: string }) {
  const named = useRef<HTMLDivElement>(null);
  const marked = useRef<HTMLAnchorElement>(null);
  const open = useOpenDemo(slug, '/demos/' + slug, { named, marked });
  return (
    <Link
      ref={marked}
      to={'/demos/' + slug}
      target={target}
      onClick={open.onClick}
      onPointerEnter={open.onPointerEnter}
      onFocus={open.onFocus}
      data-pending={open.pending ? '' : undefined}
    >
      <div ref={named}>卡片</div>
    </Link>
  );
}

function renderApp(props: { slug?: string; target?: string } = {}) {
  return render(
    <MemoryRouter initialEntries={['/demos']}>
      <Routes>
        <Route path="/demos" element={<OpenLink {...props} />} />
        <Route path="/demos/:slug" element={<p>详情已到达</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const body = () => screen.getByRole('link').firstElementChild as HTMLElement;

beforeEach(() => {
  rememberOpenedDemo(null);
});

afterEach(() => {
  setViewTransitions(false);
  vi.useRealTimers();
  queryClient.clear();
  vi.mocked(getDemo).mockReset();
});

describe('useOpenDemo', () => {
  test('浏览器不支持过场：<Link> 照常跳转，不拦点击、不预先取详情', async () => {
    renderApp();
    fireEvent.click(screen.getByRole('link'));

    expect(await screen.findByText('详情已到达')).toBeInTheDocument();
    expect(getDemo).not.toHaveBeenCalled();
  });

  test('点击后先把详情备好再导航：数据没回来之前停在原地，卡片处于 pending', async () => {
    setViewTransitions(true);
    const request = deferred<never>();
    vi.mocked(getDemo).mockReturnValue(request.promise);
    renderApp();
    const link = screen.getByRole('link');
    fireEvent.click(link);

    expect(link).toHaveAttribute('data-pending');
    expect(body().style.viewTransitionName).toBe(NAME);
    expect(link).toHaveAttribute('data-vt-shared');
    expect(screen.queryByText('详情已到达')).toBeNull();
    expect(getDemo).toHaveBeenCalledWith(SLUG);

    await act(async () => {
      request.resolve({ status: 200, data: detail } as never);
    });
    expect(await screen.findByText('详情已到达')).toBeInTheDocument();
    expect(lastOpenedDemo()).toBe(SLUG);
  });

  test('数据迟迟不回也不把点击悬死：1.5 秒到点照常跳转', async () => {
    vi.useFakeTimers();
    setViewTransitions(true);
    vi.mocked(getDemo).mockReturnValue(new Promise(() => {}));
    renderApp();
    fireEvent.click(screen.getByRole('link'));

    expect(screen.queryByText('详情已到达')).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(screen.getByText('详情已到达')).toBeInTheDocument();
  });

  test('详情取数失败同样照常跳转，由详情页自己报错；不拖到 1.5 秒的上限', async () => {
    vi.useFakeTimers();
    setViewTransitions(true);
    vi.mocked(getDemo).mockRejectedValue(new Error('网络断了'));
    renderApp();
    fireEvent.click(screen.getByRole('link'));

    // 第一次失败后查询库会隔 1 秒重试一次；重试也失败就导航，这时还没到上限
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1100);
    });
    expect(screen.getByText('详情已到达')).toBeInTheDocument();
  });

  test('带修饰键、中键、新标签页的点击交给浏览器，不拦、不过场', () => {
    setViewTransitions(true);
    const { unmount } = renderApp();
    const modified = screen.getByRole('link');
    fireEvent.click(modified, { ctrlKey: true });
    fireEvent.click(modified, { button: 1 });
    expect(modified).not.toHaveAttribute('data-pending');
    expect(body().style.viewTransitionName).toBe('');
    unmount();

    renderApp({ target: '_blank' });
    const blank = screen.getByRole('link');
    fireEvent.click(blank);
    expect(blank).not.toHaveAttribute('data-pending');
    expect(getDemo).not.toHaveBeenCalled();
  });

  test('悬停时预先取详情，正式点击就不必等', async () => {
    setViewTransitions(true);
    vi.mocked(getDemo).mockResolvedValue({ status: 200, data: detail } as never);
    renderApp();
    fireEvent.pointerOver(screen.getByRole('link'));

    await waitFor(() =>
      expect(queryClient.getQueryData(['demo', SLUG])).toEqual({ kind: 'ok', demo: detail }),
    );
  });

  test('键盘聚焦同样预取', async () => {
    setViewTransitions(true);
    vi.mocked(getDemo).mockResolvedValue({ status: 200, data: detail } as never);
    renderApp();
    fireEvent.focus(screen.getByRole('link'));

    await waitFor(() =>
      expect(queryClient.getQueryData(['demo', SLUG])).toEqual({ kind: 'ok', demo: detail }),
    );
  });

  test('从详情退回来：最近打开的那件作品的卡先认领共享名，过场结束后摘掉', async () => {
    vi.useFakeTimers();
    setViewTransitions(true);
    rememberOpenedDemo(SLUG);
    renderApp();

    expect(body().style.viewTransitionName).toBe(NAME);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(body().style.viewTransitionName).toBe('');
  });

  test('不是最近打开的那件作品的卡不认领，同一时刻只留一个共享名', () => {
    setViewTransitions(true);
    rememberOpenedDemo('another-demo');
    renderApp();

    expect(body().style.viewTransitionName).toBe('');
  });
});
