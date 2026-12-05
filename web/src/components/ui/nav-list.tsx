import { NavLink } from 'react-router';
import styles from './nav-list.module.css';

export interface NavListItem {
  id: string;
  label: string;
  /** 给内部路由用；与 onSelect 二选一。 */
  to?: string;
  onSelect?: () => void;
  badge?: number;
  /** 精确匹配；用于 /me 这类有子路径的入口。 */
  end?: boolean;
}

export interface NavListProps {
  items: readonly NavListItem[];
  ariaLabel: string;
  orientation?: 'horizontal' | 'vertical';
  /** 非链接项的当前项；链接项由 NavLink 自己判断。 */
  activeId?: string;
  /** 点击任一条目后的回调；用于关闭移动端菜单等页面级副作用。 */
  onNavigate?: (id: string) => void;
  className?: string;
}

/**
 * 站点导航列表（顶栏与侧栏共用：`aria-current="page"` 以浅米底 + 青绿标示 + 等宽角标呈现）。
 */
export function NavList({
  items,
  ariaLabel,
  orientation = 'horizontal',
  activeId,
  onNavigate,
  className = '',
}: NavListProps) {
  const listClass = [
    styles.list,
    orientation === 'horizontal' ? styles.listHorizontal : styles.listVertical,
  ].join(' ');
  const itemBaseClass = [
    styles.item,
    orientation === 'horizontal' ? styles.itemHorizontal : styles.itemVertical,
  ].join(' ');

  return (
    <nav aria-label={ariaLabel} className={className}>
      <ul className={listClass}>
        {items.map((item) => {
          const content = (
            <>
              <span>{item.label}</span>
              {item.badge !== undefined && item.badge > 0 ? (
                <span className={styles.badge}>{item.badge > 99 ? '99+' : item.badge}</span>
              ) : null}
            </>
          );
          const isButtonActive = activeId === item.id;
          return (
            <li key={item.id} className={styles.listItem}>
              {item.to ? (
                <NavLink
                  to={item.to}
                  end={item.end}
                  onClick={() => onNavigate?.(item.id)}
                  className={itemBaseClass}
                >
                  {content}
                </NavLink>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    onNavigate?.(item.id);
                    item.onSelect?.();
                  }}
                  className={itemBaseClass}
                  data-active={isButtonActive ? 'true' : undefined}
                  aria-current={isButtonActive ? 'page' : undefined}
                >
                  {content}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
