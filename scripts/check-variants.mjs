#!/usr/bin/env node
/**
 * 变种源清单与角色配置门禁（docs/前端变种设计.md §1/§2/§6/§7）。
 *
 * 校验项：
 *   1. frontends.json：恰好一个 default 且在 enabled 内；enabled 非空不重复；
 *      id 合法且非保留字 default；每个启用 id 的源码目录真实存在；
 *   2. deploy/variants/source-manifest.json：只含 variantId + routes（禁止 default /
 *      enabled / buildId），id 唯一，routes 规范、无 `*`、无语义重复、稳定排序；
 *   3. 源清单与重新生成结果逐字一致（手工改动直接红）；
 *   4. 默认变种的 routes 等于默认源码的完整 URL 空间；其余启用变种必须是默认变种的
 *      语义子集（patternSubset，含 redirects.from）；
 *   5. 每套变种的派生路径 /<id>/ 与 /<id>/assets/ 不占根且互不嵌套冲突。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  findUncoveredRoutes,
  isRouteSpaceEqual,
  normalizePattern,
  patternSignature,
  sortPatternsForMatching,
} from './variant-matcher.mjs';
import {
  REPO_ROOT,
  SOURCE_MANIFEST_REL,
  buildSourceManifest,
  deriveVariantPaths,
  readFrontendsConfig,
  serializeSourceManifest,
  validateFrontendsConfig,
  validateVariantId,
  validateVariantPaths,
} from './variants-config.mjs';

const ALLOWED_TOP_KEYS = new Set(['variants']);
const ALLOWED_VARIANT_KEYS = new Set(['variantId', 'routes']);
const FORBIDDEN_MANIFEST_KEYS = new Set(['default', 'enabled', 'buildId']);

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 校验源清单 JSON 的静态结构（不含重生成比对与跨文件子集校验）。 */
export function validateSourceManifestShape(manifest) {
  const problems = [];
  if (!isPlainObject(manifest)) {
    return ['source-manifest.json 顶层必须是 JSON 对象'];
  }

  for (const key of Object.keys(manifest)) {
    if (FORBIDDEN_MANIFEST_KEYS.has(key)) {
      problems.push(`source-manifest.json 顶层禁止出现 "${key}"（角色归 frontends.json，buildId 归构建清单）`);
    } else if (!ALLOWED_TOP_KEYS.has(key)) {
      problems.push(`source-manifest.json 顶层包含未定义字段 "${key}"`);
    }
  }

  if (!Array.isArray(manifest.variants) || manifest.variants.length === 0) {
    problems.push('source-manifest.json.variants 必须是非空数组');
    return problems;
  }

  const seenIds = new Set();
  for (let i = 0; i < manifest.variants.length; i += 1) {
    const entry = manifest.variants[i];
    if (!isPlainObject(entry)) {
      problems.push(`source-manifest.json.variants[${i}] 必须是对象`);
      continue;
    }
    for (const key of Object.keys(entry)) {
      if (FORBIDDEN_MANIFEST_KEYS.has(key)) {
        problems.push(
          `source-manifest.json.variants[${i}] 禁止包含 "${key}"（源清单只登记 variantId 与 routes）`,
        );
      } else if (!ALLOWED_VARIANT_KEYS.has(key)) {
        problems.push(`source-manifest.json.variants[${i}] 包含未定义字段 "${key}"`);
      }
    }

    const idErr = validateVariantId(entry.variantId, `variants[${i}].variantId`);
    if (idErr) {
      problems.push(idErr);
    } else if (seenIds.has(entry.variantId)) {
      problems.push(`source-manifest.json 包含重复变种 id："${entry.variantId}"`);
    } else {
      seenIds.add(entry.variantId);
    }

    if (!Array.isArray(entry.routes) || entry.routes.length === 0) {
      problems.push(`变种 "${entry.variantId ?? i}" 的 routes 必须是非空数组`);
      continue;
    }

    const seenRoutes = new Set();
    const seenSignatures = new Map();
    const validRoutes = [];
    for (const route of entry.routes) {
      try {
        const normalized = normalizePattern(route);
        if (normalized !== route) {
          problems.push(`变种 "${entry.variantId}" 的路由未规范化："${route}"（应为 "${normalized}"）`);
        }
        if (seenRoutes.has(normalized)) {
          problems.push(`变种 "${entry.variantId}" 包含重复路由："${normalized}"`);
        } else {
          seenRoutes.add(normalized);
          validRoutes.push(normalized);
        }
        const sig = patternSignature(normalized);
        const prev = seenSignatures.get(sig);
        if (prev && prev !== normalized) {
          problems.push(`变种 "${entry.variantId}" 存在语义重复路由："${prev}" 与 "${normalized}"`);
        }
        seenSignatures.set(sig, normalized);
      } catch (err) {
        problems.push(`变种 "${entry.variantId}" 包含非法路由 "${String(route)}"：${err.message}`);
      }
    }

    const sorted = sortPatternsForMatching(validRoutes);
    if (
      validRoutes.length === sorted.length &&
      validRoutes.some((route, index) => route !== sorted[index])
    ) {
      problems.push(`变种 "${entry.variantId}" 的 routes 顺序不规范（须由生成器按匹配优先级稳定排序）`);
    }
  }

  return problems;
}

/** 校验角色配置与源清单之间的语义关系（完整性、默认相等、子集关系、产物路径隔离）。 */
export function validateVariantSemantics({ frontends, manifest, expectedDefaultRoutes } = {}) {
  const problems = [];
  const byId = new Map();
  for (const entry of manifest.variants ?? []) {
    if (typeof entry?.variantId === 'string') {
      byId.set(entry.variantId, entry);
    }
  }

  for (const id of frontends.enabled ?? []) {
    if (!byId.has(id)) {
      problems.push(`已启用变种 "${id}" 缺失于 source-manifest.json`);
    }
  }
  if (frontends.sources && typeof frontends.sources === 'object') {
    for (const id of byId.keys()) {
      if (!(id in frontends.sources)) {
        problems.push(`source-manifest.json 中的变种 "${id}" 未在 frontends.json.sources 中声明`);
      }
    }
  }

  const defaultEntry = byId.get(frontends.default);
  if (!defaultEntry) {
    problems.push(`默认变种 "${frontends.default}" 缺失于 source-manifest.json`);
    return problems;
  }

  if (Array.isArray(expectedDefaultRoutes)) {
    if (!isRouteSpaceEqual(defaultEntry.routes, expectedDefaultRoutes)) {
      const missing = findUncoveredRoutes(expectedDefaultRoutes, defaultEntry.routes);
      const extra = findUncoveredRoutes(defaultEntry.routes, expectedDefaultRoutes);
      if (missing.length > 0) {
        problems.push(`默认变种 "${frontends.default}" 缺少路由：${missing.join(', ')}`);
      }
      if (extra.length > 0) {
        problems.push(`默认变种 "${frontends.default}" 多出未知路由：${extra.join(', ')}`);
      }
    }
  }

  for (const id of frontends.enabled ?? []) {
    if (id === frontends.default) continue;
    const entry = byId.get(id);
    if (!entry) continue;
    const uncovered = findUncoveredRoutes(entry.routes, defaultEntry.routes);
    if (uncovered.length > 0) {
      problems.push(
        `启用变种 "${id}" 的路由不是默认变种 "${frontends.default}" 的子集，越界路由：${uncovered.join(', ')}`,
      );
    }
  }

  const derivedPaths = [];
  for (const entry of manifest.variants ?? []) {
    try {
      derivedPaths.push(deriveVariantPaths(entry.variantId));
    } catch {
      // 非法 id 已由 validateSourceManifestShape 报告，不重复刷屏。
    }
  }
  problems.push(...validateVariantPaths(derivedPaths));

  return problems;
}

/** 执行完整变种门禁检查，支持在临时目录或测试夹具中传入自定义 root。 */
export async function checkVariants({ root = REPO_ROOT } = {}) {
  const problems = [];

  let frontends;
  try {
    frontends = readFrontendsConfig(root);
  } catch (err) {
    return { ok: false, problems: [err.message] };
  }

  const frontendsProblems = validateFrontendsConfig(frontends, { root });
  problems.push(...frontendsProblems);

  const manifestPath = join(root, SOURCE_MANIFEST_REL);
  if (!existsSync(manifestPath)) {
    problems.push(`缺少源清单文件：${SOURCE_MANIFEST_REL}（请先运行 npm run gen:variants）`);
    return { ok: false, problems };
  }

  let manifestText;
  let manifest;
  try {
    manifestText = readFileSync(manifestPath, 'utf8');
    manifest = JSON.parse(manifestText);
  } catch (err) {
    problems.push(`解析 ${SOURCE_MANIFEST_REL} 失败：${err.message}`);
    return { ok: false, problems };
  }

  problems.push(...validateSourceManifestShape(manifest));

  if (frontendsProblems.length === 0) {
    let regenerated;
    try {
      regenerated = await buildSourceManifest({ root, frontends });
    } catch (err) {
      problems.push(`从源码重新生成源清单失败：${err.message}`);
      return { ok: false, problems };
    }

    const expectedDefault = regenerated.variants.find((v) => v.variantId === frontends.default);
    problems.push(
      ...validateVariantSemantics({
        frontends,
        manifest,
        expectedDefaultRoutes: expectedDefault?.routes,
      }),
    );

    const expectedText = serializeSourceManifest(regenerated);
    // 兼容 Windows 检出可能带来的 CRLF，同时保证语义和字段顺序逐字一致。
    const normalizedOnDisk = manifestText.replace(/\r\n/g, '\n');
    if (normalizedOnDisk !== expectedText) {
      problems.push(
        `${SOURCE_MANIFEST_REL} 与重新生成结果不一致，请运行 npm run gen:variants 刷新（禁止手工编辑）`,
      );
    }
  }

  return {
    ok: problems.length === 0,
    problems,
    summary:
      problems.length === 0
        ? `变种门禁通过：default=${frontends.default} · enabled=[${frontends.enabled.join(', ')}] · ${manifest.variants
            .map((v) => `${v.variantId}=${v.routes.length}`)
            .join(' · ')}`
        : '',
  };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const result = await checkVariants();
  if (!result.ok) {
    console.error('变种门禁失败：');
    for (const p of result.problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(result.summary);
}
