import { readFileSync } from 'node:fs';
import path from 'node:path';
import { render, screen } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { Skeleton } from './skeleton';

const css = readFileSync(path.resolve(import.meta.dirname, 'skeleton.module.css'), 'utf8');

/**
 * 取一条规则正文。同名选择器出现多次时取最后一条：共享的描边属性写在分组规则里
 * （`.outline, .trace, .ear {…}`），各自特有的属性在后面。
 */
function rule(selector: string): string {
  const start = css.lastIndexOf('\n' + selector + ' {');
  expect(start, selector).toBeGreaterThan(-1);
  return css.slice(start, css.indexOf('}', start));
}

describe('Skeleton', () => {
  test('3 行及以上默认是取档：标明忙碌，读屏听得到一句说明，轮廓本身不重复读', () => {
    const { container } = render(<Skeleton lines={4} />);
    const host = container.firstElementChild as HTMLElement;
    expect(host).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByText('正在取档')).toHaveClass(/srOnly/);
    expect(host.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    // 夹里露出的纸跟着行数走
    expect(host.querySelectorAll('rect')).toHaveLength(4);
  });

  test('1–2 行是行内小占位：仍是细条，对读屏整体隐藏', () => {
    const { container } = render(<Skeleton lines={1} lineHeight="h-4" />);
    const root = container.firstElementChild as HTMLElement;
    expect(root).toHaveAttribute('aria-hidden', 'true');
    expect(root.querySelector('svg')).toBeNull();
    expect(root.children).toHaveLength(1);
  });

  test('形态可以显式指定，两个方向都能覆盖默认', () => {
    const lines = render(<Skeleton variant="lines" lines={5} />).container.firstElementChild;
    expect(lines).toHaveAttribute('aria-hidden', 'true');
    expect(lines?.children).toHaveLength(5);

    const archive = render(<Skeleton variant="archive" lines={1} />).container.firstElementChild;
    expect(archive).toHaveAttribute('aria-busy', 'true');
  });

  test('取档的说明文字可换，纸最多露 5 张', () => {
    const { container } = render(<Skeleton lines={9} label="正在取作品" />);
    expect(screen.getByText('正在取作品')).toBeInTheDocument();
    expect(container.querySelectorAll('rect')).toHaveLength(5);
  });

  test('描边是固定节拍的循环，耳签走动效词典，减少动态效果时停成静态轮廓', () => {
    // 循环指示动画的节拍不是状态变化，按词典 M-10 固定 900ms
    expect(rule('.trace')).toMatch(/animation: skeleton-trace 900ms linear infinite;/);
    expect(rule('.ear')).toMatch(
      /animation: skeleton-ear var\(--dur-enter[^)]*\) var\(--ease-enter[^)]*\) both;/,
    );
    const reduce = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(reduce).toMatch(/\.trace\s*{[^}]*animation: none;/);
    expect(reduce).toMatch(/\.ear\s*{[^}]*animation: none;/);
  });
});
