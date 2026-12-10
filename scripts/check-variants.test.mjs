import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildSourceManifest,
  buildVariantLayout,
  collectDefaultUrlSpace,
  renderSourceManifest,
  variantLayout,
} from './variants-config.mjs';
import { checkVariants } from './check-variants.mjs';

const pages = [
  { path: '/' },
  { path: '/about' },
  { path: '/demos' },
  { path: '/demos/:slug' },
  { path: '/' },
  { path: '/login' },
  { path: '/models' },
  { path: '/models/:slug' },
  { path: '/rankings' },
  { path: '*' },
];
const redirects = [{ from: '/admin' }, { from: '/me' }];
const built = buildSourceManifest({ pages, redirects });
const manifestText = renderSourceManifest(built);
const frontends = {
  default: 'classic',
  enabled: ['classic'],
  sources: { classic: 'web' },
};
const frontendsText = JSON.stringify(frontends);

function run({ manifest = manifestText, config = frontendsText, exists = () => true } = {}) {
  return checkVariants({ manifestText: manifest, frontendsText: config, pages, redirects, exists });
}

test('真实 fixture：default / enabled / 每套 /<id>/ 都合法', () => {
  const result = run();
  assert.equal(result.ok, true, result.problems.join('; '));
  assert.equal(result.frontends.default, 'classic');
  assert.deepEqual(result.frontends.enabled, ['classic']);
  assert.deepEqual(result.variants.map((variant) => variant.variantId), ['classic']);
});

test('源清单不再带 default / enabled（角色只属于 frontends.json）', () => {
  const withRoles = structuredClone(built);
  withRoles[0].default = true;
  const result = run({ manifest: renderSourceManifest(withRoles) });
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((problem) => problem.includes('default/enabled 属于 frontends.json')));
});

test('default 必须在 enabled 内', () => {
  const config = JSON.stringify({ ...frontends, default: 'ghost' });
  const result = run({ config });
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((problem) => problem.includes('default 必须在 enabled 内')));
});

test('enabled 不允许重复', () => {
  const config = JSON.stringify({ ...frontends, enabled: ['classic', 'classic'] });
  const result = run({ config });
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((problem) => problem.includes('enabled 有重复项')));
});

test('启用了源清单里不存在的变种要红', () => {
  const config = JSON.stringify({
    ...frontends,
    enabled: ['classic', 'ghost'],
    sources: { ...frontends.sources, ghost: 'frontends/ghost' },
  });
  const result = run({ config });
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((problem) => problem.includes('启用了源清单里不存在的变种：ghost')));
});

test('源码目录必须真实存在，且不能跳出仓库', () => {
  const missing = run({ exists: (path) => path !== 'web' });
  assert.equal(missing.ok, false);
  assert.ok(missing.problems.some((problem) => problem.includes('源码目录不存在：web')));

  const escaping = run({
    config: JSON.stringify({ ...frontends, sources: { classic: '../web' } }),
  });
  assert.equal(escaping.ok, false);
  assert.ok(escaping.problems.some((problem) => problem.includes('不能跳出仓库：../web')));
});

test('源清单必须与重新生成的结果逐字一致', () => {
  const stale = structuredClone(built);
  stale[0].routes = stale[0].routes.filter((route) => route !== '/rankings');
  const result = run({ manifest: renderSourceManifest(stale) });
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((problem) => problem.includes('源清单与重新生成的结果不一致')));
});

test('默认变种的 routes 必须等于完整 URL 空间', () => {
  const missing = structuredClone(built);
  missing[0].routes = missing[0].routes.filter((route) => route !== '/admin');
  const result = run({ manifest: renderSourceManifest(missing) });
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((problem) => problem.includes('默认变种 classic 的 routes 必须等于完整 URL 空间')));
});

test('frontends.json 字段必须恰好是 default / enabled / sources', () => {
  const result = run({ config: JSON.stringify({ ...frontends, extra: true }) });
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((problem) => problem.includes('字段必须恰好是')));
});

test('id 重复、routes 乱序、保留字都要红', () => {
  const duplicate = structuredClone(built);
  duplicate.push({ variantId: 'classic', routes: [...built[0].routes] });
  const duplicateResult = run({ manifest: renderSourceManifest(duplicate) });
  assert.equal(duplicateResult.ok, false);
  assert.ok(duplicateResult.problems.some((problem) => problem.includes('变种 id 重复：classic')));

  const unsorted = structuredClone(built);
  unsorted[0].routes = [...unsorted[0].routes].reverse();
  const unsortedResult = run({ manifest: renderSourceManifest(unsorted) });
  assert.equal(unsortedResult.ok, false);
  assert.ok(unsortedResult.problems.some((problem) => problem.includes('routes 未按稳定顺序排序')));

  const reserved = run({ config: JSON.stringify({ ...frontends, default: 'default' }) });
  assert.equal(reserved.ok, false);
  assert.ok(reserved.problems.some((problem) => problem.includes('保留字')));
});

test('URL 空间：去 *、去重、稳定排序、计入 redirects.from', () => {
  const space = collectDefaultUrlSpace(pages, redirects);
  assert.ok(!space.includes('*'));
  assert.equal(new Set(space).size, space.length);
  assert.deepEqual(space, [...space].sort());
  assert.ok(space.includes('/admin'));
  assert.ok(space.includes('/me'));
});

test('布局是 id 的纯函数：/<id>/ 与 /<id>/assets/', () => {
  assert.deepEqual(variantLayout('classic'), { artifactRoot: '/classic/', assetsPrefix: '/classic/assets/' });
  const layout = buildVariantLayout(['classic', 'ghost']);
  assert.equal(layout.ghost.artifactRoot, '/ghost/');
  assert.equal(layout.ghost.assetsPrefix, '/ghost/assets/');
});
