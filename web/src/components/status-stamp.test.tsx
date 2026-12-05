import { render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { StatusStamp } from './status-stamp';

const stamp = () => screen.getByText('待审');
const live = () => document.querySelector('[role="status"]') as HTMLElement;

describe('StatusStamp（M-07 盖章）', () => {
  test('首次挂载只显示，不落章也不出声', () => {
    render(<StatusStamp stateKey="draft:pending" label="待审" tone="warn" />);
    expect(stamp()).not.toHaveAttribute('data-stamp');
    expect(stamp().className).toMatch(/warn/);
    expect(live().textContent).toBe('');
  });

  test('状态真的变了才落章并播报；之后无关的重渲染不重播、不再出声', () => {
    const { rerender } = render(<StatusStamp stateKey="draft:pending" label="待审" tone="warn" />);
    rerender(<StatusStamp stateKey="draft:pending" label="待审" tone="warn" />);
    expect(stamp()).not.toHaveAttribute('data-stamp');

    rerender(<StatusStamp stateKey="published:approved" label="已上线" tone="success" />);
    const landed = screen.getByText('已上线');
    // 落章：动画类挂在身上（挂到下一次状态变化为止，所以不会在重渲染时被撤掉再重放）
    expect(landed).toHaveAttribute('data-stamp', 'true');
    expect(landed.className).toMatch(/stamped/);
    expect(landed.className).toMatch(/success/);
    expect(live().textContent).toBe('状态已更新：已上线');

    rerender(<StatusStamp stateKey="published:approved" label="已上线" tone="success" />);
    expect(screen.getByText('已上线')).toHaveAttribute('data-stamp', 'true');
    expect(live().textContent).toBe('状态已更新：已上线');
  });

  test('再变一次就为新的状态重落一枚章', () => {
    const { rerender } = render(<StatusStamp stateKey="a" label="待审" />);
    rerender(<StatusStamp stateKey="b" label="已上线" />);
    rerender(<StatusStamp stateKey="c" label="已下架" />);
    expect(screen.getByText('已下架')).toHaveAttribute('data-stamp', 'true');
    expect(live().textContent).toBe('状态已更新：已下架');
  });

  test('章上的字本身就是可读文本，不靠 aria-hidden 藏起来', () => {
    render(<StatusStamp stateKey="draft:rejected" label="驳回" tone="danger" />);
    // CSS Module 的类名是哈希过的，只认片段
    expect(screen.getByText('驳回').className).toContain('danger');
    expect(screen.getByText('驳回')).toBeVisible();
  });

  test('时长与缓动只认令牌，减少动态效果时保留淡入', () => {
    const css = readFileSync(path.resolve(import.meta.dirname, 'status-stamp.module.css'), 'utf8');
    const rule = (selector: string) => {
      const start = css.indexOf(selector + ' {');
      expect(start, selector).toBeGreaterThan(-1);
      return css.slice(start, css.indexOf('}', start));
    };
    // 落章的时长/缓动都写成 var(--*)：动效词典改一次，全站跟着改
    expect(rule('.stamped')).toMatch(
      /animation: [\w-]+ var\(--dur-[a-z]+\) var\(--ease-[a-z]+\) both;/,
    );
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*{\s*\.stamped\s*{\s*animation-name: stamp-fade;/,
    );
  });
});
