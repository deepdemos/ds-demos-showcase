import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { compilePattern } from './variant-matcher.mjs';
import {
  buildEdgeMeta,
  BUILD_META,
  compileVariantEdge,
  EDGE_TARGETS,
} from './compile-variant-edge.mjs';
import {
  loadSourceManifest,
  VARIANT_LAYOUT,
} from './variants-config.mjs';

const manifestText = loadSourceManifest();
const artifacts = compileVariantEdge({ manifestText });

function frontendSection(config) {
  const marker = config.indexOf('    # ---- 前端（labs）：带哈希的产物可以长缓存 ----');
  assert.notEqual(marker, -1, '配置里没有前端块');
  return config.slice(marker).replace(/^}\s*$/m, '').trimEnd();
}

function normalizeIncludes(config) {
  return config
    .replaceAll('/etc/nginx/conf.d/deepdemos-security-headers.conf', '<SECURITY>')
    .replaceAll('/etc/nginx/snippets/security-headers.conf', '<SECURITY>');
}

function locationBody(config, selector) {
  const match = new RegExp(`location\\s+${selector}\\s*\\{([\\s\\S]*?)\\}`).exec(config);
  return match?.[1] ?? '';
}

test('golden：两份 nginx 配置与 build-meta 和生成器输出一致', () => {
  assert.equal(artifacts.host, readFileSync(EDGE_TARGETS.host.output, 'utf8'));
  assert.equal(artifacts.docker, readFileSync(EDGE_TARGETS.docker.output, 'utf8'));
  assert.equal(artifacts.meta, readFileSync(BUILD_META, 'utf8'));
});

test('宿主与容器配置的前端块同源，只允许 security include 不同', () => {
  assert.equal(
    normalizeIncludes(frontendSection(artifacts.host)),
    normalizeIncludes(frontendSection(artifacts.docker)),
  );
});

test('文档回退 location 带 no-cache + Vary，且不动 /assets 的 immutable', () => {
  for (const config of [artifacts.host, artifacts.docker]) {
    const spa = locationBody(config, '@spa_document');
    assert.match(spa, /try_files \/index\.html =404;/);
    assert.equal((spa.match(/Cache-Control "no-cache"/g) ?? []).length, 1);
    assert.equal((spa.match(/Vary "Cookie"/g) ?? []).length, 1);

    assert.match(locationBody(config, '=\\s+\\/'), /Cache-Control "no-cache"/);
    assert.match(locationBody(config, '=\\s+\\/index\\.html'), /Vary "Cookie"/);

    const assets = locationBody(config, VARIANT_LAYOUT.classic.assetsPrefix);
    assert.match(assets, /Cache-Control "public, max-age=31536000, immutable"/);
    assert.match(assets, /try_files \$uri =404;/);
    assert.doesNotMatch(assets, /index\.html|@spa_document/);

    const labsAssets = locationBody(config, VARIANT_LAYOUT.labs.assetsPrefix);
    assert.match(labsAssets, /Cache-Control "public, max-age=31536000, immutable"/);
    assert.match(labsAssets, /try_files \$uri =404;/);
    assert.match(locationBody(config, '=\\s+\\/labs\\/'), /Cache-Control "no-cache"/);
    assert.match(locationBody(config, '=\\s+\\/labs\\/index\\.html'), /Vary "Cookie"/);
    const labsSpa = locationBody(config, '@spa_document_labs');
    assert.match(labsSpa, /try_files \/labs\/index\.html @spa_document;/);
    assert.match(labsSpa, /Vary "Cookie"/);
    assert.match(locationBody(config, '\\/labs\\/'), /try_files \$uri \$uri\/ @spa_document_labs/);
    assert.match(locationBody(config, '=\\s+\\/'), /try_files \$uri \$spa_document_fallback;/);
    assert.match(locationBody(config, '=\\s+\\/labs\\/'), /try_files \/labs\/index\.html @spa_document;/);
    const spaPrefixes = [...config.matchAll(/location \/\s*\{([\s\S]*?)\}/g)].map((match) => match[1]);
    assert.ok(spaPrefixes.some((body) => body.includes('try_files $uri $uri/ $spa_document_fallback;')));
  }
});

test('cookie 判定表覆盖 labs 子集，未声明路由落默认版', () => {
  for (const config of [artifacts.host, artifacts.docker]) {
    assert.match(config, /map \$http_cookie \$variant_cookie \{/);
    assert.match(config, /__Host-dd_variant\|dd_variant/);
    assert.ok(config.includes(String.raw`"~^labs:\/demos\/([^/]+)$" @spa_document_labs;`));
    assert.match(config, /map "\$variant_cookie:\$uri" \$spa_document_fallback \{/);
    assert.match(config, /default @spa_document;/);
    assert.ok(!config.includes(String.raw`"~^labs:\/rankings`));
  }
});

test('裸 /_frontend 是精确匹配，不落 SPA 兜底', () => {
  for (const config of [artifacts.host, artifacts.docker]) {
    assert.match(config, /location = \/_frontend \{/);
    assert.doesNotMatch(config, /location = \/_frontend\/ \{/);
  }
});

test('buildId 只在元数据里，源清单仍没有 buildId', () => {
  const meta = JSON.parse(artifacts.meta);
  assert.match(meta.buildId, /^sha256:[0-9a-f]{16}$/);
  assert.equal(meta.variants.classic.document, '/index.html');
  assert.ok(meta.variants.classic.routeRegexes.length > 0);
  assert.equal(meta.variants.labs.document, '/labs/index.html');
  assert.ok(meta.variants.labs.routeRegexes.length > 0);
  assert.doesNotMatch(manifestText, /buildId/);
});

test('build-meta 的 routeRegexes 直接来自唯一匹配器', () => {
  const meta = buildEdgeMeta({ manifestText });
  const demos = compilePattern('/demos/:slug').regexp.source;
  assert.ok(meta.variants.classic.routeRegexes.includes(demos));
  assert.ok(meta.variants.labs.routeRegexes.includes(demos));
});

test('重新编译是确定性的（buildId 与文本不漂移）', () => {
  const again = compileVariantEdge({ manifestText });
  assert.equal(again.host, artifacts.host);
  assert.equal(again.docker, artifacts.docker);
  assert.equal(again.meta, artifacts.meta);
});

test('两份配置的非前端差异仅限上游、站点根、TLS/80 与安全头路径', () => {
  assert.match(artifacts.host, /server 127\.0\.0\.1:8080;/);
  assert.match(artifacts.docker, /server \$\{API_UPSTREAM\};/);
  assert.match(artifacts.host, /root  \/srv\/deepdemos\/web;/);
  assert.match(artifacts.docker, /root  \/usr\/share\/nginx\/html;/);
  assert.match(artifacts.host, /listen 443 ssl;/);
  assert.doesNotMatch(artifacts.docker, /listen 443|ssl_certificate/);
});

test('enabled=false：资源仍 404，文档回落默认版并带提示 cookie，兜底页不读 SPA', () => {
  const variants = JSON.parse(manifestText);
  variants.find((variant) => variant.variantId === 'labs').enabled = false;
  const disabled = compileVariantEdge({ manifestText: JSON.stringify(variants, null, 2) });

  for (const config of [disabled.host, disabled.docker]) {
    assert.match(config, /map \$variant_cookie \$variant_fallback_notice \{/);
    assert.ok(config.includes(String.raw`"~^labs!$" "labs";`));
    assert.match(config, /location @spa_document_fallback \{/);
    assert.match(config, /Set-Cookie "dd_variant_fallback=\$variant_fallback_notice/);
    assert.match(locationBody(config, VARIANT_LAYOUT.labs.assetsPrefix), /try_files \$uri =404;/);
    const page = locationBody(config, '=\\s+\\/_frontend');
    assert.match(page, /default_type text\/html/);
    assert.match(page, /X-Robots-Tag "noindex"/);
    assert.match(page, /href="\/_frontend\/classic\?next=\/"/);
    assert.doesNotMatch(page, /id="root"/);
  }
  assert.equal(JSON.parse(disabled.meta).variants.labs, undefined);
});
