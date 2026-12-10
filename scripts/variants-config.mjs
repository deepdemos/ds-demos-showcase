/**
 * 前端变种的配置与源清单生成。
 *
 * 角色和目录分开：
 *   - `frontends.json` 只回答「谁是默认、谁启用、源码在哪」；
 *   - `deploy/variants/source-manifest.json` 只回答「每个前端认识哪些 URL」。
 *
 * 目录与 URL 前缀由 id 派生，不再有「默认版占根」：每套前端一律
 * `/<id>/` + `/<id>/assets/`；根路径的文档由边缘按 default 角色选择。
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { normalizePattern } from './variant-matcher.mjs';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const ROUTES_SOURCE = join(ROOT, 'web', 'src', 'app', 'routes.ts');
export const FRONTENDS_CONFIG = join(ROOT, 'frontends.json');
export const SOURCE_MANIFEST = join(ROOT, 'deploy', 'variants', 'source-manifest.json');

export const CLASSIC_VARIANT_ID = 'classic';
/** 当前只有 classic 一个启用变种；新增变种时在这里登记，并让 buildSourceManifest 认识它的 routes。 */
export const KNOWN_VARIANT_IDS = Object.freeze([CLASSIC_VARIANT_ID]);

export const VARIANT_ID = /^[a-z][a-z0-9-]*$/;

/**
 * 目录与 URL 前缀是 id 的纯函数：不再有「默认版占根」这个分支。
 * 默认只影响文档选择，不影响产物放在哪。
 */
export function variantLayout(variantId) {
  return Object.freeze({
    artifactRoot: `/${variantId}/`,
    assetsPrefix: `/${variantId}/assets/`,
  });
}

/** 全部已知变种的布局；实际启用的子集由 frontends.json 决定。 */
export function buildVariantLayout(ids = KNOWN_VARIANT_IDS) {
  return Object.freeze(Object.fromEntries(ids.map((id) => [id, variantLayout(id)])));
}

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
 * 解析 frontends.json。
 *
 * 只在这里决定「谁是默认、谁启用」；源清单不重复这两个字段。
 * 字段名按 #665 的拍板：`default` / `enabled` / `sources`。
 */
export function parseFrontendsConfig(text) {
  let config;
  try {
    config = JSON.parse(text);
  } catch (error) {
    throw new Error(`frontends.json 不是合法 JSON：${error.message}`);
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error('frontends.json 必须是对象');
  }
  const allowedFields = ['default', 'enabled', 'sources'];
  const fields = Object.keys(config).sort();
  if (fields.length !== allowedFields.length || fields.some((field, index) => field !== allowedFields[index])) {
    throw new Error(`frontends.json 的字段必须恰好是 ${allowedFields.join(' / ')}，实际为 ${fields.join(' / ')}`);
  }

  const { default: defaultId, enabled, sources } = config;
  if (typeof defaultId !== 'string' || !VARIANT_ID.test(defaultId)) {
    throw new Error('frontends.json 的 default 必须是合法变种 id');
  }
  if (defaultId === 'default') {
    throw new Error('default 是 /_frontend/default 别名的保留字，不能做变种 id');
  }
  if (!Array.isArray(enabled) || enabled.length === 0) {
    throw new Error('frontends.json 的 enabled 必须是非空数组');
  }
  if (enabled.some((id) => typeof id !== 'string' || !VARIANT_ID.test(id))) {
    throw new Error('frontends.json 的 enabled 含非法变种 id');
  }
  if (enabled.includes('default')) {
    throw new Error('default 是 /_frontend/default 别名的保留字，不能做变种 id');
  }
  if (new Set(enabled).size !== enabled.length) {
    throw new Error('frontends.json 的 enabled 有重复项');
  }
  if (!enabled.includes(defaultId)) {
    throw new Error('frontends.json 的 default 必须在 enabled 内');
  }
  if (!sources || typeof sources !== 'object' || Array.isArray(sources)) {
    throw new Error('frontends.json 的 sources 必须是对象');
  }
  for (const id of enabled) {
    if (typeof sources[id] !== 'string' || sources[id].trim() === '') {
      throw new Error(`frontends.json 缺少 ${id} 的源码目录`);
    }
  }

  return {
    default: defaultId,
    enabled: [...enabled],
    sources: { ...sources },
  };
}

export function loadFrontendsConfig(path = FRONTENDS_CONFIG) {
  return parseFrontendsConfig(readFileSync(path, 'utf8'));
}

/**
 * 生成入库的源清单。每个条目只含 variantId / routes，不含 default / enabled：
 * 角色是 frontends.json 的事，routes 是前端自己的事。
 */
export function buildSourceManifest({ pages, redirects } = {}) {
  return [{ variantId: CLASSIC_VARIANT_ID, routes: collectDefaultUrlSpace(pages, redirects) }];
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
