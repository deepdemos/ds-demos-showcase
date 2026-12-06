import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

type Browser = import('@e2e-dev/web').Browser;

/**
 * 两产物站点的抽样用例：切换端点、首屏文档、未实现路由回退、切回默认版。
 *
 * # 为什么不 addCookies
 *
 * e2e SDK 没有 cookie 注入入口。切换必须走真实的 `/_frontend/<id>?next=`：
 * 它由 Go 端点写 cookie，浏览器带着 cookie 请求下一个文档。这样测到的就是
 * 「服务端在第一个字节之前决定文档」，而不是测试自己伪造了一个状态。
 *
 * # 为什么不在这里铺满 8 行判定表
 *
 * 8 行契约由 `scripts/variant-decision.test.mjs` 的 node:test golden 锁住；
 * e2e 不是 required check，只抽 4 条用户可见行为。
 */

const DEMO = '/demos/blackhole-merge';
const DEMO_TITLE = '双黑洞合并';

function pathnameOf(value: string): string {
  const path = value.startsWith('/') ? value : new URL(value).pathname;
  return path.split(/[?#]/)[0] || '/';
}

async function htmlAt(browser: Browser, path: string): Promise<string> {
  return browser.evaluate(async (target: string) => {
    const response = await fetch(target, { headers: { Accept: 'text/html' } });
    return response.text();
  }, path);
}

test.afterEach(async ({ app }) => {
  // 切换用例会写 cookie；清掉，避免同文件的后续用例或同浏览器上下文串变种。
  await app.clearState();
});

test('切换后 URL 不变，首屏文档就是 labs', async ({ app, screen, browser }) => {
  await app.open(`/_frontend/labs?next=${encodeURIComponent(DEMO)}`);

  await expect(screen.getByText('DeepDemos · Labs · 作品')).toBeVisible();
  await expect(screen.getByRole('heading', { name: DEMO_TITLE })).toBeVisible();
  expect(pathnameOf(await browser.url())).toBe(DEMO);

  // 不是等客户端渲染后再换一套：同一 URL 的文档本身必须引用 labs 资源。
  const html = await htmlAt(browser, DEMO);
  expect(html).toContain('/labs/assets/');
  expect(html).not.toContain('id="root"');
});

test('labs 未实现的路由在原网址回退默认版', async ({ app, screen, browser }) => {
  await app.open('/_frontend/labs?next=%2Frankings');

  await expect(screen.getByRole('heading', { name: '作品榜' })).toBeVisible();
  expect(pathnameOf(await browser.url())).toBe('/rankings');

  const html = await htmlAt(browser, '/rankings');
  expect(html).toContain('id="root"');
  expect(html).not.toContain('/labs/assets/');
});

test('从 labs 切回默认版，URL 仍不变', async ({ app, screen, browser }) => {
  await app.open(`/_frontend/labs?next=${encodeURIComponent(DEMO)}`);
  await expect(screen.getByText('DeepDemos · Labs · 作品')).toBeVisible();

  await app.open(`/_frontend/classic?next=${encodeURIComponent(DEMO)}`);
  await expect(screen.getByRole('link', { name: '作品库' })).toBeVisible();
  expect(pathnameOf(await browser.url())).toBe(DEMO);

  const html = await htmlAt(browser, DEMO);
  expect(html).toContain('id="root"');
  expect(html).not.toContain('/labs/assets/');
});

test('兜底页不读 SPA，仍能切回默认版', async ({ app, screen }) => {
  await app.open('/_frontend');

  await expect(screen.getByRole('heading', { name: '这套前端暂时不可用' })).toBeVisible();
  await expect(screen.getByRole('link', { name: '切回默认版' })).toHaveAttribute(
    'href',
    '/_frontend/classic?next=/',
  );
});
