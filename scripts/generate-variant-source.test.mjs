import assert from 'node:assert/strict';
import { test } from 'node:test';

import { preserveEnabled } from './generate-variant-source.mjs';

const built = [
  { variantId: 'classic', default: true, enabled: true },
  { variantId: 'labs', default: false, enabled: true },
];

test('重生成保留非默认变种的 enabled=false', () => {
  const result = preserveEnabled(
    built,
    JSON.stringify([
      { variantId: 'classic', enabled: true },
      { variantId: 'labs', enabled: false },
    ]),
  );
  assert.equal(result.find((variant) => variant.variantId === 'classic').enabled, true);
  assert.equal(result.find((variant) => variant.variantId === 'labs').enabled, false);
});

test('默认变种永远不能被旧清单带成 enabled=false', () => {
  const result = preserveEnabled(
    built,
    JSON.stringify([
      { variantId: 'classic', enabled: false },
      { variantId: 'labs', enabled: false },
    ]),
  );
  assert.equal(result.find((variant) => variant.variantId === 'classic').enabled, true);
});

test('新变种或坏清单回到默认启用', () => {
  assert.deepEqual(
    preserveEnabled(built, '{bad json').map((variant) => variant.enabled),
    [true, true],
  );
});
