#!/usr/bin/env node
/**
 * 变种源清单生成器：web/src/app/routes.ts -> deploy/variants/source-manifest.json。
 *
 * 只写 variantId / routes。默认与启用状态是 frontends.json 的事，不在这里生成；
 * 重生成不会偷偷改变谁在线、谁是默认。
 *
 * 产物：deploy/variants/source-manifest.json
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
  const { text } = await generateSourceManifest();
  mkdirSync(dirname(SOURCE_MANIFEST), { recursive: true });
  writeFileSync(SOURCE_MANIFEST, text);
  console.log(`变种源清单已生成：${SOURCE_MANIFEST}`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  await main();
}
