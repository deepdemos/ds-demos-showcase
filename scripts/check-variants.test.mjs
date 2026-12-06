import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  buildSourceManifest,
  collectDefaultUrlSpace,
  loadRoutes,
  loadSourceManifest,
  renderSourceManifest,
  VARIANT_LAYOUT,
} from './variants-config.mjs';
import { checkVariants } from './check-variants.mjs';

const pages = [
  { path: '/' },
  { path: '/demos' },
  { path: '/demos/:slug' },
  { path: '/demos/:slug/edit' },
  { path: '/models' },
  { path: '/models/:slug' },
  { path: '/login' },
  { path: '/admin/models' },
  { path: '*' },
];
const redirects = [
  { from: '/me', to: '/demos' },
  { from: '/collections/:id', to: '/me/collections/:id' },
];

const fixture = () => buildSourceManifest({ pages, redirects });
const fixtureText = () => renderSourceManifest(fixture());
const run = (manifestText = fixtureText(), over = {}) =>
  checkVariants({ manifestText, pages, redirects, ...over });

test('合法清单 → 绿', () => {
  const result = run();
  assert.equal(result.ok, true, result.problems.join('; '));
  assert.equal(result.variants.length, 2);
  assert.equal(result.variants[0].default, true);
});

test('重新生成后文本有任何漂移 → 红', () => {
  const result = run(fixtureText() + ' ');
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((problem) => problem.includes('重新生成')));
});

test('变种多出一条默认版没有的路由 → 红', () => {
  const variants = fixture();
  variants[1].routes.push('/labs-only');
  variants[1].routes.sort();
  const result = run(renderSourceManifest(variants));
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((problem) => problem.includes('/labs-only') && problem.includes('不在默认版')));
});

test('两个 default: true → 红', () => {
  const variants = fixture();
  variants[1].default = true;
  const result = run(renderSourceManifest(variants));
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((problem) => problem.includes('恰好有一个')));
});

test('漏掉已登记变种 → 红', () => {
  const variants = fixture().filter((variant) => variant.variantId !== 'labs');
  const result = run(renderSourceManifest(variants));
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((problem) => problem.includes('缺少变种 labs')));
});

test('未知变种 id → 红', () => {
  const variants = fixture();
  variants[1].variantId = 'labs2';
  const result = run(renderSourceManifest(variants));
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((problem) => problem.includes('labs2') && problem.includes('产物布局')));
});

test('字段里混入 buildId → 红', () => {
  const variants = fixture();
  variants[0].buildId = '941798f83034';
  const result = run(renderSourceManifest(variants));
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((problem) => problem.includes('buildId')));
});

test('资源前缀冲突 → 红', () => {
  const layout = {
    ...VARIANT_LAYOUT,
    labs: { artifactRoot: '/labs/', assetsPrefix: '/assets/' },
  };
  const result = run(fixtureText(), { layout });
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((problem) => problem.includes('资源前缀冲突')));
});

test('routes 未排序 → 红', () => {
  const variants = fixture();
  variants[0].routes.reverse();
  const result = run(renderSourceManifest(variants));
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((problem) => problem.includes('稳定顺序')));
});

test('真实仓库：清单覆盖 pages 去 * + redirects.from，且无 * / buildId', async () => {
  const routes = await loadRoutes();
  const manifestText = loadSourceManifest();
  const result = checkVariants({ manifestText, ...routes });
  assert.equal(result.ok, true, result.problems.join('; '));

  const expected = collectDefaultUrlSpace(routes.pages, routes.redirects);
  const classic = result.variants.find((variant) => variant.variantId === 'classic');
  assert.deepEqual(classic.routes, expected);
  assert.equal(expected.length, routes.pages.filter((page) => page.path !== '*').length + routes.redirects.length);
  assert.ok(expected.includes('/me'));
  assert.ok(expected.includes('/collections/:id'));
  assert.ok(!expected.includes('*'));
  assert.ok(!Object.hasOwn(classic, 'buildId'));

  const labs = result.variants.find((variant) => variant.variantId === 'labs');
  assert.ok(labs.routes.length > 0);
  assert.ok(labs.routes.length < classic.routes.length);
});

test('非默认变种 enabled=false 是合法下线状态', () => {
  const variants = fixture();
  variants[1].enabled = false;
  const result = run(renderSourceManifest(variants));
  assert.equal(result.ok, true, result.problems.join('; '));
});

test('默认变种不能 enabled=false', () => {
  const variants = fixture();
  variants[0].enabled = false;
  const result = run(renderSourceManifest(variants));
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((problem) => problem.includes('默认版不能下线')));
});
