import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, Outlet, matchPath, useLocation, useNavigate } from 'react-router';
import { getUnreadNotificationCount } from '@/api';
import { DeskBackdrop } from '@/components/desk-backdrop';
import { SwitchToDefaultLink, VariantFallbackNotice } from '@/components/layout/variant-rescue';
import { Button, Icon, Input, Menu, NavList, type MenuItem } from '@/components/ui';
import { useAuth } from '@/features/auth/AuthContext';
import { requestExplorePreload } from '@/features/explore/preload';
import { primaryNav, userNav } from './navigation';
import { RouteTitle } from './RouteTitle';
import { pages, type PageEntry } from './routes';

/**
 * 站点外壳：悬浮胶囊顶栏（品牌 + 一级导航 + 搜索 + 用户区）+ 标本台底纹 + 页脚。
 */
export function AppShell({ entries = pages }: { entries?: readonly PageEntry[] } = {}) {
  const { me, isLoading, signOut } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const fullChrome = entries.some(
    (page) =>
      page.chrome === 'full' && matchPath({ path: page.path, end: true }, location.pathname),
  );
  const [mobileOpen, setMobileOpen] = useState(false);
  const [searchDraft, setSearchDraft] = useState('');

  const unread = useQuery({
    queryKey: ['notifications', 'unread'],
    queryFn: async () => {
      const response = await getUnreadNotificationCount();
      if (response.status !== 200) throw new Error('未读数加载失败');
      return response.data.count;
    },
    enabled: me !== null,
    refetchInterval: 60_000,
  });

  const primary = primaryNav(me);
  const user = userNav(me).map((item) =>
    item.id === 'notifications' && unread.data ? { ...item, badge: unread.data } : item,
  );

  useEffect(() => {
    setMobileOpen(false);
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
  }, [location.pathname]);

  useEffect(() => {
    const view =
      location.pathname === '/'
        ? 'home'
        : location.pathname === '/demos'
          ? 'demos'
          : location.pathname === '/explore'
            ? 'explore'
            : null;
    if (view) {
      document.body.setAttribute('data-view', view);
    } else {
      document.body.removeAttribute('data-view');
    }
    return () => {
      document.body.removeAttribute('data-view');
    };
  }, [location.pathname]);

  useEffect(() => {
    if (!mobileOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [mobileOpen]);

  const current = location.pathname + location.search;
  const loginTo = '/login?return_to=' + encodeURIComponent(current);
  const isHome = location.pathname === '/';
  const onExploreIntent = (event: React.SyntheticEvent<HTMLElement>) => {
    const target = event.target;
    if (target instanceof Element && target.closest('a')?.getAttribute('href') === '/explore') {
      void requestExplorePreload('low');
    }
  };
  const showGridBg =
    location.pathname === '/demos' ||
    location.pathname === '/explore' ||
    location.pathname === '/search' ||
    location.pathname.startsWith('/classifications/');

  function submitSearch(event: React.FormEvent) {
    event.preventDefault();
    const q = searchDraft.trim();
    navigate(q === '' ? '/search' : '/search?q=' + encodeURIComponent(q));
    setMobileOpen(false);
  }

  const menuItems: MenuItem[] = [
    ...user.map((item) => ({ id: item.id, label: item.label, to: item.to, badge: item.badge })),
    {
      id: 'logout',
      label: '登出',
      danger: true,
      onSelect: () => void signOut().then(() => navigate('/')),
    },
  ];

  return (
    <div
      className={
        fullChrome
          ? 'pp-shell flex h-dvh flex-col overflow-hidden'
          : 'pp-shell flex min-h-screen flex-col'
      }
    >
      <VariantFallbackNotice />
      <RouteTitle />
      <a href="#main" className="pp-skip-link">
        跳到正文
      </a>

      {location.pathname !== '/' ? (
        <DeskBackdrop hasGridBg={showGridBg} />
      ) : (
        <div className="pp-read-progress" aria-hidden="true" />
      )}

      {showGridBg ? (
        <div className="pp-grid-bg" aria-hidden="true">
          <i className="pp-grid-cross pp-grid-cross--tl" />
          <i className="pp-grid-cross pp-grid-cross--tr" />
          <i className="pp-grid-cross pp-grid-cross--bl" />
          <i className="pp-grid-cross pp-grid-cross--br" />
        </div>
      ) : null}

      <header
        className="pp-topbar-wrap shrink-0"
        onPointerOver={isHome ? onExploreIntent : undefined}
        onPointerDown={isHome ? onExploreIntent : undefined}
        onFocus={isHome ? onExploreIntent : undefined}
        onClick={isHome ? onExploreIntent : undefined}
      >
        <div className="pp-topbar">
          <div className="pp-topbar__group">
            <div className="pp-pill">
              <Link to="/" className="pp-brand">
                <span className="pp-brand__mark" aria-hidden="true">
                  <Icon name="logo" size={15} />
                </span>
                <span>DeepDemos 展示</span>
              </Link>

              <span className="pp-pill-sep hidden lg:block" aria-hidden="true" />

              <div className="hidden min-w-0 lg:flex">
                <NavList
                  ariaLabel="主导航"
                  items={primary}
                  onNavigate={() => setMobileOpen(false)}
                  className="pp-nav-pill min-w-0"
                />
              </div>
            </div>
          </div>

          <div className="pp-topbar__group">
            <form
              className="pp-pill pp-search-pill hidden min-w-0 lg:inline-flex"
              onSubmit={submitSearch}
              role="search"
            >
              <div className="flex w-56 items-center gap-1.5">
                <Input
                  fullWidth
                  type="search"
                  value={searchDraft}
                  onChange={(event) => setSearchDraft(event.target.value)}
                  placeholder="标题、简介或分类里的词"
                  aria-label="搜索作品"
                />
                <Button type="submit" pill>
                  搜索
                </Button>
              </div>
            </form>

            <div className="pp-pill hidden lg:inline-flex">
              {isLoading ? (
                <span
                  className="mx-2 h-7 w-20 animate-pulse rounded-full bg-[var(--cream-2)]"
                  aria-hidden="true"
                />
              ) : me ? (
                <Menu
                  ariaLabel="用户菜单"
                  label={me.displayName || me.username}
                  items={menuItems}
                  align="right"
                  // 顶栏胶囊里的控件：圆角跟随胶囊容器
                  pill
                  onOpenChange={(open) => {
                    if (open) setMobileOpen(false);
                  }}
                />
              ) : (
                <Button pill onClick={() => navigate(loginTo)}>
                  登录
                </Button>
              )}
            </div>

            <div className="pp-pill lg:hidden">
              <button
                type="button"
                aria-expanded={mobileOpen}
                aria-controls="mobile-nav"
                onClick={() => setMobileOpen((open) => !open)}
                className="pp-pill-btn"
              >
                {mobileOpen ? '关闭' : '菜单'}
              </button>
            </div>
          </div>
        </div>

        {mobileOpen ? (
          <div id="mobile-nav" className="pp-mobile-sheet lg:hidden">
            <form className="mb-3 flex items-end gap-2" onSubmit={submitSearch} role="search">
              <label className="flex flex-1 flex-col gap-1 text-sm text-[var(--ink-2)]">
                搜索
                <Input
                  fullWidth
                  type="search"
                  value={searchDraft}
                  onChange={(event) => setSearchDraft(event.target.value)}
                  placeholder="标题、简介或分类里的词"
                  aria-label="搜索作品"
                />
              </label>
              <Button type="submit">搜索</Button>
            </form>
            <NavList
              ariaLabel="主导航（移动端）"
              items={primary}
              orientation="vertical"
              onNavigate={() => setMobileOpen(false)}
            />
            <div className="mt-3 border-t border-[var(--line-1)] pt-3">
              {isLoading ? (
                <span
                  className="block h-8 w-28 animate-pulse rounded-full bg-[var(--cream-2)]"
                  aria-hidden="true"
                />
              ) : me ? (
                <>
                  <NavList
                    ariaLabel="个人区"
                    items={user}
                    orientation="vertical"
                    onNavigate={() => setMobileOpen(false)}
                  />
                  <div className="mt-2">
                    <Button onClick={() => void signOut().then(() => navigate('/'))}>登出</Button>
                  </div>
                </>
              ) : (
                <Button onClick={() => navigate(loginTo)}>登录</Button>
              )}
            </div>
          </div>
        ) : null}
      </header>

      <main
        id="main"
        className={
          fullChrome
            ? 'relative z-[1] flex min-h-0 flex-1 flex-col overflow-hidden'
            : 'relative z-[1] flex flex-1 flex-col'
        }
      >
        <Outlet />
      </main>

      {fullChrome ? null : (
        <footer className="pp-site-footer">
          <div className="pp-site-footer__inner">
            <span className="mr-auto text-[var(--ink-4)]">DeepDemos 展示</span>
            <Link to="/community-guidelines">社区规范</Link>
            <Link to="/me/history">浏览历史</Link>
            <Link to="/about">关于</Link>
            <SwitchToDefaultLink />
            {import.meta.env.DEV ? <Link to="/dev-room">开发房间</Link> : null}
          </div>
        </footer>
      )}
    </div>
  );
}
