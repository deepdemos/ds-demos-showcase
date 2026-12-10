import { getDemo, type DemoDetail } from '@/api';

export type DemoLoaded = { kind: 'ok'; demo: DemoDetail } | { kind: 'missing' };

/** 404 不抛：由页面渲染「作品不存在」；其余状态码才是加载失败。 */
export async function fetchDemoDetail(slug: string): Promise<DemoLoaded> {
  const response = await getDemo(slug);
  if (response.status === 200) return { kind: 'ok', demo: response.data };
  if (response.status === 404) return { kind: 'missing' };
  throw new Error(`作品加载失败（HTTP ${response.status}）`);
}

/** 详情页与「点开作品卡前的预取」共用同一份查询定义：键与取数只写一处，缓存才对得上。 */
export function demoDetailOptions(slug: string) {
  return {
    queryKey: ['demo', slug] as const,
    queryFn: () => fetchDemoDetail(slug),
    enabled: slug.length > 0,
  };
}
