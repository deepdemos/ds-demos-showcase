import assert from 'node:assert/strict';
import test from 'node:test';

import { generateSourceManifest } from './generate-variant-source.mjs';
import { buildSourceManifest, loadRoutes, renderSourceManifest } from './variants-config.mjs';

test('生成器与门禁共用同一份 build/render，且只写 variantId / routes', async () => {
  const { variants, text } = await generateSourceManifest();
  const { pages, redirects } = await loadRoutes();
  const built = buildSourceManifest({ pages, redirects });

  assert.deepEqual(variants, built);
  assert.equal(text, renderSourceManifest(built));
  assert.deepEqual(variants.map((variant) => variant.variantId), ['classic']);
  assert.deepEqual(Object.keys(variants[0]), ['variantId', 'routes']);
  assert.ok(variants[0].routes.length > 0);
  assert.equal(text.endsWith('\n'), true);
});
