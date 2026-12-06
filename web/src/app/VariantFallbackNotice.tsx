import { useEffect, useState } from 'react';

const NOTICE_COOKIE = 'dd_variant_fallback';
const DISMISS_KEY = 'deepdemos.variant-fallback-dismissed';
const VARIANT_ID = /^[a-z][a-z0-9-]*$/;

function readNoticeCookie(): string | null {
  const prefix = `${NOTICE_COOKIE}=`;
  const value = document.cookie
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix))
    ?.slice(prefix.length);
  if (!value) return null;
  try {
    const decoded = decodeURIComponent(value);
    return VARIANT_ID.test(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

function clearNoticeCookie() {
  document.cookie = `${NOTICE_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`;
}

function readDismissed(): string | null {
  try {
    return sessionStorage.getItem(DISMISS_KEY);
  } catch {
    return null;
  }
}

function rememberDismissed(variant: string) {
  try {
    sessionStorage.setItem(DISMISS_KEY, variant);
  } catch {
    // 隐私模式下 sessionStorage 可能不可写；提示关闭本身不能因此失败。
  }
}

/**
 * 变种下线回退提示。
 *
 * 边缘在回退默认版时下发一条短时 cookie；这里读取后显示，关闭时删除 cookie，
 * 并在当前标签页记住已关闭。默认版自己的正常响应不会带这条 cookie。
 */
export function VariantFallbackNotice() {
  const [variant, setVariant] = useState<string | null>(null);

  useEffect(() => {
    const notice = readNoticeCookie();
    if (!notice) return;
    if (readDismissed() === notice) {
      clearNoticeCookie();
      return;
    }
    setVariant(notice);
  }, []);

  if (!variant) return null;

  function dismiss() {
    if (!variant) return;
    rememberDismissed(variant);
    clearNoticeCookie();
    setVariant(null);
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="border-b border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-950"
    >
      <div className="mx-auto flex max-w-6xl items-center gap-3">
        <p className="min-w-0 flex-1">你选择的 {variant} 前端当前不可用，已自动切回默认版。</p>
        <button
          type="button"
          onClick={dismiss}
          className="shrink-0 rounded border border-amber-400 bg-white px-2 py-1 text-xs font-medium text-amber-950 hover:border-amber-500"
        >
          关闭提示
        </button>
      </div>
    </div>
  );
}
