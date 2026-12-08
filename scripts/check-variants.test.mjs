import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { checkVariants, validateSourceManifestShape, validateVariantSemantics } from './check-variants.mjs';
import { generateVariantSource } from './generate-variant-source.mjs';
import {
  REPO_ROOT,
  SOURCE_MANIFEST_REL,
  deriveVariantPaths,
  validateFrontendsConfig,
  validateVariantPaths,
} from './variants-config.mjs';

function createTempRepo({ frontends, sources }) {
  const dir = mkdtempSync(join(tmpdir(), 'variants-gate-'));
  writeFileSync(join(dir, 'frontends.json'), `${JSON.stringify(frontends, null, 2)}\n`, 'utf8');
  for (const [relDir, def] of Object.entries(sources)) {
    const abs = join(dir, relDir);
    mkdirSync(abs, { recursive: true });
    if (def.tsRoutes !== undefined) {
      const appDir = join(abs, 'src', 'app');
      mkdirSync(appDir, { recursive: true });
      writeFileSync(join(appDir, 'routes.ts'), def.tsRoutes, 'utf8');
    }
    if (def.jsonRoutes !== undefined) {
      writeFileSync(join(abs, 'routes.json'), JSON.stringify(def.jsonRoutes, null, 2), 'utf8');
    }
  }
  return {
    dir,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

const SAMPLE_DEFAULT_TS = `
export const pages = [
  { id: 'home', path: '/' },
  { id: 'demos', path: '/demos' },
  { id: 'demo-detail', path: '/demos/:slug' },
  { id: 'demo-edit', path: '/demos/:slug/edit' },
  { id: 'benchmarks-sources', path: '/benchmarks/sources' },
  { id: 'benchmarks-detail', path: '/benchmarks/:slug' },
  { id: 'not-found', path: '*' },
];
export const redirects = [
  { from: '/me', to: '/me/demos' },
  { from: '/collections/:id', to: '/me/collections/:id' },
];
`;

test('真实仓库：source-manifest 与 web/src/app/routes.ts 逐条一致，不含 * 与 buildId，且门禁通过', async () => {
  const result = await checkVariants({ root: REPO_ROOT });
  assert.equal(result.ok, true, `真实仓库门禁应通过，实际错误：${result.problems.join('; ')}`);

  const routesMod = await import(pathToFileURL(join(REPO_ROOT, 'web', 'src', 'app', 'routes.ts')).href);
  const expectedPages = routesMod.pages.map((p) => p.path).filter((p) => p !== '*');
  const expectedRedirects = routesMod.redirects.map((r) => r.from);
  const expectedSet = new Set([...expectedPages, ...expectedRedirects]);

  const manifestText = readFileSync(join(REPO_ROOT, SOURCE_MANIFEST_REL), 'utf8');
  const manifest = JSON.parse(manifestText);
  assert.equal('buildId' in manifest, false);
  assert.equal('default' in manifest, false);
  assert.equal('enabled' in manifest, false);
  assert.equal(manifest.variants.length, 1);

  const classic = manifest.variants[0];
  assert.equal(classic.variantId, 'classic');
  assert.deepEqual(Object.keys(classic).sort(), ['routes', 'variantId']);
  assert.equal(classic.routes.includes('*'), false);
  assert.equal(classic.routes.length, expectedSet.size);
  assert.deepEqual(new Set(classic.routes), expectedSet);
});

test('多变种夹具：子集变种通过，故意破坏子集关系时门禁变红', async () => {
  const repo = createTempRepo({
    frontends: {
      default: 'classic',
      enabled: ['classic', 'canary'],
      sources: {
        classic: 'web',
        canary: 'frontends/canary',
      },
    },
    sources: {
      web: { tsRoutes: SAMPLE_DEFAULT_TS },
      'frontends/canary': {
        jsonRoutes: {
          routes: ['/', '/demos/featured', '/benchmarks/sources', '*'],
          redirects: [{ from: '/collections/:id', to: '/me/collections/:id' }],
        },
      },
    },
  });

  try {
    await generateVariantSource({ root: repo.dir });
    const pass = await checkVariants({ root: repo.dir });
    assert.equal(pass.ok, true, `合法子集应通过，实际错误：${pass.problems.join('; ')}`);

    // 破坏子集关系：为 canary 加入默认版不存在的路由 /ghost 与越界段 /demos/:slug/extra
    writeFileSync(
      join(repo.dir, 'frontends', 'canary', 'routes.json'),
      JSON.stringify({ routes: ['/', '/ghost', '/demos/:slug/extra'] }, null, 2),
      'utf8',
    );
    await generateVariantSource({ root: repo.dir });
    const fail = await checkVariants({ root: repo.dir });
    assert.equal(fail.ok, false);
    assert.ok(fail.problems.some((p) => p.includes('/ghost') && p.includes('子集')));
    assert.ok(fail.problems.some((p) => p.includes('/demos/:slug/extra')));
  } finally {
    repo.cleanup();
  }
});

test('手工篡改 source-manifest.json（未重生成）或塞入禁止字段时门禁变红', async () => {
  const repo = createTempRepo({
    frontends: {
      default: 'classic',
      enabled: ['classic'],
      sources: { classic: 'web' },
    },
    sources: {
      web: { tsRoutes: SAMPLE_DEFAULT_TS },
    },
  });

  try {
    const { outPath, manifest } = await generateVariantSource({ root: repo.dir });
    assert.equal((await checkVariants({ root: repo.dir })).ok, true);

    // 篡改 1：注入 buildId / default / enabled
    const tampered = {
      buildId: 'deadbeef',
      variants: manifest.variants.map((v) => ({ ...v, default: true, enabled: true })),
    };
    writeFileSync(outPath, `${JSON.stringify(tampered, null, 2)}\n`, 'utf8');
    const badShape = await checkVariants({ root: repo.dir });
    assert.equal(badShape.ok, false);
    assert.ok(badShape.problems.some((p) => p.includes('buildId')));
    assert.ok(badShape.problems.some((p) => p.includes('default')));
    assert.ok(badShape.problems.some((p) => p.includes('enabled')));

    // 篡改 2：删掉一条 redirect 路由，导致重生成 diff 非空且默认路由不全
    const missingRedirect = {
      variants: [
        {
          variantId: 'classic',
          routes: manifest.variants[0].routes.filter((r) => r !== '/me'),
        },
      ],
    };
    writeFileSync(outPath, `${JSON.stringify(missingRedirect, null, 2)}\n`, 'utf8');
    const drift = await checkVariants({ root: repo.dir });
    assert.equal(drift.ok, false);
    assert.ok(drift.problems.some((p) => p.includes('/me')));
    assert.ok(drift.problems.some((p) => p.includes('重新生成结果不一致')));
  } finally {
    repo.cleanup();
  }
});

test('frontends.json 约束：保留字 default、未启用 default、重复 enabled、目录缺失均变红', () => {
  const repo = createTempRepo({
    frontends: { default: 'classic', enabled: ['classic'], sources: { classic: 'web' } },
    sources: { web: { tsRoutes: SAMPLE_DEFAULT_TS } },
  });

  try {
    const reserved = validateFrontendsConfig(
      { default: 'default', enabled: ['default'], sources: { default: 'web' } },
      { root: repo.dir },
    );
    assert.ok(reserved.some((p) => p.includes('保留字')));

    const notEnabled = validateFrontendsConfig(
      { default: 'classic', enabled: ['next'], sources: { classic: 'web', next: 'web' } },
      { root: repo.dir },
    );
    assert.ok(notEnabled.some((p) => p.includes('必须包含在 enabled')));

    const duplicate = validateFrontendsConfig(
      { default: 'classic', enabled: ['classic', 'classic'], sources: { classic: 'web' } },
      { root: repo.dir },
    );
    assert.ok(duplicate.some((p) => p.includes('重复')));

    const missingDir = validateFrontendsConfig(
      { default: 'classic', enabled: ['classic'], sources: { classic: 'frontends/missing' } },
      { root: repo.dir },
    );
    assert.ok(missingDir.some((p) => p.includes('不存在')));

    const invalidId = validateFrontendsConfig(
      { default: 'Classic_1', enabled: ['Classic_1'], sources: { Classic_1: 'web' } },
      { root: repo.dir },
    );
    assert.ok(invalidId.some((p) => p.includes('非法')));
  } finally {
    repo.cleanup();
  }
});

test('产物路径隔离与静态结构校验：禁止占根、禁止嵌套冲突、禁止 * 或乱序', () => {
  assert.deepEqual(deriveVariantPaths('classic'), {
    variantId: 'classic',
    artifactRoot: '/classic/',
    document: '/classic/index.html',
    assetPrefix: '/classic/assets/',
  });

  const pathProblems = validateVariantPaths([
    { variantId: 'classic', artifactRoot: '/', assetPrefix: '/assets/' },
    { variantId: 'a', artifactRoot: '/a/', assetPrefix: '/a/assets/' },
    { variantId: 'a-sub', artifactRoot: '/a/sub/', assetPrefix: '/a/sub/assets/' },
  ]);
  assert.ok(pathProblems.some((p) => p.includes('禁止占根')));
  assert.ok(pathProblems.some((p) => p.includes('禁止占 /assets/')));
  assert.ok(pathProblems.some((p) => p.includes('互相嵌套')));

  const shapeProblems = validateSourceManifestShape({
    variants: [
      { variantId: 'classic', routes: ['/benchmarks/:slug', '/benchmarks/sources', '*'] },
      { variantId: 'classic', routes: ['/'] },
    ],
  });
  assert.ok(shapeProblems.some((p) => p.includes('通配排除标记')));
  assert.ok(shapeProblems.some((p) => p.includes('顺序不规范')));
  assert.ok(shapeProblems.some((p) => p.includes('重复变种')));

  const dangling = validateVariantSemantics({
    frontends: { default: 'classic', enabled: ['classic'], sources: { classic: 'web' } },
    manifest: {
      variants: [
        { variantId: 'classic', routes: ['/'] },
        { variantId: 'orphan', routes: ['/'] },
      ],
    },
    expectedDefaultRoutes: ['/'],
  });
  assert.ok(dangling.some((p) => p.includes('orphan')));
});
