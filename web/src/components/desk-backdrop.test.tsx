import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, test } from 'vitest';
import { DeskBackdrop } from './desk-backdrop';

describe('DeskBackdrop', () => {
  test('按路由切换专属主题、档案区号与印章文案，并保持 aria-hidden 装饰语义', () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/rankings']}>
        <DeskBackdrop />
      </MemoryRouter>,
    );

    const backdrop = container.querySelector('.pp-desk-backdrop');
    expect(backdrop).toHaveAttribute('aria-hidden', 'true');
    expect(backdrop).toHaveAttribute('data-theme', 'rankings');
    expect(backdrop).toHaveTextContent('RANK · 03');
    expect(backdrop).toHaveTextContent('馆藏作品榜');
    expect(backdrop).toHaveTextContent('HONOR ROLL');
    // 未传入 hasGridBg 时补全制图底格与四角十字
    expect(container.querySelector('.pp-desk__grid')).not.toBeNull();
    expect(container.querySelectorAll('.pp-grid-cross')).toHaveLength(4);
  });

  test('不同业务域呈现各自独立的桌面主题与印章', () => {
    const cases: [string, string, string][] = [
      ['/models', 'models', 'MODEL ATLAS'],
      ['/benchmarks', 'benchmarks', 'BENCHMARK'],
      ['/submit', 'studio', 'INTAKE DESK'],
      ['/me/collections', 'workspace', 'EX LIBRIS'],
    ];
    for (const [route, theme, sealText] of cases) {
      const { container, unmount } = render(
        <MemoryRouter initialEntries={[route]}>
          <DeskBackdrop />
        </MemoryRouter>,
      );
      const backdrop = container.querySelector('.pp-desk-backdrop');
      expect(backdrop).toHaveAttribute('data-theme', theme);
      expect(backdrop).toHaveTextContent(sealText);
      unmount();
    }
  });

  test('外壳已有 .pp-grid-bg 时不重复渲染网格与四角十字', () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/demos']}>
        <DeskBackdrop hasGridBg />
      </MemoryRouter>,
    );

    expect(container.querySelector('.pp-desk__grid')).toBeNull();
    expect(container.querySelectorAll('.pp-grid-cross')).toHaveLength(0);
    expect(container.querySelector('.pp-desk-backdrop')).toHaveAttribute('data-theme', 'catalog');
    expect(container.querySelector('.pp-desk-backdrop')).toHaveTextContent('作品陈列架');
  });

  test('认证页启用 auth 主题、focused 边栏与对称制图参考线', () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/login']}>
        <DeskBackdrop variant="auth" />
      </MemoryRouter>,
    );

    const backdrop = container.querySelector('.pp-desk-backdrop');
    expect(backdrop).toHaveAttribute('data-theme', 'auth');
    expect(backdrop).toHaveAttribute('data-focused', 'true');
    expect(backdrop).toHaveAttribute('data-variant', 'auth');
    expect(backdrop).toHaveTextContent('ENTRY PASS');
    expect(container.querySelector('.pp-desk__rails')).not.toBeNull();
  });
});
