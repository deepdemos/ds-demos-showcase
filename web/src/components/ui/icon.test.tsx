import { render } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { Icon, ICON_NAMES } from './icon';

describe('Icon', () => {
  test('默认 16px、1.6 描边，并对辅助技术隐藏', () => {
    const { container } = render(<Icon name="bookmark" />);
    const svg = container.querySelector('svg');
    expect(svg).toHaveAttribute('width', '16');
    expect(svg).toHaveAttribute('height', '16');
    expect(svg).toHaveAttribute('stroke-width', '1.6');
    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(svg?.querySelector('path')).not.toBeNull();
  });

  test('登记表里每个图标都能渲染，且名称不重复', () => {
    expect(new Set(ICON_NAMES).size).toBe(ICON_NAMES.length);
    for (const name of ICON_NAMES) {
      const { container } = render(<Icon name={name} />);
      expect(container.querySelector('svg')?.childElementCount, name).toBeGreaterThan(0);
    }
  });

  test('填充态可覆盖：已收藏的书签是实心的', () => {
    const { container } = render(<Icon name="bookmark" fill="currentColor" />);
    expect(container.querySelector('svg')).toHaveAttribute('fill', 'currentColor');
  });
});
