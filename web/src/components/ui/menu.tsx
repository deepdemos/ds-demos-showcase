import {
  Fragment,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { Link, useLocation } from 'react-router';
import { Icon } from './icon';
import styles from './menu.module.css';

export interface MenuItem {
  id: string;
  label: string;
  to?: string;
  onSelect?: () => void;
  badge?: number;
  danger?: boolean;
}

export interface MenuProps {
  /** 触发按钮上的文字（用户名 / 更多）。 */
  label: string;
  items: readonly MenuItem[];
  ariaLabel: string;
  align?: 'left' | 'right';
  /** 打开/关闭时通知调用方；用于关闭移动端菜单等页面级副作用。 */
  onOpenChange?: (open: boolean) => void;
  /** 放进胶囊容器（顶栏）时用：触发器的圆角跟随容器。 */
  pill?: boolean;
}

/**
 * 用户与动作浮层菜单（纸白暖阴影浮层 + 浅米高亮 + 朱砂危险项 + 完整键盘导航）。
 */
export function Menu({
  label,
  items,
  ariaLabel,
  align = 'right',
  onOpenChange,
  pill = false,
}: MenuProps) {
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const initialFocusRef = useRef<'first' | 'last'>('first');
  const prevRouteRef = useRef(location.pathname + location.search);
  const menuId = useId();

  // 路由切换时收起已打开的菜单（后退、编程导航等不经过菜单项 onClick 的跳转也会关闭）。
  useEffect(() => {
    const nextRoute = location.pathname + location.search;
    if (prevRouteRef.current === nextRoute) return;
    prevRouteRef.current = nextRoute;
    if (!open) return;
    setOpen(false);
    onOpenChange?.(false);
  }, [location.pathname, location.search, open, onOpenChange]);

  useEffect(() => {
    if (!open) return;
    const closeMenu = () => {
      setOpen(false);
      onOpenChange?.(false);
    };
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) closeMenu();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      closeMenu();
      triggerRef.current?.focus();
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onOpenChange]);

  useEffect(() => {
    if (!open) return;
    const menuItems = rootRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]');
    if (!menuItems || menuItems.length === 0) return;
    const target =
      initialFocusRef.current === 'last' ? menuItems[menuItems.length - 1] : menuItems[0];
    target?.focus();
  }, [open]);

  const close = () => {
    setOpen(false);
    onOpenChange?.(false);
  };

  const openWith = (focusTarget: 'first' | 'last') => {
    initialFocusRef.current = focusTarget;
    setOpen(true);
    onOpenChange?.(true);
  };

  const onTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      openWith('first');
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      openWith('last');
    }
  };

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const menuItems = Array.from(
      rootRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [],
    );
    if (menuItems.length === 0) return;

    const currentIndex = menuItems.indexOf(document.activeElement as HTMLElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      const next = currentIndex >= 0 ? (currentIndex + 1) % menuItems.length : 0;
      menuItems[next]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      const prev =
        currentIndex >= 0
          ? (currentIndex - 1 + menuItems.length) % menuItems.length
          : menuItems.length - 1;
      menuItems[prev]?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      menuItems[0]?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      menuItems[menuItems.length - 1]?.focus();
    } else if (event.key === 'Tab') {
      close();
    }
  };

  return (
    <div className={styles.root} ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        data-testid="user-menu-trigger"
        onClick={() => {
          if (open) {
            close();
          } else {
            openWith('first');
          }
        }}
        onKeyDown={onTriggerKeyDown}
        className={pill ? styles.trigger + ' ' + styles.triggerPill : styles.trigger}
      >
        <span className={styles.triggerLabel}>{label}</span>
        <Icon name="chevron" size={14} className={styles.chevron} />
      </button>
      {open ? (
        <div
          id={menuId}
          role="menu"
          aria-label={ariaLabel}
          onKeyDown={onMenuKeyDown}
          className={[styles.menu, align === 'right' ? styles.alignRight : styles.alignLeft].join(
            ' ',
          )}
        >
          {items.map((item, index) => {
            const showDivider = item.danger && index > 0 && !items[index - 1]?.danger;
            const itemClassName = [styles.item, item.danger ? styles.itemDanger : undefined]
              .filter(Boolean)
              .join(' ');
            const badgeNode =
              item.badge !== undefined && item.badge > 0 ? (
                <span className={styles.badge}>{item.badge > 99 ? '99+' : item.badge}</span>
              ) : null;

            return (
              <Fragment key={item.id}>
                {showDivider ? <div className={styles.sep} role="separator" /> : null}
                {item.to ? (
                  <Link to={item.to} role="menuitem" onClick={close} className={itemClassName}>
                    <span>{item.label}</span>
                    {badgeNode}
                  </Link>
                ) : (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      close();
                      item.onSelect?.();
                    }}
                    className={itemClassName}
                  >
                    <span>{item.label}</span>
                    {badgeNode}
                  </button>
                )}
              </Fragment>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
