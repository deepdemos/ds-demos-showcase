import { beforeEach, describe, expect, test } from 'vitest';
import {
  FALLBACK_COOKIE,
  dismissFallbackVariant,
  parseFallbackVariant,
  readFallbackVariant,
  resetFallbackVariantCache,
} from './variant-fallback';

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

describe('回退回执解析', () => {
  test('从 cookie 文本里取出变种 id', () => {
    expect(parseFallbackVariant(`${FALLBACK_COOKIE}=ghost`)).toBe('ghost');
    expect(parseFallbackVariant(`a=1; ${FALLBACK_COOKIE}=labs-v2; b=2`)).toBe('labs-v2');
  });

  test('没有这条 cookie 就是没有提示', () => {
    expect(parseFallbackVariant('')).toBeNull();
    expect(parseFallbackVariant(null)).toBeNull();
    expect(parseFallbackVariant('other=ghost')).toBeNull();
    expect(parseFallbackVariant(`${FALLBACK_COOKIE}=`)).toBeNull();
  });

  test('形状不合法的值不进页面', () => {
    for (const value of ['Ghost', '../../etc/passwd', 'a b', 'ghost/1', '-ghost']) {
      expect(parseFallbackVariant(`${FALLBACK_COOKIE}=${value}`)).toBeNull();
    }
  });
});

describe('回退回执消费', () => {
  test('读一次就删，值留在缓存里', () => {
    document.cookie = `${FALLBACK_COOKIE}=ghost; Path=/`;
    expect(document.cookie).toContain(`${FALLBACK_COOKIE}=ghost`);

    expect(readFallbackVariant()).toBe('ghost');
    expect(document.cookie).not.toContain(FALLBACK_COOKIE);
    // cookie 已经没了，缓存仍给同一个值：跨外壳重挂不会丢提示。
    expect(readFallbackVariant()).toBe('ghost');
  });

  test('脏 cookie（空值 / 非法值）同样清掉，避免永久残留', () => {
    for (const dirty of ['', 'Ghost', '../../x']) {
      clearCookies();
      resetFallbackVariantCache();
      document.cookie = `${FALLBACK_COOKIE}=${dirty}; Path=/`;
      expect(document.cookie).toContain(FALLBACK_COOKIE);

      expect(readFallbackVariant()).toBeNull();
      expect(document.cookie).not.toContain(FALLBACK_COOKIE);
    }
  });

  test('没有回执时删除是空操作', () => {
    document.cookie = 'other=1; Path=/';
    expect(readFallbackVariant()).toBeNull();
    expect(document.cookie).toContain('other=1');
  });

  test('关闭后不再回来，即使外壳重挂', () => {
    document.cookie = `${FALLBACK_COOKIE}=ghost; Path=/`;
    expect(readFallbackVariant()).toBe('ghost');

    dismissFallbackVariant();
    expect(readFallbackVariant()).toBeNull();
  });
});
