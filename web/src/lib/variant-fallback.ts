/**
 * 变种回退回执。
 *
 * 边缘把 `enabled=false` 的变种落回默认文档时（`@spa_document_fallback`），附带一条
 * 短时 cookie 说明「刚才是哪套前端没了」。默认版界面读到它才说得出这句话；
 * 没有它，用户只会看到一次莫名其妙的刷新。
 *
 * 一次性消费在这里收口：cookie 是**一次事件的回执**，读到就删（60 秒后浏览器也会丢，
 * 但不能让它在用户切走之后还活着）。删完的值留在模块级缓存里，所以同一次加载内
 * 从一个外壳换到另一个外壳（登录前后、`AppShell` ↔ 认证壳）不会把提示弄丢——
 * 提示只在用户点「关闭」或刷新页面时结束。
 *
 * 名字在这里和 `scripts/compile-variant-edge.mjs` 的 `Set-Cookie` 各出现一次，
 * 由 `scripts/check-variants-cookie.mjs` 断言两者逐字相同，并断言这条响应头
 * 带 `Path=/`、不带 `HttpOnly`、不带 `Domain=`：缺了任何一条，前端要么读不到、要么删不掉。
 *
 * 变种选择本身（`__Host-dd_variant` / `dd_variant`）是 HttpOnly 的：这里既不读也不写，
 * 「当前渲染的是哪套前端」不是本模块的事。
 */

/** 边缘 `Set-Cookie` 的名字。 */
export const FALLBACK_COOKIE = 'dd_variant_fallback';

/** 与 `scripts/variants-config.mjs` 的 VARIANT_ID 同构。 */
const VARIANT_ID = /^[a-z][a-z0-9-]*$/;

/** 本次加载里已消费的回执；`undefined` 表示还没读过。 */
let cached: string | null | undefined;

function cookieValue(cookieText: string, name: string): string | null {
  const prefix = `${name}=`;
  for (const part of cookieText.split(';')) {
    const entry = part.trim();
    if (entry.startsWith(prefix)) return entry.slice(prefix.length);
  }
  return null;
}

function deleteCookie(doc: Pick<Document, 'cookie'>): void {
  doc.cookie = `${FALLBACK_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`;
}

/**
 * 从 `document.cookie` 文本里取回退变种 id。
 *
 * 缺失、空值或形状不合法（大小写、斜杠、空格、超长 id）都当没有提示：
 * 这条 cookie 只可能由边缘写入，读到的怪值宁可不说，也不要把它拼进页面。
 */
export function parseFallbackVariant(cookieText: string | null | undefined): string | null {
  if (!cookieText) return null;
  const value = cookieValue(cookieText, FALLBACK_COOKIE);
  return value !== null && VARIANT_ID.test(value) ? value : null;
}

/**
 * 读一次回执并缓存，同时删掉 cookie。
 *
 * **值非法或为空也照样删**：脏值（空串、手改出来的怪字符）如果留着，它会一直跟着
 * 后续请求走，而提示又永远不会渲染——用户没有任何办法把它去掉。删掉之后按
 * `VARIANT_ID` 决定有没有提示。
 */
export function readFallbackVariant(doc: Pick<Document, 'cookie'> = document): string | null {
  if (cached !== undefined) return cached;
  const raw = cookieValue(doc.cookie, FALLBACK_COOKIE);
  if (raw !== null) deleteCookie(doc);
  cached = raw !== null && VARIANT_ID.test(raw) ? raw : null;
  return cached;
}

/** 用户点「关闭」：提示结束，之后重挂外壳也不再回来。 */
export function dismissFallbackVariant(doc: Pick<Document, 'cookie'> = document): void {
  cached = null;
  deleteCookie(doc);
}

/** 测试用：每个用例都从「本次加载还没读过回执」开始。 */
export function resetFallbackVariantCache(): void {
  cached = undefined;
}
