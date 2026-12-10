import { Link, Outlet } from 'react-router';
import { DeskBackdrop } from '@/components/desk-backdrop';
import { SwitchToDefaultLink, VariantFallbackNotice } from '@/components/layout/variant-rescue';
import { Icon } from '@/components/ui';
import { RouteTitle } from './RouteTitle';

/**
 * 认证壳：登录 / 注册 / 验证邮箱 / 重置密码。
 *
 * 这四页不套主导航：用户还没登录，给他一排可能去不了的入口只会制造
 * 一次无意义的跳转。保留品牌与“回作品库”一条退路。
 */
export function AUTH() {
  return (
    <div className="pp-shell flex min-h-screen flex-col">
      <VariantFallbackNotice />
      <RouteTitle />
      <DeskBackdrop variant="auth" />
      <header className="pp-topbar-wrap">
        <div className="pp-topbar">
          <div className="pp-topbar__group">
            <div className="pp-pill">
              <Link to="/" className="pp-brand">
                <span className="pp-brand__mark" aria-hidden="true">
                  <Icon name="logo" size={15} />
                </span>
                <span>DeepDemos 展示</span>
              </Link>
            </div>
          </div>

          <div className="pp-topbar__group">
            <Link className="pp-pill pp-pill--link" to="/demos">
              回作品库
            </Link>
          </div>
        </div>
      </header>
      <main id="main" className="pp-auth-stage relative z-[1] flex-1">
        <div className="pp-auth-card-frame mx-auto w-full max-w-[440px] px-4 py-8">
          <div className="pp-auth-card-ear pp-ear pp-ear--start" aria-hidden="true">
            <span className="pp-mono text-[12px] tracking-[0.08em]">PASS</span>
            <span className="opacity-45">·</span>
            <span>档案室通行签</span>
          </div>
          <div className="pp-auth-card-surface">
            <Outlet />
          </div>
        </div>
      </main>
      <footer className="pp-site-footer">
        <div className="pp-site-footer__inner">
          <span className="mr-auto text-[var(--ink-4)]">DeepDemos 展示</span>
          <Link to="/community-guidelines">社区规范</Link>
          <SwitchToDefaultLink />
        </div>
      </footer>
    </div>
  );
}
