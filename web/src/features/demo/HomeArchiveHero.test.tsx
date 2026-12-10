import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { useArchiveStack, type ArchiveEntry } from './HomeArchiveHero';

function entry(id: string): ArchiveEntry {
  return {
    id,
    code: `CAT · ${id}`,
    label: id,
    dimensionLabel: '形态',
    count: 1,
    href: `/demos?genre=${id}`,
    folderItem: { id, code: id, kicker: id, title: id },
  };
}

const entries = ['all', 'game', 'sim', 'vfx'].map(entry);
const single = [entry('all')];

/** 换夹的几个节点排到升位结束后（settle）才算完；一次推进足够走完整段。 */
function settle() {
  vi.advanceTimersByTime(1200);
}

describe('useArchiveStack', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test('不自动轮播：放着不动，队首一直是第一件', () => {
    const { result } = renderHook(() => useArchiveStack(entries));

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(result.current.activeId).toBe('all');
  });

  test('前后翻件沿着可切换的分类循环，越过两端时绕回去', () => {
    const { result } = renderHook(() => useArchiveStack(entries));

    act(() => {
      result.current.step(1);
      settle();
    });
    expect(result.current.activeId).toBe('game');

    act(() => {
      result.current.step(-1);
      settle();
    });
    expect(result.current.activeId).toBe('all');

    act(() => {
      result.current.step(-1);
      settle();
    });
    expect(result.current.activeId).toBe('vfx');

    act(() => {
      result.current.step(1);
      settle();
    });
    expect(result.current.activeId).toBe('all');
  });

  test('切换途中的连点不丢：落到最后一次', () => {
    const { result } = renderHook(() => useArchiveStack(entries));

    act(() => {
      result.current.step(1);
      result.current.step(1);
      settle();
    });
    expect(result.current.activeId).toBe('sim');
  });

  test('只有一个分类时没有可翻的', () => {
    const { result } = renderHook(() => useArchiveStack(single));

    act(() => {
      result.current.step(1);
      settle();
    });
    expect(result.current.activeId).toBe('all');
  });

  // 回归：同步队列的副作用曾无条件产出新对象，传入的 entries 每次渲染都是新数组时
  // 会和它来回触发、停不下来（首页靠 useMemo 稳定了引用才没暴露）。
  test('分类清单每次渲染都是新数组、内容没变时，不会来回重渲染停不下来', () => {
    const { result } = renderHook(() => useArchiveStack(['all', 'game', 'sim', 'vfx'].map(entry)));

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(result.current.activeId).toBe('all');
  });
});
