#!/usr/bin/env node
/**
 * 从默认版路由清单生成变种源清单。
 *
 * 用法：node scripts/generate-variant-source.mjs
 * 产物：deploy/variants/source-manifest.json
 *
 * 重生成后必须没有 git diff；check-variants 用同一份 build/render 逻辑校验。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildSourceManifest,
  loadRoutes,
  renderSourceManifest,
  SOURCE_MANIFEST,
} from './variants-config.mjs';

export async function generateSourceManifest() {
  const { pages, redirects } = await loadRoutes();
  const variants = buildSourceManifest({ pages, redirects });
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
