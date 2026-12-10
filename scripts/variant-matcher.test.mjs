import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  compilePattern,
  matchPattern,
  matchRoute,
  normalizePattern,
  patternSubset,
} from './variant-matcher.mjs';

test('字面量优先于参数段，且与传入顺序无关', () => {
  const patterns = ['/benchmarks/:slug', '/benchmarks/sources'];
  assert.equal(matchRoute('/benchmarks/sources', patterns).pattern, '/benchmarks/sources');
  assert.equal(matchRoute('/benchmarks/sources', [...patterns].reverse()).pattern, '/benchmarks/sources');
  assert.equal(matchRoute('/benchmarks/other', patterns).pattern, '/benchmarks/:slug');
});

test('/demos/x/edit 不被 /demos/:slug 吞掉', () => {
  assert.equal(matchRoute('/demos/x/edit', ['/demos/:slug']), null);
  assert.deepEqual(matchRoute('/demos/x/edit', ['/demos/:slug', '/demos/:slug/edit']), {
    pattern: '/demos/:slug/edit',
    params: { slug: 'x' },
  });
});

test('/admin/models/list 不被 /admin/models 吞掉', () => {
  assert.equal(matchPattern('/admin/models/list', '/admin/models'), null);
  assert.equal(matchRoute('/admin/models/list', ['/admin/models']), null);
});

test('带参数的 redirect 也只吃一段', () => {
  assert.deepEqual(matchPattern('/collections/42', '/collections/:id'), { id: '42' });
  assert.equal(matchPattern('/collections/42/items', '/collections/:id'), null);
  assert.equal(matchRoute('/collections/42/items', ['/collections/:id']), null);
});

test('段尾锚定：/demos 不命中 /demos/x', () => {
  assert.ok(matchPattern('/demos', '/demos'));
  assert.equal(matchPattern('/demos/x', '/demos'), null);
  assert.equal(matchPattern('/demosx', '/demos'), null);
});

test('pattern 规范化只有一个写法', () => {
  assert.equal(normalizePattern('/demos/'), '/demos');
  assert.throws(() => normalizePattern('//demos'), /连续斜杠/);
  assert.equal(normalizePattern('/'), '/');
  assert.equal(normalizePattern('*'), '*');
  assert.throws(() => normalizePattern('demos'), /必须以 \/ 开头/);
  assert.throws(() => normalizePattern('/demos/*'), /通配符/);
  assert.throws(() => normalizePattern('/demos/:slug:extra'), /参数段/);
});

test('compilePattern 是唯一正则来源，参数顺序稳定', () => {
  const compiled = compilePattern('/classifications/:dimension/:slug');
  assert.deepEqual(compiled.keys, ['dimension', 'slug']);
  assert.equal(compiled.regexp.test('/classifications/genre/rpg'), true);
  assert.equal(compiled.regexp.test('/classifications/genre'), false);
});

test('查询串与 hash 不参与匹配', () => {
  assert.deepEqual(matchPattern('/demos/x?tab=prompt#top', '/demos/:slug'), { slug: 'x' });
});

test('patternSubset 按 URL 语义判断子集', () => {
  assert.equal(patternSubset('/demos/x', '/demos/:slug'), true);
  assert.equal(patternSubset('/demos/:id', '/demos/:slug'), true);
  assert.equal(patternSubset('/demos/:slug', '/demos/x'), false);
  assert.equal(patternSubset('/demos/:slug/edit', '/demos/:slug'), false);
  assert.equal(patternSubset('/ghost-only', '/'), false);
  assert.equal(patternSubset('/anything', '*'), true);
});
