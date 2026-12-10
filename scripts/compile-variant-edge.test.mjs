import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { compilePattern } from './variant-matcher.mjs';
import { buildEdgeMeta, BUILD_META, compileVariantEdge, EDGE_TARGETS } from './compile-variant-edge.mjs';
import { FRONTENDS_CONFIG, loadSourceManifest } from './variants-config.mjs';

const manifestText = loadSourceManifest();
const frontendsText = readFileSync(FRONTENDS_CONFIG, 'utf8');
const artifacts = compileVariantEdge({ manifestText, frontendsText });

function frontendSection(config) {
  const marker = config.indexOf('    # ---- 前端（classic）：带哈希的产物可以长缓存 ----');
  assert.notEqual(marker, -1, '配置里没有 classic 前端块');
  return config.slice(marker).replace(/^}\s*$/m, '').trimEnd();
}

function normalizeIncludes(config) {
  return config
    .replaceAll('/etc/nginx/conf.d/deepdemos-security-headers.conf', '<SECURITY>')
    .replaceAll('/etc/nginx/snippets/security-headers.conf', '<SECURITY>');
}

function locationBody(config, selector, predicate = () => true) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`location\\s+${escaped}\\s*\\{([\\s\\S]*?)\\}`, 'g');
  for (const match of config.matchAll(re)) {
    if (predicate(match[1])) return match[1];
  }
  return '';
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

test('根文档 / 与 /index.html 不读磁盘，走 cookie 判定表', () => {
  for (const config of [artifacts.host, artifacts.docker]) {
    for (const selector of ['= /', '= /index.html']) {
      const body = locationBody(config, selector);
      assert.match(body, /try_files \/__spa_document_missing__ \$spa_document_fallback;/);
      assert.match(body, /Cache-Control "no-cache"/);
      assert.match(body, /Vary "Cookie"/);
    }
    assert.match(config, /absolute_redirect off;/);
    const spa = locationBody(config, '/', (body) => /try_files/.test(body));
    assert.match(spa, /try_files \$uri \$uri\/ \$spa_document_fallback;/);
    assert.match(spa, /Cache-Control "no-cache"/);
    assert.match(spa, /Vary "Cookie"/);
  }
});

test('每套前端都有自己的 /<id>/ 文档与 /<id>/assets/ 资源', () => {
  for (const config of [artifacts.host, artifacts.docker]) {
    assert.match(locationBody(config, '= /classic/'), /Cache-Control "no-cache"/);
    assert.match(locationBody(config, '= /classic/index.html'), /Vary "Cookie"/);
    const named = locationBody(config, '@spa_document_classic');
    assert.match(named, /try_files \/classic\/index\.html =404;/);
    const assets = locationBody(config, '/classic/assets/');
    assert.match(assets, /Cache-Control "public, max-age=31536000, immutable"/);
    assert.match(assets, /try_files \$uri =404;/);
    assert.doesNotMatch(assets, /index\.html|@spa_document/);
    assert.match(locationBody(config, '/classic/'), /try_files \$uri \$uri\/ =404;/);
  }
});

test('只有 classic 时 cookie 判定表退化为“总是默认”，且不残留变种条目', () => {
  for (const config of [artifacts.host, artifacts.docker]) {
    assert.match(config, /map \$http_cookie \$variant_cookie \{\s*default "";/);
    assert.match(config, /map "\$variant_cookie:\$uri" \$spa_document_fallback \{\s*default @spa_document_classic;/);
    assert.doesNotMatch(config, /~\^\(\?:\^\|;\\s*\)/);
  }
});

test('裸 /_frontend 是精确匹配，不落 SPA 兜底；别名 302 到当前 default', () => {
  for (const config of [artifacts.host, artifacts.docker]) {
    assert.match(config, /location = \/_frontend \{/);
    assert.doesNotMatch(config, /location = \/_frontend\/ \{/);
    assert.match(locationBody(config, '= /_frontend'), /href="\/_frontend\/default\?next=\/"/);
    assert.match(
      locationBody(config, '= /_frontend/default'),
      /return 302 \/_frontend\/classic\$is_args\$args;/,
    );
  }
});

test('old /assets/* 只保留一个发布周期的 308 兼容跳转', () => {
  for (const config of [artifacts.host, artifacts.docker]) {
    assert.match(locationBody(config, '/assets/'), /return 308 \/classic\$request_uri;/);
  }
});

test('buildId 只在元数据里，源清单仍没有 buildId', () => {
  const meta = JSON.parse(artifacts.meta);
  assert.match(meta.buildId, /^sha256:[0-9a-f]{16}$/);
  assert.equal(meta.variants.classic.artifactRoot, '/classic/');
  assert.equal(meta.variants.classic.document, '/classic/index.html');
  assert.ok(meta.variants.classic.routeRegexes.length > 0);
  assert.deepEqual(Object.keys(meta.variants), ['classic']);
  assert.doesNotMatch(manifestText, /buildId/);
  assert.doesNotMatch(manifestText, /"default"|"enabled"/);
});

test('build-meta 的 routeRegexes 直接来自唯一匹配器', () => {
  const meta = buildEdgeMeta({ manifestText, frontendsText });
  assert.ok(meta.variants.classic.routeRegexes.includes(compilePattern('/demos/:slug').regexp.source));
});

test('重新编译是确定性的（buildId 与文本不漂移）', () => {
  const again = compileVariantEdge({ manifestText, frontendsText });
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

test('enabled=false 的变种：资源 404、文档回退默认、提示 cookie、兜底页不读 SPA', () => {
  const manifest = JSON.parse(manifestText);
  const withGhost = [...manifest, { variantId: 'ghost', routes: ['/ghost'] }];
  const disabled = compileVariantEdge({
    manifestText: JSON.stringify(withGhost),
    frontendsText,
  });

  for (const config of [disabled.host, disabled.docker]) {
    assert.match(config, /map \$variant_cookie \$variant_fallback_notice \{/);
    assert.ok(config.includes('"~^ghost!$" "ghost";'));
    assert.match(locationBody(config, '@spa_document_fallback'), /Set-Cookie "dd_variant_fallback=\$variant_fallback_notice/);
    assert.match(locationBody(config, '@spa_document_fallback'), /try_files \/classic\/index\.html =404;/);
    assert.match(locationBody(config, '/ghost/assets/'), /try_files \$uri =404;/);
    assert.match(locationBody(config, '/ghost/'), /return 404;/);
    const page = locationBody(config, '= /_frontend');
    assert.match(page, /default_type text\/html/);
    assert.match(page, /X-Robots-Tag "noindex"/);
    assert.match(page, /href="\/_frontend\/default\?next=\/"/);
    assert.doesNotMatch(page, /id="root"/);
  }
  assert.equal(JSON.parse(disabled.meta).variants.ghost, undefined);
});

test('e2e 目标覆盖：listen 与 API 上游只接受合法格式', () => {
  const compile = (docker) =>
    compileVariantEdge({
      manifestText,
      frontendsText,
      targets: { ...EDGE_TARGETS, docker: { ...EDGE_TARGETS.docker, ...docker } },
    });

  assert.doesNotThrow(() => compile({ listen: '127.0.0.1:18081', apiUpstream: '127.0.0.1:8080' }));
  for (const listen of ['', '80x', '127.0.0.1:', '127.0.0.1:99999', 'http://127.0.0.1:8081']) {
    assert.throws(() => compile({ listen }), /listen/, `listen=${listen}`);
  }
  for (const apiUpstream of ['', '8080', 'http://127.0.0.1:8080', '127.0.0.1', '127.0.0.1:0', '127.0.0.1:8080/x']) {
    assert.throws(() => compile({ apiUpstream }), /API 上游/, `api=${apiUpstream}`);
  }
});
