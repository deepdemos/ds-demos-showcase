import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  claimSharedDemo,
  lastOpenedDemo,
  rememberOpenedDemo,
  releaseSharedDemo,
  supportsViewTransitions,
} from './shared-transition';

const NAME = 'demo-folder';

/** jsdom 没有 View Transitions：测试里按需补上 / 摘掉 startViewTransition 来模拟两种环境。 */
function setViewTransitions(enabled: boolean) {
  const doc = document as unknown as Record<string, unknown>;
  if (enabled) doc.startViewTransition = vi.fn();
  else delete doc.startViewTransition;
}

function setReducedMotion(reduced: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({ matches: reduced && query.includes('prefers-reduced-motion') }),
  });
}

function el() {
  const node = document.createElement('div');
  document.body.append(node);
  return node;
}

afterEach(() => {
  setViewTransitions(false);
  setReducedMotion(false);
});

describe('supportsViewTransitions', () => {
  test('浏览器不支持就不做过场', () => {
    setViewTransitions(false);
    expect(supportsViewTransitions()).toBe(false);
  });

  test('用户要求减少动态效果时不做过场', () => {
    setViewTransitions(true);
    setReducedMotion(true);
    expect(supportsViewTransitions()).toBe(false);
  });

  test('支持且没有减少动态效果才做过场', () => {
    setViewTransitions(true);
    expect(supportsViewTransitions()).toBe(true);
  });
});

describe('共享名的认领与摘除', () => {
  beforeEach(() => setViewTransitions(true));

  test('认领后元素带共享名、链接带标记；摘除后两处都清干净', () => {
    const named = el();
    const marked = el();
    claimSharedDemo(named, marked);

    expect(named.style.viewTransitionName).toBe(NAME);
    expect(marked).toHaveAttribute('data-vt-shared');

    releaseSharedDemo(named);
    expect(named.style.viewTransitionName).toBe('');
    expect(marked).not.toHaveAttribute('data-vt-shared');
  });

  test('同一时刻只能有一个 demo-folder：认领新的会先摘掉旧的，否则浏览器放弃整段过场', () => {
    const first = el();
    const firstMarked = el();
    const second = el();
    claimSharedDemo(first, firstMarked);
    claimSharedDemo(second);

    expect(first.style.viewTransitionName).toBe('');
    expect(firstMarked).not.toHaveAttribute('data-vt-shared');
    expect(second.style.viewTransitionName).toBe(NAME);
  });

  test('对没认领过的元素调摘除不会有副作用', () => {
    const claimed = el();
    const stranger = el();
    claimSharedDemo(claimed);
    releaseSharedDemo(stranger);

    expect(claimed.style.viewTransitionName).toBe(NAME);
  });

  test('不支持过场时不认领，元素保持原样', () => {
    setViewTransitions(false);
    const named = el();
    const marked = el();
    claimSharedDemo(named, marked);

    expect(named.style.viewTransitionName).toBe('');
    expect(marked).not.toHaveAttribute('data-vt-shared');
  });
});

describe('最近打开的作品', () => {
  test('没打开过是 null；记下之后能读回；传 null 清掉', () => {
    rememberOpenedDemo(null);
    expect(lastOpenedDemo()).toBeNull();
    rememberOpenedDemo('orbital-study');
    expect(lastOpenedDemo()).toBe('orbital-study');
    rememberOpenedDemo(null);
    expect(lastOpenedDemo()).toBeNull();
  });
});
