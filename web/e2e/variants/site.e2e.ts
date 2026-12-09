import { test, type Browser } from '@e2e-dev/web';
import { expect } from 'e2e';

/**
 * 两产物站点的抽样用例（#674）。
 *
 * 站点不是 vite dev server，而是 `scripts/variants-e2e-site.mjs` 起的真 nginx：
 * 一套真 classic 产物（web/dist）+ 一套 fixture 变种 ghost + `compile-variant-edge`
 * 生成的判定表。跑法（CI 的 e2e job 就是这么做的）：
 *
 *   node scripts/variants-e2e-site.mjs --serve
 *   E2E_SITE=variants APP_URL=http://127.0.0.1:8081 pnpm --dir web test:e2e
 *
 * # 不用 addCookies
 *
 * 变种选择只能从产品入口发生：`GET /_frontend/<id>?next=` 写 cookie 后 302 回站内。
 * 这里全部走它；手工塞 cookie 的用例证明不了端点、判定表与浏览器三者的连接。
 *
 * # 只做抽样，但状态码与 context 单独钉
 *
 * 判定表 8 行由 `scripts/variant-decision.test.mjs` 逐行锁死（node:test 挂在 required 的
 * file-size/contract 那侧，不靠 e2e 独占）。这里除四个用户可见行为外，还显式断言：
 * 每次导航的**文档响应是 200**（回退不许 3xx）、每个用例起手**没有上一条留下的变种
 * cookie**（browser context 必须独立）。
 */

/** fixture 变种（scripts/variants-e2e-site.mjs）的可见标题。 */
const GHOST_HEADING = 'Ghost 变种';
const CLASSIC_HOME_HEADING = 'DeepDemos 展示';
const CLASSIC_ABOUT_HEADING = '关于';
const VARIANT_COOKIE_NAMES: Record<string, true> = { dd_variant: true, '__Host-dd_variant': true };

type App = { open(path?: string): Promise<void> };

/** 取 pathname：`browser.url()` 给绝对地址，兼容根相对写法。 */
function pathnameOf(value: string): string {
  const path = value.startsWith('/') ? value : new URL(value).pathname;
  const pathname = (path.split(/[?#]/)[0] ?? path).replace(/\/+$/, '');
  return pathname === '' ? '/' : pathname;
}

/** 等落点停在 expected；等不到就以「URL 被改写了」收口，而不是一句超时。 */
async function waitForPathname(browser: Browser, expected: string, what: string): Promise<void> {
  try {
    await expect
      .poll(async () => pathnameOf(await browser.url()), { timeout: 15_000 })
      .toBe(expected);
  } catch {
    const actual = await browser.url();
    throw new Error(
      `[URL 被改写] ${what}：期望停在 ${expected}，实际是 ${pathnameOf(actual)}（${actual}）。` +
        '判定表要求回退默认文档时 URL 不变，不能用 302 改写到 /<id>/ 下。',
    );
  }
}

/** 文档响应的 URL 匹配：排除带 query 的切换端点 302，只留最终文档。 */
function documentPattern(expectedPath: string): RegExp {
  const escaped = expectedPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^[^?]*${escaped}$`);
}

/**
 * 打开一个 URL，并对**最终文档响应**断言 200。
 *
 * `/_frontend/...?next=` 会先回 302；`[^?]*` 把带 query 的中间跳转排除在外，
 * 因此这里拿到的是 URL 不变的那次文档响应。回退若被写成 302 到 /classic/...，
 * 这里会直接红。
 */
async function openDocument(
  app: App,
  browser: Browser,
  openPath: string,
  expectedPath: string,
  what: string,
): Promise<void> {
  const pending = browser.waitForResponse(documentPattern(expectedPath), { timeout: 15_000 });
  pending.catch(() => undefined);
  await app.open(openPath);

  let response;
  try {
    response = await pending;
  } catch {
    throw new Error(
      `[没有文档响应] ${what}：${openPath} 导航后没等到 ${expectedPath} 的文档响应。`,
    );
  }
  if (response.status !== 200) {
    throw new Error(
      `[状态码不对] ${what}：${response.url} 返回 ${response.status}，期望 200。` +
        '判定表只允许 200 文档；回退不许 3xx，也不许把 URL 改到 /<id>/ 下。',
    );
  }
}

/** 当前上下文里的变种 cookie（HttpOnly 也能从这里看到）。 */
async function variantCookies(browser: Browser): Promise<string[]> {
  const cookies = await browser.cookies();
  return cookies
    .filter((cookie) => VARIANT_COOKIE_NAMES[cookie.name] === true)
    .map((cookie) => `${cookie.name}=${cookie.value}`);
}

/** 每个用例起手都必须是干净上下文；串了就说明 runner 复用了 browser context。 */
async function assertFreshContext(browser: Browser, what: string): Promise<void> {
  const leaked = await variantCookies(browser);
  if (leaked.length > 0) {
    throw new Error(
      `[context 串扰] ${what}：新用例起手就带着变种 cookie ${leaked.join(', ')}。` +
        '每个用例必须拿独立 browser context，否则前一条的切换会污染后一条。',
    );
  }
}

test('切到 ghost：302 后停在 next 指定的 URL，首屏就是 ghost 文档', async ({
  app,
  screen,
  browser,
}) => {
  await assertFreshContext(browser, '切到 ghost');
  await openDocument(app, browser, '/_frontend/ghost?next=/', '/', '切到 ghost');

  await expect(screen.getByRole('heading', { name: GHOST_HEADING })).toBeVisible();
  await waitForPathname(browser, '/', '切到 ghost 后');
  // 反证：不是 classic 的文档（ghost 文档里才有这个标题）。
  await expect(screen.getByRole('heading', { name: CLASSIC_HOME_HEADING })).toHaveCount(0);

  // 端点确实写了 cookie，而不是靠服务端猜的。
  const cookies = await variantCookies(browser);
  if (!cookies.some((value) => value.endsWith('=ghost'))) {
    throw new Error(`[cookie 没写] 切到 ghost 后变种 cookie 是 ${cookies.join(', ') || '空'}。`);
  }
});

test('ghost 声明的 /demos/:slug 由 ghost 文档回答，URL 保持不变', async ({
  app,
  screen,
  browser,
}) => {
  await assertFreshContext(browser, 'ghost 的 /demos/:slug');
  await openDocument(
    app,
    browser,
    '/_frontend/ghost?next=/demos/e2e-fixture',
    '/demos/e2e-fixture',
    '切到 ghost 的 /demos/:slug',
  );

  await expect(screen.getByRole('heading', { name: GHOST_HEADING })).toBeVisible();
  await waitForPathname(browser, '/demos/e2e-fixture', '切到 ghost 的 /demos/:slug');
});

test('ghost 未实现的 /about 回退 classic 文档，URL 不变', async ({ app, screen, browser }) => {
  await assertFreshContext(browser, 'ghost 未实现 /about');
  await openDocument(app, browser, '/_frontend/ghost?next=/', '/', '切到 ghost');
  await expect(screen.getByRole('heading', { name: GHOST_HEADING })).toBeVisible();

  await openDocument(app, browser, '/about', '/about', 'ghost 不支持 /about 时的回退');

  await expect(screen.getByRole('heading', { name: CLASSIC_ABOUT_HEADING })).toBeVisible({
    timeout: 15_000,
  });
  await waitForPathname(browser, '/about', 'ghost 不支持 /about 时的回退');
});

test('切回默认版：/_frontend/default 别名落到 classic 文档', async ({ app, screen, browser }) => {
  await assertFreshContext(browser, '切回默认版');
  await openDocument(app, browser, '/_frontend/ghost?next=/', '/', '切到 ghost');
  await expect(screen.getByRole('heading', { name: GHOST_HEADING })).toBeVisible();

  await openDocument(app, browser, '/_frontend/default?next=/about', '/about', '切回默认版');

  await expect(screen.getByRole('heading', { name: CLASSIC_ABOUT_HEADING })).toBeVisible({
    timeout: 15_000,
  });
  await waitForPathname(browser, '/about', '从 /_frontend/default 切回默认版');
});

test('已持 ghost cookie 时切未知 id：回退默认文档，URL 不变', async ({ app, screen, browser }) => {
  await assertFreshContext(browser, '未知变种 id 回退');
  await openDocument(app, browser, '/_frontend/ghost?next=/', '/', '先切到 ghost');
  await expect(screen.getByRole('heading', { name: GHOST_HEADING })).toBeVisible();

  await openDocument(
    app,
    browser,
    '/_frontend/e2e-not-a-variant?next=/about',
    '/about',
    '已持 ghost cookie 时切未知 id',
  );

  await expect(screen.getByRole('heading', { name: CLASSIC_ABOUT_HEADING })).toBeVisible({
    timeout: 15_000,
  });
  await waitForPathname(browser, '/about', '未知变种 id 回退默认版');

  // 未知值已经覆盖 ghost；再打开 / 仍是默认文档（判定表第 2 行）。
  await openDocument(app, browser, '/', '/', '未知变种 cookie 下打开 /');
  await expect(screen.getByRole('heading', { name: CLASSIC_HOME_HEADING })).toBeVisible();
});
