import { useLayoutEffect, useState, type MouseEvent, type RefObject } from 'react';
import { useNavigate, type NavigateFunction } from 'react-router';
import { queryClient } from '@/lib/query-client';
import { demoDetailOptions } from './demo-detail-query';
import {
  claimSharedDemo,
  lastOpenedDemo,
  rememberOpenedDemo,
  releaseSharedDemo,
  supportsViewTransitions,
} from './shared-transition';

/** 等详情就绪的上限：网络再差也不能让一次点击悬着不走，到点照常跳转（过场退化为整层淡入淡出）。 */
const OPEN_WAIT_MS = 1500;
/** 过场最长 480ms；之后摘掉共享名，卡片恢复普通的悬停行为。 */
const RELEASE_DELAY_MS = 1000;

/** 这次点击会不会留在当前标签页里导航：新标签页 / 新窗口的点击交给浏览器，不做过场。 */
function staysInThisTab(event: MouseEvent<HTMLAnchorElement>): boolean {
  if (event.defaultPrevented || event.button !== 0) return false;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
  return event.currentTarget.target !== '_blank';
}

/**
 * 先把详情备好再导航。
 *
 * 过场抓的是导航那一刻的新页面：数据还没回来时页面上只有骨架屏，卡片没有可以形变过去的外框。
 * 悬停 / 聚焦时的预取让多数点击不必等；等不到也不拦着，1.5 秒后照常跳转。
 */
async function openWhenReady(to: string, slug: string, navigate: NavigateFunction): Promise<void> {
  await Promise.race([
    queryClient.ensureQueryData(demoDetailOptions(slug)).catch(() => undefined),
    new Promise<void>((resolve) => window.setTimeout(resolve, OPEN_WAIT_MS)),
  ]);
  navigate(to, { viewTransition: true });
}

export interface OpenDemoHandlers {
  onClick: (event: MouseEvent<HTMLAnchorElement>) => void;
  onPointerEnter: () => void;
  onFocus: () => void;
  /** 正在等详情就绪：给卡片一个「已经收到点击」的反馈。 */
  pending: boolean;
}

export interface SharedDemoRefs {
  /** 过场期间带 view-transition-name 的元素（作品卡是它的夹体）。 */
  named: RefObject<HTMLElement | null>;
  /** 被打上 data-vt-shared 标记的链接，样式据此让快照取静止态。 */
  marked?: RefObject<HTMLElement | null>;
}

/**
 * 打开一件作品的链接行为：作品卡与相关作品行共用。
 *
 * 传了 `shared` 的是作品卡：被点的那一张与详情页的运行台外框共用一个名字（M-02「翻开」），
 * 从详情退回列表时也由它把外框接回去。不传就是普通的带过场跳转（整层淡入淡出）。
 * 不支持 View Transitions 的环境（含测试）什么都不拦，<Link> 照常同步跳转。
 */
export function useOpenDemo(slug: string, to: string, shared?: SharedDemoRefs): OpenDemoHandlers {
  const navigate = useNavigate();
  const [pending, setPending] = useState(false);

  useLayoutEffect(() => {
    const named = shared?.named.current ?? null;
    // 回程：最近打开的那件作品的卡认领共享名，运行台外框缩回它身上
    if (named && supportsViewTransitions() && lastOpenedDemo() === slug) {
      claimSharedDemo(named, shared?.marked?.current ?? null);
    }
    const timer = window.setTimeout(() => releaseSharedDemo(named), RELEASE_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      releaseSharedDemo(named);
    };
  }, [slug, shared]);

  const warm = () => {
    if (supportsViewTransitions()) void queryClient.prefetchQuery(demoDetailOptions(slug));
  };

  return {
    onClick: (event) => {
      if (!supportsViewTransitions() || !staysInThisTab(event)) return;
      event.preventDefault();
      rememberOpenedDemo(slug);
      if (shared) claimSharedDemo(shared.named.current, shared.marked?.current ?? null);
      setPending(true);
      void openWhenReady(to, slug, navigate).finally(() => setPending(false));
    },
    onPointerEnter: warm,
    onFocus: warm,
    pending,
  };
}
