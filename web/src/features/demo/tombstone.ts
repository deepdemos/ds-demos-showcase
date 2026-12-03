import type { DemoDetail } from '@/api';

// 墓碑保留原作品标题，按生命周期识别下架和移除。
export function isTombstone(demo: Pick<DemoDetail, 'lifecycleState'>): boolean {
  return demo.lifecycleState === 'archived' || demo.lifecycleState === 'removed';
}
