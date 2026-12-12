import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { StrictMode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { FALLBACK_COOKIE, resetFallbackVariantCache } from '@/lib/variant-fallback';
import { SwitchToDefaultLink, VariantFallbackNotice } from './variant-rescue';

function clearCookies() {
  for (const entry of document.cookie.split(';')) {
    const name = entry.split('=')[0]?.trim();
    if (name) document.cookie = `${name}=; Path=/; Max-Age=0`;
  }
}

beforeEach(() => {
  clearCookies();
  resetFallbackVariantCache();
});

afterEach(() => clearCookies());

function renderAt(path: string, ui: ReactElement) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="*" element={ui} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('回退提示', () => {
  test('没有回执时不出现——默认版自身页面不该有这条提示', () => {
    renderAt('/demos', <VariantFallbackNotice />);
    expect(screen.queryByRole('status')).toBeNull();
  });

  test('回执指向已下线变种时说清是哪套，并能关掉', () => {
    document.cookie = `${FALLBACK_COOKIE}=ghost; Path=/`;
    renderAt('/demos', <VariantFallbackNotice />);

    expect(screen.getByRole('status')).toHaveTextContent('「ghost」前端已下线');
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(screen.queryByRole('status')).toBeNull();
  });

  test('StrictMode 双跑 effect 不会把提示抹掉', () => {
    document.cookie = `${FALLBACK_COOKIE}=ghost; Path=/`;
    render(
      <StrictMode>
        <MemoryRouter initialEntries={['/']}>
          <VariantFallbackNotice />
        </MemoryRouter>
      </StrictMode>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('「ghost」前端已下线');
  });

  test('登录前后换外壳（重挂）仍保留提示，直到用户关闭', () => {
    document.cookie = `${FALLBACK_COOKIE}=ghost; Path=/`;

    // 先挂认证壳那一侧，回执在这里被消费掉。
    const first = renderAt('/login', <VariantFallbackNotice />);
    expect(screen.getByRole('status')).toHaveTextContent('「ghost」前端已下线');
    first.unmount();

    // 跳到主外壳：cookie 已经没了，但同一次加载里提示还得在。
    renderAt('/', <VariantFallbackNotice />);
    expect(screen.getByRole('status')).toHaveTextContent('「ghost」前端已下线');
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));

    // 关掉之后再换外壳也不该复活。
    renderAt('/demos', <VariantFallbackNotice />);
    expect(screen.queryByRole('status')).toBeNull();
  });

  test('提示里的出口就是稳定别名，且带当前页', () => {
    document.cookie = `${FALLBACK_COOKIE}=ghost; Path=/`;
    renderAt('/demos?page=2', <VariantFallbackNotice />);
    expect(screen.getByRole('link', { name: '切回默认版' })).toHaveAttribute(
      'href',
      '/_frontend/default?next=%2Fdemos%3Fpage%3D2',
    );
  });
});

describe('切回默认版入口', () => {
  test('页脚链接指向稳定别名，换 default 时不用改页面', () => {
    renderAt('/rankings', <SwitchToDefaultLink />);
    expect(screen.getByRole('link', { name: '切回默认版' })).toHaveAttribute(
      'href',
      '/_frontend/default?next=%2Frankings',
    );
  });
});
