import {
  abortSpeculativeCassette,
  canAutoLoadExploreMedia,
  preloadArchiveShowcase,
  type ArchivePreloadPriority,
} from '@/components/ui/archive-showcase';

/** 统一守卫：后台页签、弱网、省流或离线时不发起探索投机预加载；无 Network Information API 时保留 onLine/hidden 降级。 */
export function canPreloadExplore(): boolean {
  return canAutoLoadExploreMedia();
}

let pending: Promise<void> | undefined;
let completed = false;

/**
 * 首页探索入口的明确进入意图（悬停、聚焦、按下、激活）触发一次预加载。
 * 并发与重复意图复用进行中任务，成功后不再触发；失败不锁死，后续意图会重试。
 * 后台页签、省流、离线与弱网直接跳过且不消耗意图，条件恢复后的再次意图仍可触发。
 */
export function requestExplorePreload(
  priority: ArchivePreloadPriority = 'low',
): Promise<void> | undefined {
  if (!canPreloadExplore()) {
    abortSpeculativeCassette();
    pending = undefined;
    return undefined;
  }
  if (completed) return undefined;
  if (pending) return pending;
  const request = preloadArchiveShowcase(priority)
    .then((result) => {
      completed = result.moduleLoaded && result.cassetteLoaded;
    })
    .catch(() => {
      completed = false;
    })
    .finally(() => {
      if (pending === request) pending = undefined;
    });
  pending = request;
  return request;
}

/**
 * 直达探索页：正常可见、在线、非省流时立即以高优先级并行预加载探索模块与默认模型；
 * 守卫受限时跳过投机性并行预加载但不阻断 ExplorePage 列表/页面渲染（场景挂载与重试另行受守卫约束）。
 * 预加载以非投机方式接管共享模型任务并清除首页投机预加载的 20 秒超时。
 */
export function preloadExplorePage(): void {
  if (!canPreloadExplore()) {
    abortSpeculativeCassette();
    return;
  }
  void Promise.resolve(preloadArchiveShowcase('high', { speculative: false })).catch(
    () => undefined,
  );
}
