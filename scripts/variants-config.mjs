/**
 * 变种源清单的配置与生成逻辑。
 *
 * 「默认版认识哪些 URL」的唯一事实源仍是 `web/src/app/routes.ts`：
 *   - pages 里除 `*` 之外的 pattern；
 *   - 加 redirects 的 `from`（`/me`、`/admin` 等地址也在 URL 空间里）。
 * 生成物入库，check-variants 会重新生成并逐字比较。
 *
 * 本文件只做数据与生成，不做匹配——匹配一律走 variant-matcher.mjs。
 * 编译器（#669）与门禁共用同一份 normalizePattern。
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { normalizePattern, patternSubset } from './variant-matcher.mjs';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const ROUTES_SOURCE = join(ROOT, 'web', 'src', 'app', 'routes.ts');
export const SOURCE_MANIFEST = join(ROOT, 'deploy', 'variants', 'source-manifest.json');

export const DEFAULT_VARIANT_ID = 'classic';
export const LABS_VARIANT_ID = 'labs';

/**
 * 变种产物布局的唯一数据表。
 *
 * artifactRoot 是整套产物落在静态根下的位置；assetsPrefix 是长缓存资源的 URL 前缀。
 * 默认版占根，所以它的 artifactRoot 只能是 `/`；其他变种必须各自占一个独立子目录。
 */
export const VARIANT_LAYOUT = Object.freeze({
  [DEFAULT_VARIANT_ID]: Object.freeze({ artifactRoot: '/', assetsPrefix: '/assets/' }),
  [LABS_VARIANT_ID]: Object.freeze({ artifactRoot: '/labs/', assetsPrefix: '/labs/assets/' }),
});

export const VARIANT_IDS = Object.freeze(Object.keys(VARIANT_LAYOUT));

/**
 * labs 的显式 URL 子集。脚手架阶段不复制整张路由表：
 * 先覆盖首页、作品库、作品详情、模型目录/详情、登录，其余地址回退默认版。
 */
export const LABS_ROUTES = Object.freeze([
  '/',
  '/demos',
  '/demos/:slug',
  '/models',
  '/models/:slug',
  '/login',
]);

function stableSort(paths) {
  return [...paths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** 默认版完整 URL 空间：pages 去 `*`，加 redirects 的 from，去重后稳定排序。 */
export function collectDefaultUrlSpace(pages, redirects) {
  if (!Array.isArray(pages) || !Array.isArray(redirects)) {
    throw new Error('pages 与 redirects 必须是数组');
  }
  const paths = [
    ...pages.map((page) => page.path).filter((path) => path !== '*'),
    ...redirects.map((redirect) => redirect.from),
  ].map(normalizePattern);
  return stableSort(new Set(paths));
}

/**
 * 生成入库的源清单。每个条目只含 variantId / default / enabled / routes，
 * 不写 buildId：构建身份由构建产物决定，变种身份长期存在。
 */
export function buildSourceManifest({ pages, redirects, layout = VARIANT_LAYOUT } = {}) {
  const defaultRoutes = collectDefaultUrlSpace(pages, redirects);
  const labsRoutes = stableSort(LABS_ROUTES.map(normalizePattern));

  for (const route of labsRoutes) {
    if (!defaultRoutes.some((candidate) => patternSubset(route, candidate))) {
      throw new Error(`labs 路由不在默认版 URL 空间内：${route}`);
    }
  }

  return [
    {
      variantId: DEFAULT_VARIANT_ID,
      default: true,
      enabled: true,
      routes: defaultRoutes,
    },
    {
      variantId: LABS_VARIANT_ID,
      default: false,
      enabled: true,
      routes: labsRoutes,
    },
  ].map((variant) => {
    if (!layout[variant.variantId]) {
      throw new Error(`变种缺少产物布局：${variant.variantId}`);
    }
    return variant;
  });
}

/** 入库文件的唯一渲染方式：稳定两空格缩进 + 末尾换行。 */
export function renderSourceManifest(variants) {
  return JSON.stringify(variants, null, 2) + '\n';
}

/** 直接读默认版路由清单。Node 24 的类型剥离让 .ts 可以被门禁 import。 */
export async function loadRoutes() {
  const module = await import(pathToFileURL(ROUTES_SOURCE).href);
  return { pages: module.pages, redirects: module.redirects };
}

export function loadSourceManifest(path = SOURCE_MANIFEST) {
  return readFileSync(path, 'utf8');
}
