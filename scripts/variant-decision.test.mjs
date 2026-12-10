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

/**
 * 判定表的状态码列。
 *
 * 最容易写错的改法是把「回退默认文档」写成 `return 302 /classic/...`：状态码对了、
 * 页面也能打开，但 URL 被改写到 /classic/ 下，两套前端的路由从此分叉，
 * §9 的「URL 不变」也就没人守了。所以这里逐块钉住：文档位置只能是 `try_files`（命中 200），
 * 不许出现 3xx，也不许自己写 Location；资源位置只能是 404。
 */
test('判定表状态码列：文档回退一律 200 文档，不许 3xx 改写 URL；资源缺失 404', () => {
  const documentLocations = [
    { selector: '@spa_document_classic' },
    { selector: '@spa_document_ghost' },
    { selector: '@spa_document_fallback' },
    { selector: '= /' },
    { selector: '= /index.html' },
    // host 配置里有两个 `location /`：80 端口的 301 跳转与 SPA 回退。
    // 判定表的是后者，用判定表变量本身认它。
    { selector: '/', predicate: (body) => body.includes('$spa_document_fallback') },
  ];
  for (const [name, config] of [
    ['host', both.host],
    ['docker', both.docker],
  ]) {
    for (const { selector, predicate } of documentLocations) {
      const body = locationBody(config, selector, predicate);
      assert.ok(body, `${name}: 找不到文档位置 ${selector}`);
      assert.doesNotMatch(
        body,
        /\breturn\s+30[12378]\b/,
        `${name}: ${selector} 用 3xx 代替了文档回退（URL 会被改写）`,
      );
      assert.doesNotMatch(
        body,
        /(^|\s)Location\s/i,
        `${name}: ${selector} 自己写了 Location（回退不许改 URL）`,
      );
      assert.match(body, /try_files\s/, `${name}: ${selector} 必须用 try_files 回退文档`);
    }

    const assets = locationBody(config, '/ghost/assets/');
    assert.match(assets, /try_files\s+\$uri\s+=404;/, `${name}: 变种资源缺失必须 404`);
  }
});
