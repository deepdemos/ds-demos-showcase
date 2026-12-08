import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  compilePattern,
  compilePatterns,
  findUncoveredRoutes,
  isRouteSpaceEqual,
  matchRoute,
  normalizePattern,
  patternSubset,
  sortPatternsForMatching,
} from './variant-matcher.mjs';

test('normalizePattern：接受合法路由并规范化尾斜杠，拒绝通配与非法输入', () => {
  assert.equal(normalizePattern('/'), '/');
  assert.equal(normalizePattern('/demos/'), '/demos');
  assert.equal(normalizePattern('/demos/:slug/edit'), '/demos/:slug/edit');
  assert.equal(normalizePattern('/collections/:id'), '/collections/:id');

  for (const bad of [
    '',
    '   ',
    '*',
    '/demos/*',
    'demos',
    '//demos',
    '/demos//edit',
    '/demos?a=1',
    '/demos#top',
    '/demos\\edit',
    '/demos/:',
    '/demos/:123',
    '/demos/a:b',
    '/demos/\n',
    '/demos/foo bar',
  ]) {
    assert.throws(() => normalizePattern(bad), `期望拒绝非法 pattern：${JSON.stringify(bad)}`);
  }
});

test('字面量优先于 :param：/benchmarks/sources 命中字面量而非 :slug', () => {
  // 故意把 :slug 排在字面量前面，验证排序与匹配器均保证字面量优先。
  const routes = ['/benchmarks/:slug', '/benchmarks/sources', '/benchmarks/overview'];
  const sorted = sortPatternsForMatching(routes);
  assert.deepEqual(sorted, ['/benchmarks/overview', '/benchmarks/sources', '/benchmarks/:slug']);

  assert.equal(matchRoute(routes, '/benchmarks/sources'), '/benchmarks/sources');
  assert.equal(matchRoute(routes, '/benchmarks/overview'), '/benchmarks/overview');
  assert.equal(matchRoute(routes, '/benchmarks/swe-bench'), '/benchmarks/:slug');
});

test('段尾锚定：/demos/x/edit 不被 /demos/:slug 吞，/admin/models/list 不被 /admin/models 吞', () => {
  assert.equal(matchRoute(['/demos/:slug'], '/demos/x'), '/demos/:slug');
  assert.equal(matchRoute(['/demos/:slug'], '/demos/x/edit'), null);
  assert.equal(matchRoute(['/demos/:slug', '/demos/:slug/edit'], '/demos/x/edit'), '/demos/:slug/edit');
  assert.equal(matchRoute(['/demos/:slug', '/demos/:slug/edit'], '/demos/x/edit/extra'), null);

  assert.equal(matchRoute(['/admin/models'], '/admin/models'), '/admin/models');
  assert.equal(matchRoute(['/admin/models'], '/admin/models/list'), null);
  assert.equal(matchRoute(['/admin/models'], '/admin/models-v2'), null);
});

test('带参数的 redirect（:id）只吃一段且段尾锚定', () => {
  const compiled = compilePattern('/collections/:id');
  assert.equal(compiled.regexSource, '^/collections/[^/]+$');

  assert.equal(matchRoute([compiled], '/collections/42'), '/collections/:id');
  assert.equal(matchRoute([compiled], '/collections/abc-123'), '/collections/:id');
  assert.equal(matchRoute([compiled], '/collections/42/items'), null);
  assert.equal(matchRoute([compiled], '/collections/'), null);
  assert.equal(matchRoute([compiled], '/collections'), null);
});

test('compilePattern 正确转义字面量中的正则元字符并精确锚定根路径', () => {
  const root = compilePattern('/');
  assert.equal(root.regexSource, '^/$');
  assert.equal(root.regex.test('/'), true);
  assert.equal(root.regex.test('/demos'), false);

  const dotted = compilePattern('/v1.0/status');
  assert.equal(dotted.regex.test('/v1.0/status'), true);
  assert.equal(dotted.regex.test('/v1X0/status'), false);

  const compiled = compilePatterns(['/benchmarks/:slug', '/benchmarks/sources']);
  assert.equal(compiled[0].pattern, '/benchmarks/sources');
  assert.equal(compiled[1].pattern, '/benchmarks/:slug');
});

test('patternSubset：正确判定单条与集合语义子集（含参数重命名与越界拒绝）', () => {
  const defaultRoutes = ['/', '/demos', '/demos/:slug', '/demos/:slug/edit', '/collections/:id'];

  // 字面量被 :param 覆盖
  assert.equal(patternSubset('/demos/featured', '/demos/:slug'), true);
  // 参数名不同但段结构一致
  assert.equal(patternSubset('/demos/:id', '/demos/:slug'), true);
  assert.equal(patternSubset('/collections/:collectionId', defaultRoutes), true);
  // 多段 / 越界路由不是子集
  assert.equal(patternSubset('/demos/:slug/extra', defaultRoutes), false);
  assert.equal(patternSubset('/ghost', defaultRoutes), false);
  // :param 不能被单个字面量覆盖
  assert.equal(patternSubset('/demos/:slug', ['/demos/featured']), false);

  assert.equal(patternSubset(['/', '/demos/featured', '/collections/:id'], defaultRoutes), true);
  assert.deepEqual(findUncoveredRoutes(['/', '/ghost', '/demos/:slug/extra'], defaultRoutes), [
    '/demos/:slug/extra',
    '/ghost',
  ]);
  assert.equal(
    isRouteSpaceEqual(['/', '/demos/:id'], ['/', '/demos/:slug']),
    true,
  );
  assert.equal(isRouteSpaceEqual(['/'], ['/', '/demos']), false);
});
