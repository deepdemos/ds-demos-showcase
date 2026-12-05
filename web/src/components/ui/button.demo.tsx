import { useState } from 'react';
import { Button } from './button';

export function ButtonDefaultDemo() {
  return <Button>默认按钮</Button>;
}

/** 顶栏那种胶囊容器里的按钮：圆角跟随容器，不是操作的圆角矩形。 */
export function ButtonPillDemo() {
  return (
    <span className="inline-flex min-h-[46px] items-center rounded-[var(--r-pill)] border border-[rgba(201,190,170,0.5)] bg-[var(--surface-veil)] px-1.5">
      <Button pill>胶囊容器里的按钮</Button>
    </span>
  );
}

/**
 * 选中态。用 Tab 把焦点移到选中的那一项上：会另有一圈离边的青绿焦点环。
 * 环说「键盘在这里」，左侧短线说「这一项被选中」，两者可以同时出现。
 */
export function ButtonActiveDemo() {
  const [view, setView] = useState<'grid' | 'index'>('grid');
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button active={view === 'grid'} onClick={() => setView('grid')}>
        架上
      </Button>
      <Button active={view === 'index'} onClick={() => setView('index')}>
        索引卡
      </Button>
    </div>
  );
}

export function ButtonLoadingDemo() {
  return <Button loader>提交中</Button>;
}

export function ButtonGhostDemo() {
  return <Button ghost>浅底按钮</Button>;
}

export function ButtonInlineDemo() {
  return <Button inline>行内操作</Button>;
}

export function ButtonSizeDemo() {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm">小号</Button>
      <Button>中号</Button>
      <Button size="lg">大号</Button>
    </div>
  );
}

export function ButtonPrimaryDemo() {
  return <Button primary>主要按钮</Button>;
}

export function ButtonDangerDemo() {
  return <Button danger>危险按钮</Button>;
}

export function ButtonDisabledDemo() {
  return <Button disabled>禁用按钮</Button>;
}
