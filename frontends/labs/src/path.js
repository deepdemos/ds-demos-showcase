/**
 * 从浏览器 pathname 里取作品 slug。
 *
 * 变种既可能由 cookie 判定直接挂在 `/demos/:slug`，也可能从 `/labs/`
 * 直接进入（例如本地调试产物）；两条入口都要落到同一个详情渲染。
 */
export function demoSlugFromPath(pathname) {
  const match = /^(?:\/labs)?\/demos\/([^/]+)$/.exec(pathname);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}
