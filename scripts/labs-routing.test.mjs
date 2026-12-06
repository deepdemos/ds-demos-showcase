import assert from 'node:assert/strict';
import test from 'node:test';

import { demoSlugFromPath } from '../frontends/labs/src/path.js';

test('labs 从 cookie 路由识别作品详情', () => {
  assert.equal(demoSlugFromPath('/demos/blackhole-merge'), 'blackhole-merge');
  assert.equal(demoSlugFromPath('/demos/a%20b'), 'a b');
});

test('labs 直接入口也识别作品详情', () => {
  assert.equal(demoSlugFromPath('/labs/demos/blackhole-merge'), 'blackhole-merge');
});

test('非详情路径不误判', () => {
  assert.equal(demoSlugFromPath('/'), null);
  assert.equal(demoSlugFromPath('/demos'), null);
  assert.equal(demoSlugFromPath('/demos/abc/edit'), null);
  assert.equal(demoSlugFromPath('/rankings'), null);
});
