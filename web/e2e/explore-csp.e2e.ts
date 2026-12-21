import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

import {
  BASELINE_MULTIPLIER,
  FIRST_TITLE,
  GLB_MIN_BYTES,
  MIN_POST_EXIT_GAP_MS,
  MIN_POST_EXIT_LONG_TASK_MS,
  POST_EXIT_OBSERVE_MS,
  buildDocumentCsp,
  details,
  installCspProbe,
  isBlobOrDataUri,
  readExplorePageState,
  summaries,
  summarize,
  type PageState,
  type ProbeState,
} from './explore-csp-harness';

/**
 * 严格 CSP 下的探索页真实 GLB 回归。
 *
 * # 为什么必须用真浏览器和真资产
 *
 * 生产响应头（deploy/nginx/security-headers.conf）是
 * `connect-src 'self'; img-src 'self' data: blob:`。探索页的 GLB
 * （web/public/archive/assets/archive-cassette.glb）把贴图嵌在 bufferView 里：
 * - 旧实现用 GLTFLoader 默认的 ImageBitmapLoader，先给 bufferView 建 blob: URL，
 *   再 fetch(blob:)。connect-src 'self' 挡掉这次 fetch，贴图丢失，场景起不来
 *   （或退场组回退到旧版材质路径，在退场/切换时同步重编译着色器而卡死）。
 * - 新实现给 bufferView 贴图注册 TextureLoader（<img>），由 img-src blob: 放行，
 *   并保证即使贴图失败，有 card 角色的模型仍走退场池与预热，不回退到旧版覆写材质路径。
 *
 * jsdom / 模拟 parser 都跑不出「浏览器按 CSP 决定 blob: 走 fetch 还是 img」这一步，
 * 所以这里用真实的 vite 输出、真实的 GLB、真实的 Chromium。
 *
 * # 不依赖后端
 *
 * - /api/v1/demos 列表与 /api/v1/demos/<slug> 详情由 browser.route 返回最小 JSON；
 * - /explore 文档响应由 browser.route 转发 vite 的真实 HTML，并附上 CSP 响应头。
 *   vite dev 会注入一段内联 React refresh preamble 和内联样式，因此对真实 HTML 里的
 *   内联脚本按内容算 sha256 加进 script-src，dev 下 style-src 额外允许 'unsafe-inline'；
 *   其它指令与生产头逐字一致（尤其 connect-src 'self' 与 img-src 'self' data: blob:，
 *   绝不加入 blob: 到 connect-src，也不放宽 img-src）。生产构建没有内联脚本/样式时，
 *   头部与 nginx 配置完全相同。
 *
 * # 断言
 *
 * 1. 真实 GLB 由浏览器请求成功（200，完整字节数）；
 * 2. 内嵌 bufferView 贴图以 image/png blob URL 通过 <img> 成功解码（load 且 naturalWidth>0），
 *    且没有任何 fetch(blob:) 调用、没有 blob:/data: 相关 CSP violation；
 * 3. 进入详情（#stage data-mode=detail）再退出回 archive，页面仍持续出帧、
 *    退出后无长时间主线程阻塞（长任务/rAF 间隔有阈值上限），画布仍在。
 *
 * 辅助模块见 explore-csp-harness.ts（CSP 生成、fixtures、探针与页面状态读取）。
 */

test('严格 CSP 下真实 GLB 内嵌贴图加载，进入再退出详情不卡死', async ({ app, browser }) => {
  // ---- 1. 注册页面探针（先于页面脚本执行）--------------------------------
  await browser.addInitScript(installCspProbe);

  // ---- 2. mock API 与带 CSP 的 /explore 文档响应 ----------------------------
  const readPageState = async (): Promise<PageState> => readExplorePageState(browser);

  const detailPattern = /\/api\/v1\/demos\/[^/?#]+(?:\?.*)?$/;
  const listPattern = /\/api\/v1\/demos(?:\?.*)?$/;
  // 兜底所有其它 /api/v1 请求，避免测试依赖真实后端或让 vite 代理回 502：
  // /api/v1/me 返回未登录，其余返回 404。后注册的列表/详情路由会先匹配。
  await browser.route(/\/api\/v1\/[^?#]+/, async (route) => {
    if (/\/api\/v1\/me(?:\?|$)/.test(route.request.url)) {
      await route.fulfill({ status: 401, json: { error: 'unauthorized' } });
      return;
    }
    await route.fulfill({ status: 404, json: { error: 'not found' } });
  });
  await browser.route(detailPattern, async (route) => {
    if (route.request.method !== 'GET') {
      await route.continue();
      return;
    }
    const slug = new URL(route.request.url).pathname.split('/').pop() ?? '';
    const detail = details.get(slug);
    if (!detail) {
      await route.fulfill({ status: 404, json: { error: 'not found' } });
      return;
    }
    await route.fulfill({ status: 200, json: detail });
  });
  await browser.route(listPattern, async (route) => {
    if (route.request.method !== 'GET') {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 200,
      json: { items: summaries, page: 1, pageSize: 50, total: summaries.length },
    });
  });

  let documentCsp = '';
  await browser.route(/\/explore(?:\?.*)?$/, async (route) => {
    const accept = route.request.headers.accept ?? '';
    if (route.request.method !== 'GET' || !accept.includes('text/html')) {
      await route.continue();
      return;
    }
    const upstream = await route.fetch();
    const html = await upstream.text();
    documentCsp = buildDocumentCsp(html);
    await route.fulfill({
      status: upstream.status,
      headers: {
        'content-type': upstream.headers['content-type'] ?? 'text/html; charset=utf-8',
        'content-security-policy': documentCsp,
        'cache-control': 'no-store',
      },
      body: html,
    });
  });

  // ---- 3. 打开探索页，等场景就绪或进入错误终态 -----------------------------
  await app.open('/explore');

  const waitReady = async (): Promise<{ state: PageState; ready: boolean }> => {
    const deadline = Date.now() + 60_000;
    let state = await readPageState();
    for (;;) {
      const probe = state.probe;
      const glbSettled =
        probe?.fetches.some((f) => f.kind === 'glb' && f.bytes !== undefined) ?? false;
      const glbFailed =
        probe?.fetches.some((f) => f.kind === 'glb' && f.error !== undefined) ?? false;
      const terminalError = state.errorOverlay || glbFailed;
      if (
        state.canvas &&
        state.fps !== null &&
        Number(state.fps) > 0 &&
        state.intro === 'false' &&
        glbSettled &&
        !terminalError
      ) {
        return { state, ready: true };
      }
      if (terminalError || Date.now() >= deadline) return { state, ready: false };
      await new Promise((resolve) => setTimeout(resolve, 200));
      state = await readPageState();
    }
  };

  const { state: initialState, ready } = await waitReady();
  const initialProbe = initialState.probe;
  const failInitial = (message: string): never => {
    throw new Error(
      `${message}\nCSP: ${documentCsp}\nstate=${JSON.stringify(summarize(initialState), null, 2)}`,
    );
  };

  const probe: ProbeState = initialProbe ?? failInitial('页面探针未注入（addInitScript 未执行）');

  // 断言 1：真实 GLB 由浏览器成功拉取，且拿到完整字节。
  const problems: string[] = [];
  const glbOk = probe.fetches.some(
    (fetch) => fetch.kind === 'glb' && fetch.status === 200 && (fetch.bytes ?? 0) >= GLB_MIN_BYTES,
  );
  if (!glbOk) {
    problems.push(`真实 GLB 未成功加载（需要 200 且 >= ${GLB_MIN_BYTES} 字节）`);
  }

  // 断言 2：bufferView 贴图以 image/png blob 经 <img> 成功解码，且没有任何 fetch(blob:)。
  const pngBlobs = probe.blobUrls.filter((blob) => blob.type === 'image/png' && blob.size > 1000);
  if (pngBlobs.length === 0) {
    problems.push('未观察到 GLB 内嵌 bufferView 贴图对应的 image/png blob URL');
  }
  const blobImageLoaded = probe.imgEvents.some(
    (event) =>
      event.type === 'load' &&
      event.src.startsWith('blob:') &&
      event.naturalWidth > 0 &&
      event.naturalHeight > 0,
  );
  if (!blobImageLoaded) {
    problems.push('内嵌贴图没有通过 blob: <img> 成功加载（img load naturalWidth>0 未出现）');
  }
  const blobImageErrors = probe.imgEvents.filter((event) => event.type === 'error');
  if (blobImageErrors.length > 0) {
    problems.push(`内嵌 blob: 图片出现 error 事件：${JSON.stringify(blobImageErrors)}`);
  }
  const blobFetches = probe.fetches.filter((fetch) => fetch.kind === 'blob');
  if (blobFetches.length > 0) {
    problems.push(
      `不应再对 blob: 调用 fetch（旧实现会被 connect-src 'self' 拦截）：${JSON.stringify(blobFetches)}`,
    );
  }
  // CSP violation：任何 blob:/data: 相关或 img-src 的违规都失败；dev HMR 的 ws:// 重连噪声除外。
  const relevantViolations = probe.violations.filter(
    (violation) =>
      isBlobOrDataUri(violation.blockedURI) ||
      violation.directive === 'img-src' ||
      (violation.directive === 'connect-src' && !violation.blockedURI.startsWith('ws')),
  );
  if (relevantViolations.length > 0) {
    problems.push(
      `出现 blob:/data:/img-src 相关 CSP violation：${JSON.stringify(relevantViolations)}`,
    );
  }
  if (problems.length > 0) {
    failInitial(`GLB 内嵌贴图/严格 CSP 断言失败：\n- ${problems.join('\n- ')}`);
  }

  if (!ready) {
    failInitial('场景在 45s 内未就绪（无 canvas / 无出帧 / 错误遮罩）');
  }
  if (initialState.stageMode !== 'archive') {
    failInitial(
      `场景就绪后 #stage data-mode 期望 archive，实际 ${JSON.stringify(initialState.stageMode)}`,
    );
  }
  if (!initialState.title.includes(FIRST_TITLE)) {
    failInitial(
      `档案标题未渲染出首件作品：期望含「${FIRST_TITLE}」，实际 ${JSON.stringify(initialState.title)}`,
    );
  }

  // 就绪后的静置基线：记录正常出帧时的长任务/rAF 间隔，用它校准退出窗口的阻塞阈值。
  const baselineStartAt = (await readPageState()).now;
  await new Promise((resolve) => setTimeout(resolve, 800));
  const baselineState = await readPageState();
  const baselineProbe = baselineState.probe ?? probe;
  const baselineWorstTask = baselineProbe.longTasks
    .filter((task) => task.at >= baselineStartAt)
    .reduce((max, task) => Math.max(max, task.duration), 0);
  const baselineWorstGap = baselineProbe.rafGaps
    .filter((gap) => gap.at >= baselineStartAt)
    .reduce((max, gap) => Math.max(max, gap.gap), 0);
  const longTaskLimit = Math.max(
    MIN_POST_EXIT_LONG_TASK_MS,
    baselineWorstTask * BASELINE_MULTIPLIER,
  );
  const gapLimit = Math.max(MIN_POST_EXIT_GAP_MS, baselineWorstGap * BASELINE_MULTIPLIER);

  // ---- 4. 进入详情，再退出回阵列 -------------------------------------------
  const scene = browser.locator('#three-scene');
  await scene.focus();
  await scene.press('Enter');

  const waitMode = async (expected: string, timeoutMs: number): Promise<PageState> => {
    const deadline = Date.now() + timeoutMs;
    let state = await readPageState();
    while (state.stageMode !== expected) {
      if (Date.now() >= deadline) {
        throw new Error(
          `等待 #stage data-mode=${expected} 超时（当前 ${JSON.stringify(state.stageMode)}）\nstate=${JSON.stringify(summarize(state), null, 2)}`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
      state = await readPageState();
    }
    return state;
  };

  const detailState = await waitMode('detail', 10_000);
  // 退出前记录当前 GL 计数，用于对比退出窗口是否出现新程序链接/编译。
  const beforeExitProbe = detailState.probe;
  await expect(browser.locator('#stage')).toHaveAttribute('data-mode', 'detail');

  // 基线必须在按 Escape 之前取：同步编译若发生在退出首帧（data-mode 尚未来得及翻回 archive）
  // 也必须计入退出窗口，不能被 waitMode 之后的计数吞掉。
  const preEscapeState = await readPageState();
  const preEscapeProbe = preEscapeState.probe;
  if (!preEscapeProbe) {
    throw new Error('按 Escape 前探针丢失');
  }
  const escapeAt = preEscapeState.now;
  const escapeLinks = preEscapeProbe.gl.links;
  const escapeCompiles = preEscapeProbe.gl.compiles;

  await scene.press('Escape');
  await waitMode('archive', 10_000);

  // 退出后观察窗口：页面应继续推进帧；若主线程卡死，evaluate 本身或后续出帧断言会失败。
  await new Promise((resolve) => setTimeout(resolve, POST_EXIT_OBSERVE_MS));
  const afterState = await readPageState();
  const failExit = (message: string): never => {
    throw new Error(
      `${message}\ndocumentCsp=${documentCsp}\nbeforeEscape=${JSON.stringify(preEscapeProbe.gl)}\nbeforeExit=${JSON.stringify(beforeExitProbe?.gl)}\nafterExit=${JSON.stringify(afterState.probe?.gl)}\nstate=${JSON.stringify(summarize(afterState), null, 2)}`,
    );
  };
  const afterProbe: ProbeState = afterState.probe ?? failExit('退出详情后探针丢失');
  if (afterState.canvas === null) failExit('退出详情后画布被移除');
  if (afterState.stageMode !== 'archive') {
    failExit(
      `退出详情后 #stage data-mode 期望 archive，实际 ${JSON.stringify(afterState.stageMode)}`,
    );
  }
  const fpsEventsAfterExit = afterProbe.fpsEvents.filter((event) => event.at >= escapeAt);
  if (afterState.fps === null || fpsEventsAfterExit.length === 0) {
    failExit(
      `退出详情后应用帧循环没有继续推进（data-fps 未再更新）：escapeAt=${escapeAt}，当前 fps=${JSON.stringify(afterState.fps)}`,
    );
  }

  const exitTasks = afterProbe.longTasks.filter((task) => task.at >= escapeAt - 50);
  const worstExitTask = exitTasks.reduce((max, task) => Math.max(max, task.duration), 0);
  if (worstExitTask > longTaskLimit) {
    failExit(
      `退出详情后出现超过阈值 ${longTaskLimit.toFixed(1)}ms 的长任务：最差 ${worstExitTask.toFixed(1)}ms（静置基线 ${baselineWorstTask.toFixed(1)}ms）`,
    );
  }
  const exitGaps = afterProbe.rafGaps.filter((gap) => gap.at >= escapeAt - 50);
  const worstExitGap = exitGaps.reduce((max, gap) => Math.max(max, gap.gap), 0);
  if (worstExitGap > gapLimit) {
    failExit(
      `退出详情后 rAF 出现超过阈值 ${gapLimit.toFixed(1)}ms 的间隔：最差 ${worstExitGap.toFixed(1)}ms（静置基线 ${baselineWorstGap.toFixed(1)}ms）`,
    );
  }

  const newErrors = afterProbe.errors.filter((error) => error.at >= escapeAt - 50);
  if (newErrors.length > 0) {
    failExit(`退出详情后出现未捕获错误：${JSON.stringify(newErrors)}`);
  }

  // 从按 Escape 到观察窗结束不应出现新的着色器编译/链接（旧实现会在卡匣退场时同步编译而卡死）。
  const postExitLinks = afterProbe.gl.links - escapeLinks;
  const postExitCompiles = afterProbe.gl.compiles - escapeCompiles;
  if (postExitLinks > 0 || postExitCompiles > 0) {
    failExit(
      `按 Escape 退出到观察窗结束期间新增了着色器编译/链接：linkProgram +${postExitLinks}，compileShader +${postExitCompiles}，疑似回退到旧版同步重编译路径`,
    );
  }

  // 静置时场景降至 2Hz 心跳并跳过重复绘制；移动指针唤醒后应恢复实际出帧。
  const drawsBeforeWake = afterProbe.gl.draws;
  await browser.mouse.move(640, 360);
  await new Promise((resolve) => setTimeout(resolve, 600));
  const wokenState = await readPageState();
  if ((wokenState.probe?.gl.draws ?? 0) <= drawsBeforeWake) {
    failExit(
      `退出详情后指针唤醒未能继续绘制：唤醒前 draws=${drawsBeforeWake}，唤醒 600ms 后 ${wokenState.probe?.gl.draws}`,
    );
  }

  // 保持场景复测：再次进入详情再退出，确认不是一次性侥幸。
  await scene.focus();
  await scene.press('Enter');
  await waitMode('detail', 10_000);
  await scene.press('Escape');
  const secondExit = await waitMode('archive', 10_000);
  const secondExitDraws = secondExit.probe?.gl.draws ?? 0;
  const secondExitFpsCount = (secondExit.probe?.fpsEvents ?? []).length;
  const secondExitAt = secondExit.now;
  let finalState = secondExit;
  let progressed = false;
  const secondDeadline = Date.now() + 4_000;
  while (Date.now() < secondDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    finalState = await readPageState();
    const drew = (finalState.probe?.gl.draws ?? 0) > secondExitDraws;
    const ticked =
      (finalState.probe?.fpsEvents ?? []).length > secondExitFpsCount &&
      (finalState.probe?.fpsEvents ?? []).some((event) => event.at >= secondExitAt);
    if (drew || ticked) {
      progressed = true;
      break;
    }
  }
  if (!progressed) {
    throw new Error(
      `第二次退出详情后 4s 内画布既未继续绘制、应用帧循环也未再推进\nstate=${JSON.stringify(summarize(finalState), null, 2)}`,
    );
  }
  if (finalState.stageMode !== 'archive' || finalState.canvas === null) {
    throw new Error(
      `第二次退出后舞台状态异常：mode=${JSON.stringify(finalState.stageMode)} canvas=${JSON.stringify(finalState.canvas)}\nstate=${JSON.stringify(summarize(finalState), null, 2)}`,
    );
  }
  const finalProbe = finalState.probe ?? failInitial('最终读取时探针丢失');
  const finalViolations = finalProbe.violations.filter(
    (violation) =>
      isBlobOrDataUri(violation.blockedURI) ||
      violation.directive === 'img-src' ||
      (violation.directive === 'connect-src' && !violation.blockedURI.startsWith('ws')),
  );
  if (finalViolations.length > 0) {
    throw new Error(`整个用例期间出现相关 CSP violation：${JSON.stringify(finalViolations)}`);
  }
  if (finalProbe.errors.length > 0) {
    throw new Error(`整个用例期间出现未捕获错误：${JSON.stringify(finalProbe.errors)}`);
  }
});
