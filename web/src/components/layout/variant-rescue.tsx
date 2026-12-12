import { useEffect, useState } from 'react';
import { useLocation } from 'react-router';
import { Button } from '@/components/ui';
import { dismissFallbackVariant, readFallbackVariant } from '@/lib/variant-fallback';

/**
 * 变种下线后的自救界面：一条可关闭的回退提示 + 一个切回默认版的入口。
 *
 * 两个组件都挂在外壳上（`AppShell` 与认证壳），所以外壳覆盖到的每一页都有出口；
 * 第二套前端复用它，就自动满足「每套前端页脚都有切回默认版入口」。
 */

/**
 * 边缘生成的稳定别名：页面不写死当前 default，换默认只改 `frontends.json`。
 * 用 `<a>` 而不是路由 `<Link>`——它是服务端端点（写 cookie 后 302），不是 SPA 路由。
 */
const SWITCH_PATH = '/_frontend/default';

function switchHref(next: string): string {
  return `${SWITCH_PATH}?next=${encodeURIComponent(next)}`;
}

/** 页脚出口。目标页取路由的当前位置（`useLocation`），不是开页时的 `window.location`。 */
export function SwitchToDefaultLink({ className = 'underline' }: { className?: string }) {
  const location = useLocation();
  return (
    <a className={className} href={switchHref(location.pathname + location.search)}>
      切回默认版
    </a>
  );
}

/**
 * 回退提示：只在边缘写下回执的那次加载里出现。
 *
 * 默认版自己的正常访问没有这条 cookie，所以不会凭空冒出来。回执的读取与删除由
 * `readFallbackVariant` 在模块里缓存一次，所以登录前后换外壳（本组件重挂）提示仍在，
 * 直到用户点「关闭」或刷新页面。
 */
export function VariantFallbackNotice() {
  const location = useLocation();
  const [variant, setVariant] = useState<string | null>(null);

  useEffect(() => {
    // 重跑无害：模块缓存已经存住了这一次加载的回执。
    setVariant(readFallbackVariant());
  }, []);

  if (variant === null) return null;

  return (
    <div role="status" className="border-b border-amber-200 bg-amber-50 text-amber-900">
      <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2 text-sm sm:px-6 lg:px-8">
        <p className="min-w-0 flex-1">你选择的「{variant}」前端已下线，现在展示默认版。</p>
        <a className="underline" href={switchHref(location.pathname + location.search)}>
          切回默认版
        </a>
        <Button
          type="button"
          onClick={() => {
            dismissFallbackVariant();
            setVariant(null);
          }}
        >
          关闭
        </Button>
      </div>
    </div>
  );
}
