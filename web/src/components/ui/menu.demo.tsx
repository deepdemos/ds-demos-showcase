import { useState } from 'react';
import { Menu } from './menu';

export function MenuDefaultDemo() {
  const [last, setLast] = useState('还没有选择');
  return (
    <div className="flex flex-col items-end gap-2">
      <Menu
        ariaLabel="示例菜单"
        label="更多"
        items={[
          { id: 'profile', label: '资料设置', onSelect: () => setLast('资料设置') },
          { id: 'prefs', label: '偏好设置', onSelect: () => setLast('偏好设置') },
          { id: 'logout', label: '登出', danger: true, onSelect: () => setLast('登出') },
        ]}
      />
      <span className="text-xs text-gray-500">{last}</span>
    </div>
  );
}

/** 顶栏胶囊容器里的菜单：触发器的圆角跟随容器。 */
export function MenuPillDemo() {
  const [last, setLast] = useState('还没有选择');
  return (
    <div className="flex flex-col items-end gap-2">
      <span className="inline-flex min-h-[46px] items-center rounded-[var(--r-pill)] border border-[rgba(201,190,170,0.5)] bg-[var(--surface-veil)] px-1.5">
        <Menu
          ariaLabel="示例菜单"
          label="档案员"
          pill
          items={[
            { id: 'mine', label: '我的作品', onSelect: () => setLast('我的作品') },
            { id: 'logout', label: '登出', danger: true, onSelect: () => setLast('登出') },
          ]}
        />
      </span>
      <span className="text-xs text-gray-500">{last}</span>
    </div>
  );
}
