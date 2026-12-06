import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test } from 'vitest';
import { VariantFallbackNotice } from './VariantFallbackNotice';

function clearCookie() {
  document.cookie = 'dd_variant_fallback=; Path=/; Max-Age=0; SameSite=Lax';
}

beforeEach(() => {
  clearCookie();
  sessionStorage.clear();
});

describe('VariantFallbackNotice', () => {
  test('没有回退 cookie 时默认版不显示提示', () => {
    render(<VariantFallbackNotice />);
    expect(screen.queryByRole('status')).toBeNull();
  });

  test('读到 labs 回退时提示，关闭会删 cookie 并记住本标签页', async () => {
    document.cookie = 'dd_variant_fallback=labs; Path=/; SameSite=Lax';
    render(<VariantFallbackNotice />);

    const notice = await screen.findByRole('status');
    expect(notice).toHaveTextContent('labs');
    fireEvent.click(screen.getByRole('button', { name: '关闭提示' }));

    expect(screen.queryByRole('status')).toBeNull();
    await waitFor(() => expect(document.cookie).not.toContain('dd_variant_fallback=labs'));
    expect(sessionStorage.getItem('deepdemos.variant-fallback-dismissed')).toBe('labs');
  });

  test('本标签页已关闭过时不重复显示，且顺手删掉 cookie', async () => {
    document.cookie = 'dd_variant_fallback=labs; Path=/; SameSite=Lax';
    sessionStorage.setItem('deepdemos.variant-fallback-dismissed', 'labs');
    render(<VariantFallbackNotice />);

    await waitFor(() => expect(document.cookie).not.toContain('dd_variant_fallback=labs'));
    expect(screen.queryByRole('status')).toBeNull();
  });

  test('非法 cookie 值不进入提示文本', () => {
    document.cookie = 'dd_variant_fallback=%3Cscript%3E; Path=/; SameSite=Lax';
    render(<VariantFallbackNotice />);
    expect(screen.queryByRole('status')).toBeNull();
  });
});
