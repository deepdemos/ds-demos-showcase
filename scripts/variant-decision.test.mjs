import assert from 'node:assert/strict';
import test from 'node:test';

import { compileVariantEdge } from './compile-variant-edge.mjs';
import { loadSourceManifest } from './variants-config.mjs';

/**
 * 判定表 8 行（docs/前端变种设计 §4 的契约）。
 *
 * 不去手写第二套 if/else：直接解析编译器产出的 nginx map，按 nginx 的
 * 「先匹配正则、否则 default」语义执行，再叠加文档缺失时的 fallback。
 * 这样 map 被改坏（例如不再落 @spa_document、改成 302）时测试会红，
 * 而不是只证明某段文本存在。
 */
const manifestText = loadSourceManifest();
const artifacts = compileVariantEdge({ manifestText });

function blockBody(config, head) {
  const match = new RegExp(`${head}\\s*\\{([\\s\\S]*?)\\n\\}`).exec(config);
  assert.ok(match, `配置里没有 ${head}`);
  return match[1];
}

function parseEntries(body, defaultValue) {
  const entries = [];
  for (const line of body.split('\n')) {
    const match = /^\s*"([^"]+)"\s+("[^"]*"|[^;\s]+)\s*;\s*$/.exec(line);
    if (match) entries.push({ key: match[1], value: match[2].replace(/^"|"$/g, '') });
  }
  return { entries, defaultValue };
}

function choose(entries, input) {
  for (const entry of entries.entries) {
    const { key } = entry;
    if (key.startsWith('~*')) {
      if (new RegExp(key.slice(2), 'i').test(input)) return entry.value;
    } else if (key.startsWith('~')) {
      if (new RegExp(key.slice(1)).test(input)) return entry.value;
    } else if (key === input) {
      return entry.value;
    }
  }
  return entries.defaultValue;
}

function maps(config) {
  const cookieBody = blockBody(config, 'map \\$http_cookie \\$variant_cookie');
  const documentBody = blockBody(config, 'map "\\$variant_cookie:\\$uri" \\$spa_document_fallback');
  return {
    cookie: parseEntries(cookieBody, ''),
    document: parseEntries(documentBody, '@spa_document'),
  };
}

function targetFor(config, cookie, uri) {
  const parsed = maps(config);
  const variant = choose(parsed.cookie, cookie);
  return choose(parsed.document, `${variant}:${uri}`);
}

function documentName(config, cookie, uri, artifactPresent) {
  const target = targetFor(config, cookie, uri);
  if (target === '@spa_document_labs' && !artifactPresent) return 'classic';
  if (target === '@spa_document_labs') return 'labs';
  if (target === '@spa_document' || target === '@spa_document_fallback') return 'classic';
  throw new Error(`未知文档目标 ${target}`);
}

const disabledManifest = JSON.stringify(
  JSON.parse(manifestText).map((variant) =>
    variant.variantId === 'labs' ? { ...variant, enabled: false } : variant,
  ),
);
const withoutLabsArtifact = compileVariantEdge({ manifestText: disabledManifest }).host;

test('判定表 8 行：cookie / 子集 / 缺产物 / 默认兜底 / 资源 404', () => {
  const rows = [
    {
      name: '无 cookie',
      cookie: '',
      uri: '/demos/blackhole-merge',
      artifactPresent: true,
      expected: 'classic',
    },
    {
      name: 'cookie 指向未知变种',
      cookie: 'dd_variant=unknown',
      uri: '/demos/blackhole-merge',
      artifactPresent: true,
      expected: 'classic',
    },
    {
      name: '变种 enabled=false',
      config: withoutLabsArtifact,
      cookie: 'dd_variant=labs',
      uri: '/demos/blackhole-merge',
      artifactPresent: true,
      expected: 'classic',
    },
    {
      name: 'labs 支持此路由且产物存在',
      cookie: 'dd_variant=labs',
      uri: '/demos/blackhole-merge',
      artifactPresent: true,
      expected: 'labs',
    },
    {
      name: 'labs 不支持此路由',
      cookie: 'dd_variant=labs',
      uri: '/rankings',
      artifactPresent: true,
      expected: 'classic',
    },
    {
      name: 'labs 产物目录缺失',
      cookie: 'dd_variant=labs',
      uri: '/demos/blackhole-merge',
      artifactPresent: false,
      expected: 'classic',
    },
    {
      name: '默认版也无此路由',
      cookie: '',
      uri: '/no-such-route',
      artifactPresent: true,
      expected: 'classic',
    },
    {
      name: 'labs 静态资源缺失',
      cookie: 'dd_variant=labs',
      uri: '/labs/assets/missing.js',
      artifactPresent: true,
      expected: 404,
    },
  ];

  assert.equal(rows.length, 8);
  for (const row of rows) {
    const config = row.config ?? artifacts.host;
    if (row.expected === 404) {
      const assets = /location \/labs\/assets\/ \{([\s\S]*?)\n\}/.exec(config)?.[1] ?? '';
      assert.match(assets, /try_files \$uri =404;/, `${row.name} 必须 404，不能落 SPA`);
      continue;
    }
    assert.equal(
      documentName(config, row.cookie, row.uri, row.artifactPresent),
      row.expected,
      `${row.name} 的判定不对`,
    );
  }
});

test('enabled=false 的 labs cookie 落兜底文档并写下线提示', () => {
  assert.match(withoutLabsArtifact, /map \$variant_cookie \$variant_fallback_notice \{/);
  assert.match(withoutLabsArtifact, /"~\^labs!\$" "labs";/);
  assert.match(withoutLabsArtifact, /location @spa_document_fallback \{/);
  assert.match(withoutLabsArtifact, /Set-Cookie "dd_variant_fallback=\$variant_fallback_notice/);
  assert.match(withoutLabsArtifact, /location \/labs\/assets\/ \{[\s\S]*?try_files \$uri =404;/);
});

test('文档出口不是 3xx：fallback 必须 try_files 到文档', () => {
  for (const [selector, tryFiles] of [
    ['@spa_document', 'try_files /index.html =404;'],
    ['@spa_document_labs', 'try_files /labs/index.html @spa_document;'],
  ]) {
    const body = new RegExp(`location ${selector.replace('@', '@')} \\{([\\s\\S]*?)\\n\\}`).exec(
      artifacts.host,
    )?.[1] ?? '';
    assert.match(body, new RegExp(tryFiles.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.doesNotMatch(body, /return\s+30[1238]\s/);
  }
});
