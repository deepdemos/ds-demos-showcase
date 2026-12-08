/**
 * 前端变种角色配置（frontends.json）、路径派生与源路由读取。
 *
 * 角色、启用集与源码目录以仓库根 frontends.json 为唯一出处（docs/前端变种设计.md §1/§7）；
 * 源清单 deploy/variants/source-manifest.json 只保存 variantId + routes，不混入角色或构建信息。
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  compareCodePoint,
  isWildcardExclusion,
  normalizePattern,
  patternSignature,
  sortPatternsForMatching,
} from './variant-matcher.mjs';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const FRONTENDS_CONFIG_FILE = 'frontends.json';
export const SOURCE_MANIFEST_REL = join('deploy', 'variants', 'source-manifest.json');

/** 合法变种 id：小写字母开头，仅含小写字母/数字/连字符，上限 64 字符（对齐 §5 cookie 长度上限）。 */
export const VARIANT_ID_RE = /^[a-z][a-z0-9-]{0,63}$/;

/** 保留字：`default` 专用于 `/_frontend/default` 稳定别名，禁止作为变种 id。 */
export const RESERVED_VARIANT_IDS = new Set(['default']);

const ALLOWED_FRONTENDS_KEYS = new Set(['default', 'enabled', 'sources']);

let dynamicImportCounter = 0;

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 校验单个变种 id 的合法性与保留字限制；合法返回 null，否则返回原因。 */
export function validateVariantId(id, label = '变种 id') {
  if (typeof id !== 'string' || id.trim() === '') {
    return `${label} 必须是非空字符串`;
  }
  if (RESERVED_VARIANT_IDS.has(id)) {
    return `${label} 不能使用保留字 "${id}"（保留给 /_frontend/default 稳定别名）`;
  }
  if (!VARIANT_ID_RE.test(id)) {
    return `${label} "${id}" 非法：须匹配 ${VARIANT_ID_RE}（小写字母开头，仅含小写字母/数字/连字符，长度 1..64）`;
  }
  return null;
}

/** 按 §2/§7 从变种 id 派生唯一产物根、文档路径与资源前缀（一律不占根）。 */
export function deriveVariantPaths(variantId) {
  const idErr = validateVariantId(variantId);
  if (idErr) throw new Error(idErr);
  return {
    variantId,
    artifactRoot: `/${variantId}/`,
    document: `/${variantId}/index.html`,
    assetPrefix: `/${variantId}/assets/`,
  };
}

/**
 * 校验一组变种的产物根与资源前缀是否隔离：
 *   - 任何变种不得占根 `/` 或 `/assets/`；
 *   - 任意两套变种的 artifactRoot / assetPrefix 不得相等或互相嵌套。
 */
export function validateVariantPaths(entries) {
  const problems = [];
  const normalized = [];

  for (const item of entries) {
    const { variantId, artifactRoot, assetPrefix } = item;
    if (artifactRoot === '/' || !artifactRoot.startsWith('/') || !artifactRoot.endsWith('/')) {
      problems.push(`变种 "${variantId}" 的 artifactRoot "${artifactRoot}" 非法（禁止占根，须形如 /<id>/）`);
    }
    if (
      assetPrefix === '/assets/' ||
      !assetPrefix.startsWith('/') ||
      !assetPrefix.endsWith('/') ||
      !assetPrefix.startsWith(artifactRoot)
    ) {
      problems.push(
        `变种 "${variantId}" 的 assetPrefix "${assetPrefix}" 非法（禁止占 /assets/，且必须位于 ${artifactRoot} 下）`,
      );
    }
    normalized.push({ variantId, artifactRoot, assetPrefix });
  }

  for (let i = 0; i < normalized.length; i += 1) {
    for (let j = i + 1; j < normalized.length; j += 1) {
      const a = normalized[i];
      const b = normalized[j];
      if (a.artifactRoot.startsWith(b.artifactRoot) || b.artifactRoot.startsWith(a.artifactRoot)) {
        problems.push(
          `变种 "${a.variantId}"（${a.artifactRoot}）与 "${b.variantId}"（${b.artifactRoot}）的产物根冲突或互相嵌套`,
        );
      }
      if (a.assetPrefix.startsWith(b.assetPrefix) || b.assetPrefix.startsWith(a.assetPrefix)) {
        problems.push(
          `变种 "${a.variantId}"（${a.assetPrefix}）与 "${b.variantId}"（${b.assetPrefix}）的资源前缀冲突或互相嵌套`,
        );
      }
    }
  }

  return problems;
}

/** 解析并校验仓库根 frontends.json。 */
export function readFrontendsConfig(root = REPO_ROOT) {
  const configPath = join(root, FRONTENDS_CONFIG_FILE);
  if (!existsSync(configPath)) {
    throw new Error(`缺少变种角色配置文件：${FRONTENDS_CONFIG_FILE}`);
  }
  const raw = readFileSync(configPath, 'utf8');
  return JSON.parse(raw);
}

/** 校验 frontends.json 的结构、角色约束与源码目录存在性。 */
export function validateFrontendsConfig(config, { root = REPO_ROOT } = {}) {
  const problems = [];
  if (!isPlainObject(config)) {
    return ['frontends.json 顶层必须是 JSON 对象'];
  }

  for (const key of Object.keys(config)) {
    if (!ALLOWED_FRONTENDS_KEYS.has(key)) {
      problems.push(`frontends.json 包含未定义字段 "${key}"（只允许 default / enabled / sources）`);
    }
  }

  const enabledSeen = new Set();
  if (!Array.isArray(config.enabled) || config.enabled.length === 0) {
    problems.push('frontends.json.enabled 必须是非空数组');
  } else {
    for (const id of config.enabled) {
      const err = validateVariantId(id, 'frontends.json.enabled 元素');
      if (err) {
        problems.push(err);
        continue;
      }
      if (enabledSeen.has(id)) {
        problems.push(`frontends.json.enabled 包含重复变种 id："${id}"`);
      }
      enabledSeen.add(id);
    }
  }

  const defaultErr = validateVariantId(config.default, 'frontends.json.default');
  if (defaultErr) {
    problems.push(defaultErr);
  } else if (enabledSeen.size > 0 && !enabledSeen.has(config.default)) {
    problems.push(`frontends.json.default "${config.default}" 必须包含在 enabled 中`);
  }

  if (!isPlainObject(config.sources)) {
    problems.push('frontends.json.sources 必须是对象（variantId -> 源码目录）');
  } else {
    const sourceEntries = Object.entries(config.sources);
    if (sourceEntries.length === 0) {
      problems.push('frontends.json.sources 不能为空');
    }
    for (const [id, dir] of sourceEntries) {
      const err = validateVariantId(id, 'frontends.json.sources 键');
      if (err) problems.push(err);
      if (typeof dir !== 'string' || dir.trim() === '') {
        problems.push(`frontends.json.sources["${id}"] 必须是非空相对路径`);
        continue;
      }
      if (isAbsolute(dir) || dir.includes('\\')) {
        problems.push(`frontends.json.sources["${id}"] 必须使用 POSIX 风格相对路径：${dir}`);
        continue;
      }
      const absDir = resolve(root, dir);
      const rel = relative(root, absDir);
      if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
        problems.push(`frontends.json.sources["${id}"] 越出仓库目录：${dir}`);
        continue;
      }
      if (!existsSync(absDir) || !statSync(absDir).isDirectory()) {
        problems.push(`frontends.json.sources["${id}"] 指向的源码目录不存在：${dir}`);
      }
    }

    for (const id of enabledSeen) {
      if (!(id in config.sources)) {
        problems.push(`frontends.json.enabled 中的变种 "${id}" 在 sources 中缺少源码目录声明`);
      }
    }
  }

  return problems;
}

/**
 * 从单个前端源码目录提取 URL 空间（pages 去 `*` + redirects.from）。
 *
 * 优先读取 `<sourceDir>/src/app/routes.ts`（Node 24+ 原生类型擦除直接导入，无正则脆性）；
 * 若不存在则兼容 `<sourceDir>/routes.json`（便于无 TS 脚手架的最小变种或测试 fixture）。
 */
export async function loadVariantRoutesFromSource(sourceDir, { root = REPO_ROOT } = {}) {
  const absDir = resolve(root, sourceDir);
  const tsRoutesPath = join(absDir, 'src', 'app', 'routes.ts');
  const jsonRoutesPath = join(absDir, 'routes.json');

  let rawPaths = [];

  if (existsSync(tsRoutesPath)) {
    dynamicImportCounter += 1;
    const url = `${pathToFileURL(tsRoutesPath).href}?v=${dynamicImportCounter}`;
    const mod = await import(url);
    if (!Array.isArray(mod.pages)) {
      throw new Error(`${sourceDir}/src/app/routes.ts 缺少数组导出 pages`);
    }
    for (const page of mod.pages) {
      if (page && typeof page.path === 'string' && !isWildcardExclusion(page.path)) {
        rawPaths.push(page.path);
      }
    }
    if (mod.redirects !== undefined) {
      if (!Array.isArray(mod.redirects)) {
        throw new Error(`${sourceDir}/src/app/routes.ts 的 redirects 必须是数组`);
      }
      for (const redirect of mod.redirects) {
        if (redirect && typeof redirect.from === 'string' && !isWildcardExclusion(redirect.from)) {
          rawPaths.push(redirect.from);
        }
      }
    }
  } else if (existsSync(jsonRoutesPath)) {
    const parsed = JSON.parse(readFileSync(jsonRoutesPath, 'utf8'));
    if (Array.isArray(parsed)) {
      rawPaths = parsed.filter((p) => !isWildcardExclusion(p));
    } else if (isPlainObject(parsed)) {
      const routes = Array.isArray(parsed.routes) ? parsed.routes : [];
      const redirects = Array.isArray(parsed.redirects)
        ? parsed.redirects.map((r) => (typeof r === 'string' ? r : r?.from))
        : [];
      rawPaths = [...routes, ...redirects].filter((p) => typeof p === 'string' && !isWildcardExclusion(p));
    } else {
      throw new Error(`${sourceDir}/routes.json 格式非法`);
    }
  } else {
    throw new Error(`在 ${sourceDir} 下找不到路由定义文件（src/app/routes.ts 或 routes.json）`);
  }

  const sorted = sortPatternsForMatching(rawPaths);

  // 检查同一变种内部是否存在仅参数名不同的语义重复路由（如 /demos/:slug 与 /demos/:id）。
  const bySignature = new Map();
  for (const route of sorted) {
    const sig = patternSignature(route);
    const prev = bySignature.get(sig);
    if (prev && prev !== route) {
      throw new Error(`${sourceDir} 存在语义重复的路由 pattern："${prev}" 与 "${route}"`);
    }
    bySignature.set(sig, route);
  }

  return sorted;
}

/** 按 frontends.json 生成规范化的源清单对象（仅含 variantId + routes，无角色与 buildId）。 */
export async function buildSourceManifest({ root = REPO_ROOT, frontends } = {}) {
  const config = frontends ?? readFrontendsConfig(root);
  const configProblems = validateFrontendsConfig(config, { root });
  if (configProblems.length > 0) {
    throw new Error(`frontends.json 校验失败：\n  - ${configProblems.join('\n  - ')}`);
  }

  const variantIds = Object.keys(config.sources).sort(compareCodePoint);
  const variants = [];
  for (const variantId of variantIds) {
    const routes = await loadVariantRoutesFromSource(config.sources[variantId], { root });
    variants.push({ variantId, routes });
  }
  return { variants };
}

/** 将源清单格式化为稳定的 LF JSON 文本（重跑 diff 为空）。 */
export function serializeSourceManifest(manifest) {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}
