import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { compileVariantEdge } from './compile-variant-edge.mjs';
import { FRONTENDS_CONFIG, loadSourceManifest } from './variants-config.mjs';

/**
 * 判定表 §9 的表驱动锁定。
 *
 * 当前只有 classic，所以用一个**合成变种** `ghost` 把「有第二套前端」的八行都走一遍：
 * 不引入真实前端、不碰仓库数据，只证明编译出来的边缘配置对每一行的判定是对的。
 * 两产物 e2e 仍暂缓（没有第二套真实产物）。
 */
const classicManifest = JSON.parse(loadSourceManifest());
const twoManifest = [...classicManifest, { variantId: 'ghost', routes: ['/ghost', '/demos/:slug'] }];
const classicConfig = readFileSync(FRONTENDS_CONFIG, 'utf8');
const bothConfig = JSON.stringify({
  default: 'classic',
  enabled: ['classic', 'ghost'],
  sources: { classic: 'web', ghost: 'frontends/ghost' },
});

const both = compileVariantEdge({ manifestText: JSON.stringify(twoManifest), frontendsText: bothConfig });
const disabled = compileVariantEdge({ manifestText: JSON.stringify(twoManifest), frontendsText: classicConfig });

function locationBody(config, selector, predicate = () => true) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`location\\s+${escaped}\\s*\\{([\\s\\S]*?)\\}`, 'g');
  for (const match of config.matchAll(re)) {
    if (predicate(match[1])) return match[1];
  }
  return '';
}

test('判定表 1/2 行：无 cookie 或值未知/非法 → 默认文档', () => {
  for (const config of [both.host, both.docker]) {
    assert.match(config, /map \$http_cookie \$variant_cookie \{\s*default "";/);
    assert.match(config, /map "\$variant_cookie:\$uri" \$spa_document_fallback \{\s*default @spa_document_classic;/);
    assert.match(locationBody(config, '= /'), /try_files \/__spa_document_missing__ \$spa_document_fallback;/);
    assert.match(locationBody(config, '= /index.html'), /try_files \/__spa_document_missing__ \$spa_document_fallback;/);
  }
});

test('判定表 3 行：cookie 指向 enabled=false 的变种 → 回退提示 + 兜底页', () => {
  for (const config of [disabled.host, disabled.docker]) {
    assert.match(config, /"~\*\(\?:\^\|;\\s\*\)\(\?:__Host-dd_variant\|dd_variant\)=ghost\(\?:;\|\$\)" "ghost!";/);
    assert.match(config, /"~\^ghost!:" @spa_document_fallback;/);
    assert.match(config, /map \$variant_cookie \$variant_fallback_notice \{[\s\S]*"~\^ghost!\$" "ghost";/);
    assert.match(locationBody(config, '/ghost/assets/'), /try_files \$uri =404;/);
    assert.match(locationBody(config, '/ghost/'), /return 404;/);
    const fallback = locationBody(config, '@spa_document_fallback');
    assert.match(fallback, /Set-Cookie "dd_variant_fallback=\$variant_fallback_notice/);
    assert.match(fallback, /try_files \/classic\/index\.html =404;/);
  }
});

test('判定表 4 行：cookie 指向受支持变种且产物存在 → 变种文档', () => {
  for (const config of [both.host, both.docker]) {
    assert.ok(config.includes(String.raw`"~^ghost:\/ghost$" @spa_document_ghost;`));
    assert.match(locationBody(config, '= /ghost/'), /try_files \/ghost\/index\.html @spa_document_classic;/);
    assert.match(locationBody(config, '= /ghost/index.html'), /try_files \/ghost\/index\.html @spa_document_classic;/);
    assert.match(locationBody(config, '@spa_document_ghost'), /try_files \/ghost\/index\.html @spa_document_classic;/);
  }
});

test('判定表 5 行：变种不支持当前路由 → URL 不变、落默认文档', () => {
  for (const config of [both.host, both.docker]) {
    assert.ok(config.includes(String.raw`"~^ghost:\/demos\/([^/]+)$" @spa_document_ghost;`));
    assert.doesNotMatch(config, /ghost:\/rankings/);
    assert.doesNotMatch(config, /ghost:\/submit/);
    assert.match(config, /location \/ \{[\s\S]*?try_files \$uri \$uri\/ \$spa_document_fallback;/);
  }
});

test('判定表 6 行：变种产物缺失 → 回退默认文档（不是 404）', () => {
  for (const config of [both.host, both.docker]) {
    const named = locationBody(config, '@spa_document_ghost');
    assert.match(named, /try_files \/ghost\/index\.html @spa_document_classic;/);
    assert.doesNotMatch(named, /=\s*404/);
  }
});

test('判定表 7 行：默认也没有该路由 → 默认文档（SPA 404 页，由前端渲染）', () => {
  for (const config of [both.host, both.docker]) {
    const classicNamed = locationBody(config, '@spa_document_classic');
    assert.match(classicNamed, /try_files \/classic\/index\.html =404;/);
    assert.match(locationBody(config, '= /'), /\$spa_document_fallback/);
  }
});

test('判定表 8 行：变种静态资源缺失 → 404，不回退默认同名资源', () => {
  for (const config of [both.host, both.docker]) {
    const assets = locationBody(config, '/ghost/assets/');
    assert.match(assets, /try_files \$uri =404;/);
    assert.doesNotMatch(assets, /@spa_document|index\.html/);
  }
});
