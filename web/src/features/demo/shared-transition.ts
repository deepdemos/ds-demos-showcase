/**
 * M-02「翻开」的共享元素：被点的那张作品卡 → 详情页的运行台外框。
 *
 * 命名规则（与原型 Phase F 一致，那版是用户看过的）：
 * - 名字给**整件**（夹体 + 徽章 / 外框 + 视窗），只给夹体轮廓的话，视窗会被截进整层快照，
 *   看上去是两个框叠着；
 * - 同一时刻全站只能有一个 `demo-folder`：列表里 20 张卡各起一个名字虽然合法，
 *   但每次过场都要为它们各截一张图。所以只在过场真正发生时给**参与的那一个**命名，
 *   其余时候没有任何元素带名字；
 * - 详情 → 详情、详情 → 列表两种回程也走这里：离开详情时新页面上对应的卡先认领，
 *   旧的外框随之摘名。
 */

const SHARED_NAME = 'demo-folder';
/** 挂着共享名的链接带这个标记：快照取静止态的样式、事后的清理都认它。 */
const MARK_ATTR = 'data-vt-shared';

interface SharedClaim {
  /** 真正带 view-transition-name 的元素。 */
  named: HTMLElement;
  /** 被打标记的元素（卡片链接），样式据此让快照取静止态。 */
  marked?: HTMLElement | null;
}

const claimed: SharedClaim[] = [];

/**
 * 支持 View Transitions、且用户没有要求减少动态效果时才做过场。
 * 位移与形变在 prefers-reduced-motion 下关闭（动效词典 D.6）。
 */
export function supportsViewTransitions(): boolean {
  if (typeof document === 'undefined' || typeof document.startViewTransition !== 'function') {
    return false;
  }
  return (
    typeof window === 'undefined' ||
    typeof window.matchMedia !== 'function' ||
    !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function releaseClaim(claim: SharedClaim) {
  claim.named.style.viewTransitionName = '';
  claim.marked?.removeAttribute(MARK_ATTR);
}

/** 给元素挂上共享名；之前挂着名字的一律先摘掉，否则浏览器会放弃整段过场。 */
export function claimSharedDemo(named: HTMLElement | null, marked?: HTMLElement | null): void {
  if (!named || !supportsViewTransitions()) return;
  claimed.splice(0).forEach(releaseClaim);
  named.style.viewTransitionName = SHARED_NAME;
  marked?.setAttribute(MARK_ATTR, '');
  claimed.push({ named, marked });
}

export function releaseSharedDemo(named: HTMLElement | null): void {
  const index = claimed.findIndex((claim) => claim.named === named);
  if (index < 0) return;
  releaseClaim(claimed.splice(index, 1)[0]);
}

let lastOpenedSlug: string | null = null;

/** 记下最近打开的作品：从详情退回列表时，是它的卡把外框接回去。传 null 清掉。 */
export function rememberOpenedDemo(slug: string | null): void {
  lastOpenedSlug = slug;
}

export function lastOpenedDemo(): string | null {
  return lastOpenedSlug;
}
