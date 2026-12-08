import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { COOKIE_SPEC, FRONTEND_SWITCH_GO, checkVariantsCookie } from './check-variants-cookie.mjs';

test('当前仓库 cookie.json 与 Go 实现一致 → 绿', () => {
  const res = checkVariantsCookie({
    cookieSpecText: readFileSync(COOKIE_SPEC, 'utf8'),
    goSource: readFileSync(FRONTEND_SWITCH_GO, 'utf8'),
  });
  assert.equal(res.ok, true, res.problems.join('; '));
});

test('prodName 漂移 → 红', () => {
  const spec = JSON.parse(readFileSync(COOKIE_SPEC, 'utf8'));
  spec.prodName = '__Host-other';
  const res = checkVariantsCookie({
    cookieSpecText: JSON.stringify(spec),
    goSource: readFileSync(FRONTEND_SWITCH_GO, 'utf8'),
  });
  assert.equal(res.ok, false);
  assert.ok(res.problems.some((p) => p.includes('variantCookieProdName')));
});

test('valueMaxLength 漂移 → 红', () => {
  const spec = JSON.parse(readFileSync(COOKIE_SPEC, 'utf8'));
  spec.valueMaxLength = 32;
  const res = checkVariantsCookie({
    cookieSpecText: JSON.stringify(spec),
    goSource: readFileSync(FRONTEND_SWITCH_GO, 'utf8'),
  });
  assert.equal(res.ok, false);
  assert.ok(res.problems.some((p) => p.includes('valueMaxLength')));
});

test('devName 误带 __Host- → 红', () => {
  const spec = JSON.parse(readFileSync(COOKIE_SPEC, 'utf8'));
  spec.devName = '__Host-dd_variant';
  const res = checkVariantsCookie({
    cookieSpecText: JSON.stringify(spec),
    goSource: readFileSync(FRONTEND_SWITCH_GO, 'utf8'),
  });
  assert.equal(res.ok, false);
  assert.ok(res.problems.some((p) => p.includes('devName')));
});
