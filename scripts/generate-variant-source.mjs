#!/usr/bin/env node
/**
 * 从默认版路由清单生成变种源清单。
 *
 * 用法：node scripts/generate-variant-source.mjs
 * 产物：deploy/variants/source-manifest.json
 *
 * 重生成后必须没有 git diff；check-variants 用同一份 build/render 逻辑校验。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildSourceManifest,
  DEFAULT_VARIANT_ID,
  loadRoutes,
  renderSourceManifest,
  SOURCE_MANIFEST,
} from './variants-config.mjs';

/**
 * 重生成时保留已有的 enabled 开关。enabled=false 是运维下线决定，不是路由推导结果；
 * 如果生成器一律写 true，下一次补路由就会悄悄把已下线的变种重新上线。
 */
export function preserveEnabled(variants, previousText) {
  let previous = [];
  if (previousText) {
    try {
      const parsed = JSON.parse(previousText);
      if (Array.isArray(parsed)) previous = parsed;
    } catch {
      // 旧文件坏了就按全新生成处理；check-variants 会报告格式问题。
    }
  }
  const flags = new Map(
    previous
      .filter((variant) => variant && typeof variant === 'object' && typeof variant.enabled === 'boolean')
      .map((variant) => [variant.variantId, variant.enabled]),
  );
  return variants.map((variant) => ({
    ...variant,
    enabled: variant.variantId === DEFAULT_VARIANT_ID ? true : (flags.get(variant.variantId) ?? variant.enabled),
  }));
}

export async function generateSourceManifest() {
  const { pages, redirects } = await loadRoutes();
  const built = buildSourceManifest({ pages, redirects });
  let previousText = '';
  if (existsSync(SOURCE_MANIFEST)) previousText = readFileSync(SOURCE_MANIFEST, 'utf8');
  const variants = preserveEnabled(built, previousText);
  return { variants, text: renderSourceManifest(variants) };
}

async function main() {
  const { variants, text } = await generateSourceManifest();
  mkdirSync(dirname(SOURCE_MANIFEST), { recursive: true });
  writeFileSync(SOURCE_MANIFEST, text);
  const counts = variants.map((variant) => `${variant.variantId}=${variant.routes.length}`).join(' · ');
  console.log(`变种源清单已生成：${counts}（${SOURCE_MANIFEST}）`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  await main();
}
