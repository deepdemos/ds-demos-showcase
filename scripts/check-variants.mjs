#!/usr/bin/env node
/**
 * 变种源清单门禁。
 *
 * 四件事：
 *   1. 入库清单与「从默认版路由重新生成」逐字一致（含字段与排序）；
 *   2. 每个变种的 routes 是默认版 URL 空间的子集；
 *   3. 全站恰好一个 default: true，id 合法且不重复；
 *   4. 各变种的产物根与资源前缀不冲突。
 *
 * 它不编译边缘配置、不读产物、也不判断浏览器行为——那些是 #669 之后的事。
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildSourceManifest,
  DEFAULT_VARIANT_ID,
  loadRoutes,
  loadSourceManifest,
  renderSourceManifest,
  VARIANT_LAYOUT,
} from './variants-config.mjs';
import { normalizePattern, patternSubset } from './variant-matcher.mjs';

const MANIFEST_FIELDS = ['default', 'enabled', 'routes', 'variantId'];
const VARIANT_ID = /^[a-z][a-z0-9-]*$/;

function sameList(a, b) {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function sorted(paths) {
  return [...paths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function checkLayout(layout) {
  const problems = [];
  const ids = Object.keys(layout ?? {});
  for (const id of ids) {
    const prefix = layout[id];
    if (!VARIANT_ID.test(id)) problems.push(`变种 id 不合法：${id}`);
    if (!prefix || typeof prefix.artifactRoot !== 'string' || !prefix.artifactRoot.endsWith('/')) {
      problems.push(`${id} 的 artifactRoot 必须以 / 结尾`);
      continue;
    }
    if (!prefix.artifactRoot.startsWith('/')) problems.push(`${id} 的 artifactRoot 必须以 / 开头`);
    if (
      typeof prefix.assetsPrefix !== 'string' ||
      !prefix.assetsPrefix.startsWith('/') ||
      !prefix.assetsPrefix.endsWith('/')
    ) {
      problems.push(`${id} 的 assetsPrefix 必须以 / 开头并以 / 结尾`);
    }
    if (id !== DEFAULT_VARIANT_ID && prefix.artifactRoot === '/') {
      problems.push(`非默认变种 ${id} 不能占根路径 /`);
    }
  }

  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) {
      const a = ids[i];
      const b = ids[j];
      const rootA = layout[a]?.artifactRoot;
      const rootB = layout[b]?.artifactRoot;
      // 默认版占根；只比较其余变种之间是否互相嵌套。
      if (a !== DEFAULT_VARIANT_ID && b !== DEFAULT_VARIANT_ID && rootA && rootB) {
        if (rootA === rootB || rootA.startsWith(rootB) || rootB.startsWith(rootA)) {
          problems.push(`变种 ${a} 与 ${b} 的 artifactRoot 冲突：${rootA} / ${rootB}`);
        }
      }
      const assetsA = layout[a]?.assetsPrefix;
      const assetsB = layout[b]?.assetsPrefix;
      if (assetsA && assetsB && (assetsA === assetsB || assetsA.startsWith(assetsB) || assetsB.startsWith(assetsA))) {
        problems.push(`变种 ${a} 与 ${b} 的资源前缀冲突：${assetsA} / ${assetsB}`);
      }
    }
  }
  return problems;
}

/**
 * 纯函数门禁：不读磁盘，便于用最小 fixture 证明「坏掉时真的会红」。
 * `manifestText` 是入库文件的原文，逐字比较能同时抓住字段、排序与格式漂移。
 */
export function checkVariants({ manifestText, pages, redirects, layout = VARIANT_LAYOUT } = {}) {
  const problems = [];
  let expected;
  try {
    expected = buildSourceManifest({ pages, redirects, layout });
  } catch (error) {
    return { ok: false, problems: [`无法生成默认版源清单：${error.message}`] };
  }

  let variants;
  try {
    variants = JSON.parse(manifestText);
  } catch (error) {
    return { ok: false, problems: [...problems, `源清单不是合法 JSON：${error.message}`] };
  }
  if (!Array.isArray(variants)) {
    return { ok: false, problems: [...problems, '源清单必须是变种数组'] };
  }

  // enabled 是运维下线开关，不是从路由表推导出来的字段：允许清单把某个
  // 非默认变种标成 false，其余字段仍必须与重新生成的结果逐字一致。
  const enabledByVariant = new Map(
    variants
      .filter((variant) => variant && typeof variant === 'object' && typeof variant.enabled === 'boolean')
      .map((variant) => [variant.variantId, variant.enabled]),
  );
  const expectedWithFlags = expected.map((variant) => ({
    ...variant,
    enabled: enabledByVariant.get(variant.variantId) ?? variant.enabled,
  }));
  const rendered = renderSourceManifest(expectedWithFlags);
  if (manifestText !== rendered) {
    problems.push('源清单与重新生成的结果不一致（请运行 node scripts/generate-variant-source.mjs）');
  }

  const seenIds = new Set();
  let defaultCount = 0;
  for (const [index, variant] of variants.entries()) {
    const label = variant && typeof variant === 'object' ? variant.variantId ?? `#${index}` : `#${index}`;
    if (!variant || typeof variant !== 'object' || Array.isArray(variant)) {
      problems.push(`源清单第 ${index + 1} 项不是对象`);
      continue;
    }

    const fields = Object.keys(variant).sort();
    if (!sameList(fields, MANIFEST_FIELDS)) {
      problems.push(`${label} 的字段必须恰好是 ${MANIFEST_FIELDS.join(' / ')}，实际为 ${fields.join(' / ')}`);
    }
    if (typeof variant.variantId !== 'string' || !VARIANT_ID.test(variant.variantId)) {
      problems.push(`${label} 的 variantId 不合法`);
    } else if (!Object.hasOwn(layout, variant.variantId)) {
      problems.push(`${label} 没有登记产物布局`);
    } else if (seenIds.has(variant.variantId)) {
      problems.push(`变种 id 重复：${variant.variantId}`);
    } else {
      seenIds.add(variant.variantId);
    }

    if (typeof variant.default !== 'boolean') problems.push(`${label} 的 default 必须是布尔值`);
    if (variant.default === true) defaultCount += 1;
    if (typeof variant.enabled !== 'boolean') problems.push(`${label} 的 enabled 必须是布尔值`);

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

    const expectedClassic = expected.find((entry) => entry.variantId === DEFAULT_VARIANT_ID);
    const classicRoutes = expectedClassic?.routes ?? [];
    if (variant.variantId !== DEFAULT_VARIANT_ID) {
      for (const route of routes) {
        if (!classicRoutes.some((parent) => patternSubset(route, parent))) {
          problems.push(`${label} 的 ${route} 不在默认版 URL 空间内`);
        }
      }
    }
  }

  if (defaultCount !== 1) problems.push(`全站必须恰好有一个 default: true，实际为 ${defaultCount} 个`);
  for (const id of Object.keys(layout)) {
    if (!seenIds.has(id)) problems.push(`源清单缺少变种 ${id}`);
  }

  const classic = variants.find((variant) => variant?.variantId === DEFAULT_VARIANT_ID);
  if (!classic) {
    problems.push('缺少默认变种 classic');
  } else {
    if (classic.default !== true) problems.push('classic 必须是 default: true');
    if (classic.enabled !== true) problems.push('classic 必须 enabled: true（默认版不能下线）');
    const expectedClassic = expected.find((entry) => entry.variantId === DEFAULT_VARIANT_ID);
    if (expectedClassic && !sameList(classic.routes ?? [], expectedClassic.routes)) {
      problems.push('classic 的 routes 必须等于默认版完整 URL 空间（pages 去 * + redirects.from）');
    }
  }

  problems.push(...checkLayout(layout));
  return { ok: problems.length === 0, problems, variants };
}

async function main() {
  const { pages, redirects } = await loadRoutes();
  let manifestText;
  try {
    manifestText = loadSourceManifest();
  } catch (error) {
    console.error(`变种门禁失败：读不到源清单（${error.message}）`);
    process.exit(1);
  }
  const result = checkVariants({ manifestText, pages, redirects });
  if (!result.ok) {
    console.error('变种门禁失败：');
    for (const problem of result.problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  const counts = result.variants.map((variant) => `${variant.variantId}=${variant.routes.length}`).join(' · ');
  console.log(`变种门禁通过：${counts}；恰好 1 个默认变种；路由均为默认版子集；资源前缀无冲突`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  await main();
}
