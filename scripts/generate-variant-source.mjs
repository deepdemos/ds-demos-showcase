#!/usr/bin/env node
/**
 * 变种源清单生成器：从 frontends.json 指向的各前端路由源生成
 * `deploy/variants/source-manifest.json`。
 *
 * 只输出 `variantId` 与规范排序后的 `routes`，不写入 `default` / `enabled` / `buildId`；
 * 重复执行必须保持 `git diff` 为空（docs/前端变种设计.md §7）。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  REPO_ROOT,
  SOURCE_MANIFEST_REL,
  buildSourceManifest,
  serializeSourceManifest,
} from './variants-config.mjs';

export async function generateVariantSource({ root = REPO_ROOT } = {}) {
  const manifest = await buildSourceManifest({ root });
  const text = serializeSourceManifest(manifest);
  const outPath = join(root, SOURCE_MANIFEST_REL);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, text, 'utf8');
  return { manifest, text, outPath };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const { manifest } = await generateVariantSource();
  const summary = manifest.variants.map((v) => `${v.variantId}=${v.routes.length}`).join(' · ');
  console.log(`变种源清单已生成：${summary}`);
}
