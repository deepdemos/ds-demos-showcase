#!/usr/bin/env node
/**
 * 变种配置与源清单门禁（运行期角色版）。
 *
 * 五件事：
 *   1. frontends.json 恰好一个 default，default 在 enabled 内，enabled 不重复；
 *   2. 每个 enabled 变种有源码目录，目录真实存在；
 *   3. 源清单只含 variantId / routes，且与重新生成的结果逐字一致；
 *   4. default 的 routes 等于完整 URL 空间；其余 enabled 变种是它的子集；
 *   5. 每套前端的产物根 /<id>/ 与资源前缀 /<id>/assets/ 不冲突。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FRONTENDS_CONFIG,
  ROOT,
  buildSourceManifest,
  buildVariantLayout,
  collectDefaultUrlSpace,
  loadFrontendsConfig,
  loadRoutes,
  loadSourceManifest,
  parseFrontendsConfig,
  renderSourceManifest,
  variantLayout,
} from './variants-config.mjs';
import { normalizePattern, patternSubset } from './variant-matcher.mjs';

const MANIFEST_FIELDS = ['routes', 'variantId'];
const FRONTENDS_FIELDS = ['default', 'enabled', 'sources'];
const VARIANT_ID = /^[a-z][a-z0-9-]*$/;

function sameList(a, b) {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function sorted(paths) {
  return [...paths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function checkFrontends(frontends, variants, exists) {
  const problems = [];
  const fields = Object.keys(frontends).sort();
  if (!sameList(fields, FRONTENDS_FIELDS)) {
    problems.push(`frontends.json 的字段必须恰好是 ${FRONTENDS_FIELDS.join(' / ')}，实际为 ${fields.join(' / ')}`);
  }
  if (!frontends.enabled.includes(frontends.default)) {
    problems.push('frontends.json 的 default 必须在 enabled 内');
  }
  for (const id of frontends.enabled) {
    if (!variants.some((variant) => variant.variantId === id)) {
      problems.push(`frontends.json 启用了源清单里不存在的变种：${id}`);
    }
    const source = frontends.sources[id];
    if (typeof source !== 'string' || source.trim() === '') {
      problems.push(`frontends.json 缺少 ${id} 的源码目录`);
    } else if (source.includes('..')) {
      problems.push(`frontends.json 的 ${id} 源码目录不能跳出仓库：${source}`);
    } else if (!exists(source)) {
      problems.push(`frontends.json 的 ${id} 源码目录不存在：${source}`);
    }
  }
  return problems;
}

function checkManifest(variants) {
  const problems = [];
  const seenIds = new Set();
  for (const [index, variant] of variants.entries()) {
    const label = variant && typeof variant === 'object' ? variant.variantId ?? `#${index}` : `#${index}`;
    if (!variant || typeof variant !== 'object' || Array.isArray(variant)) {
      problems.push(`源清单第 ${index + 1} 项不是对象`);
      continue;
    }
    const fields = Object.keys(variant).sort();
    if (!sameList(fields, MANIFEST_FIELDS)) {
      problems.push(`${label} 的字段必须恰好是 ${MANIFEST_FIELDS.join(' / ')}，实际为 ${fields.join(' / ')}；default/enabled 属于 frontends.json`);
    }
    if (typeof variant.variantId !== 'string' || !VARIANT_ID.test(variant.variantId)) {
      problems.push(`${label} 的 variantId 不合法`);
    } else if (variant.variantId === 'default') {
      problems.push('default 是 /_frontend/default 别名的保留字，不能做变种 id');
    } else if (seenIds.has(variant.variantId)) {
      problems.push(`变种 id 重复：${variant.variantId}`);
    } else {
      seenIds.add(variant.variantId);
    }
    if (!Array.isArray(variant.routes) || variant.routes.length === 0) {
      problems.push(`${label} 的 routes 必须是非空数组`);
      continue;
    }
    const routes = [];
    for (const route of variant.routes) {
      if (typeof route !== 'string') {
        problems.push(`${label} 的 routes 含非字符串项`);
        continue;
      }
      try {
        const normalized = normalizePattern(route);
        if (normalized !== route) problems.push(`${label} 的 ${route} 不是规范写法（应为 ${normalized}）`);
        routes.push(normalized);
      } catch (error) {
        problems.push(`${label} 的 ${route} 不合法：${error.message}`);
      }
    }
    if (routes.length !== new Set(routes).size) problems.push(`${label} 的 routes 有重复项`);
    if (!sameList(routes, sorted(routes))) problems.push(`${label} 的 routes 未按稳定顺序排序`);
  }

  return { problems, seenIds };
}

function checkLayout(variants) {
  const problems = [];
  const layout = buildVariantLayout(variants.map((variant) => variant.variantId));
  for (const id of Object.keys(layout)) {
    const entry = layout[id];
    const expected = variantLayout(id);
    if (entry.artifactRoot !== expected.artifactRoot) {
      problems.push(`${id} 的产物根必须是 ${expected.artifactRoot}，实际为 ${entry.artifactRoot}`);
    }
    if (entry.assetsPrefix !== expected.assetsPrefix) {
      problems.push(`${id} 的资源前缀必须是 ${expected.assetsPrefix}，实际为 ${entry.assetsPrefix}`);
    }
    if (entry.artifactRoot === '/') problems.push(`${id} 不能占根路径 /`);
  }
  return problems;
}

export function checkVariants({
  manifestText,
  frontendsText,
  pages,
  redirects,
  exists = () => true,
} = {}) {
  const problems = [];

  let frontends;
  try {
    frontends = parseFrontendsConfig(frontendsText);
  } catch (error) {
    return { ok: false, problems: [`frontends.json 不合法：${error.message}`] };
  }

  let expected;
  try {
    expected = buildSourceManifest({ pages, redirects });
  } catch (error) {
    return { ok: false, problems: [`无法生成源清单：${error.message}`] };
  }

  let variants;
  try {
    variants = JSON.parse(manifestText);
  } catch (error) {
    return { ok: false, problems: [`源清单不是合法 JSON：${error.message}`] };
  }
  if (!Array.isArray(variants)) {
    return { ok: false, problems: ['源清单必须是变种数组'] };
  }

  problems.push(...checkFrontends(frontends, variants, exists));
  const manifest = checkManifest(variants);
  problems.push(...manifest.problems);
  if (manifestText !== renderSourceManifest(expected)) {
    problems.push('源清单与重新生成的结果不一致（请运行 node scripts/generate-variant-source.mjs）');
  }
  problems.push(...checkLayout(variants.filter((variant) => variant && typeof variant.variantId === 'string')));

  const defaultVariant = variants.find((variant) => variant?.variantId === frontends.default);
  if (!defaultVariant) {
    problems.push(`源清单缺少默认变种 ${frontends.default}`);
    return { ok: problems.length === 0, problems };
  }

  const fullUrlSpace = collectDefaultUrlSpace(pages, redirects);
  if (!sameList(defaultVariant.routes ?? [], fullUrlSpace)) {
    problems.push(`默认变种 ${frontends.default} 的 routes 必须等于完整 URL 空间（pages 去 * + redirects.from）`);
  }

  for (const variant of variants) {
    if (!variant || typeof variant.variantId !== 'string') continue;
    if (variant.variantId === frontends.default) continue;
    if (!frontends.enabled.includes(variant.variantId)) continue;
    for (const route of variant.routes ?? []) {
      if (!fullUrlSpace.some((parent) => patternSubset(route, parent))) {
        problems.push(`${variant.variantId} 的 ${route} 不在默认版 URL 空间内`);
      }
    }
  }

  return {
    ok: problems.length === 0,
    problems,
    variants,
    frontends,
  };
}

async function main() {
  let manifestText;
  let frontendsText;
  try {
    manifestText = loadSourceManifest();
    frontendsText = readFileSync(FRONTENDS_CONFIG, 'utf8');
  } catch (error) {
    console.error(`变种门禁失败：读不到配置（${error.message}）`);
    process.exit(1);
  }
  const { pages, redirects } = await loadRoutes();
  const result = checkVariants({
    manifestText,
    frontendsText,
    pages,
    redirects,
    exists: (path) => existsSync(join(ROOT, path)),
  });
  if (!result.ok) {
    console.error('变种门禁失败：');
    for (const problem of result.problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  const counts = result.variants.map((variant) => `${variant.variantId}=${variant.routes.length}`).join(' · ');
  console.log(
    `变种门禁通过：${counts}；default=${result.frontends.default}；enabled=${result.frontends.enabled.join(',')}；每套 /<id>/；路由均为默认版子集`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  await main();
}
