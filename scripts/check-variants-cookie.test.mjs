import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  COOKIE_SPEC,
  EDGE_COMPILER,
  FRONTEND_SWITCH_GO,
  WEB_FALLBACK,
  checkVariantsCookie,
} from './check-variants-cookie.mjs';

/** 每条用例只坏一处；其余三份输入始终取仓库里的真实文件。 */
function inputs(overrides = {}) {
  return {
    cookieSpecText: readFileSync(COOKIE_SPEC, 'utf8'),
    goSource: readFileSync(FRONTEND_SWITCH_GO, 'utf8'),
    webFallbackSource: readFileSync(WEB_FALLBACK, 'utf8'),
    edgeSource: readFileSync(EDGE_COMPILER, 'utf8'),
    ...overrides,
  };
}

test('当前仓库 cookie.json、Go 实现与回退回执一致 → 绿', () => {
  const res = checkVariantsCookie(inputs());
  assert.equal(res.ok, true, res.problems.join('; '));
});

test('prodName 漂移 → 红', () => {
  const spec = JSON.parse(readFileSync(COOKIE_SPEC, 'utf8'));
  spec.prodName = '__Host-other';
  const res = checkVariantsCookie(inputs({ cookieSpecText: JSON.stringify(spec) }));
  assert.equal(res.ok, false);
  assert.ok(res.problems.some((p) => p.includes('variantCookieProdName')));
});

test('valueMaxLength 漂移 → 红', () => {
  const spec = JSON.parse(readFileSync(COOKIE_SPEC, 'utf8'));
  spec.valueMaxLength = 32;
  const res = checkVariantsCookie(inputs({ cookieSpecText: JSON.stringify(spec) }));
  assert.equal(res.ok, false);
  assert.ok(res.problems.some((p) => p.includes('valueMaxLength')));
});

test('devName 误带 __Host- → 红', () => {
  const spec = JSON.parse(readFileSync(COOKIE_SPEC, 'utf8'));
  spec.devName = '__Host-dd_variant';
  const res = checkVariantsCookie(inputs({ cookieSpecText: JSON.stringify(spec) }));
  assert.equal(res.ok, false);
  assert.ok(res.problems.some((p) => p.includes('devName')));
});

test('边缘改了回执名而界面没跟上 → 红', () => {
  const edgeSource = readFileSync(EDGE_COMPILER, 'utf8').replaceAll(
    'Set-Cookie "dd_variant_fallback=',
    'Set-Cookie "dd_variant_notice=',
  );
  const res = checkVariantsCookie(inputs({ edgeSource }));
  assert.equal(res.ok, false);
  assert.ok(res.problems.some((p) => p.includes('回退回执名字不一致')));
});

test('界面改了回执名而边缘没跟上 → 红', () => {
  const webFallbackSource = readFileSync(WEB_FALLBACK, 'utf8').replace(
    "export const FALLBACK_COOKIE = 'dd_variant_fallback';",
    "export const FALLBACK_COOKIE = 'dd_variant_notice';",
  );
  const res = checkVariantsCookie(inputs({ webFallbackSource }));
  assert.equal(res.ok, false);
  assert.ok(res.problems.some((p) => p.includes('回退回执名字不一致')));
});

test('边缘不再发回执 → 红', () => {
  const edgeSource = readFileSync(EDGE_COMPILER, 'utf8').replace(
    'add_header Set-Cookie "dd_variant_fallback=$variant_fallback_notice',
    'add_header X-Variant-Fallback "$variant_fallback_notice',
  );
  const res = checkVariantsCookie(inputs({ edgeSource }));
  assert.equal(res.ok, false);
  assert.ok(res.problems.some((p) => p.includes('没有发回退回执')));
});

test('回执缺 Path=/ → 红', () => {
  const edgeSource = readFileSync(EDGE_COMPILER, 'utf8').replace(
    '; Path=/; Max-Age=60',
    '; Max-Age=60',
  );
  const res = checkVariantsCookie(inputs({ edgeSource }));
  assert.equal(res.ok, false);
  assert.ok(res.problems.some((p) => p.includes('缺少 Path=/')));
});

test('回执误加 HttpOnly → 红', () => {
  const edgeSource = readFileSync(EDGE_COMPILER, 'utf8').replace(
    '; Path=/; Max-Age=60',
    '; Path=/; Max-Age=60; HttpOnly',
  );
  const res = checkVariantsCookie(inputs({ edgeSource }));
  assert.equal(res.ok, false);
  assert.ok(res.problems.some((p) => p.includes('不能带 HttpOnly')));
});

test('回执误加 Domain= → 红', () => {
  const edgeSource = readFileSync(EDGE_COMPILER, 'utf8').replace(
    '; Path=/; Max-Age=60',
    '; Path=/; Max-Age=60; Domain=example.com',
  );
  const res = checkVariantsCookie(inputs({ edgeSource }));
  assert.equal(res.ok, false);
  assert.ok(res.problems.some((p) => p.includes('不能带 Domain=')));
});
