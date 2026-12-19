import { createHash } from 'node:crypto';
import type { Browser } from '@e2e-dev/web';

/**
 * 探索页严格 CSP 回归的辅助模块：生产一致的 CSP 头生成、mock 数据、页面探针与读取。
 * 测试步骤与断言在 explore-csp.e2e.ts；这里不放任何用例步骤。
 */

// 与 deploy/nginx/security-headers.conf 的 Content-Security-Policy 逐条对齐。
const PRODUCTION_CSP_DIRECTIVES = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
];

export const GLB_MIN_BYTES = 1_000_000;
// 退出详情后观察窗口：至少覆盖几个 2Hz 心跳帧与多次 rAF。
export const POST_EXIT_OBSERVE_MS = 1_400;
// 退出窗口的阻塞上限会按就绪后静置窗口的实测基线放大；静置时场景 idle 会跳过 draw，
// 基线可能是 0ms，而 Linux CI 的 SwiftShader 单个退出首帧软件渲染实测约 1018ms
// （探针确认期间没有任何新 linkProgram/compileShader，是软件光栅化耗时而非着色器重编译）。
// 因此保留下限放宽到覆盖单帧软件渲染（2500ms / 3000ms）；着色器重编译卡死仍由
// 「Escape 前基线到观察窗结束零新增 link/compile」与唤醒重绘等结构性断言严格拦截。
export const MIN_POST_EXIT_LONG_TASK_MS = 2_500;
export const MIN_POST_EXIT_GAP_MS = 3_000;
export const BASELINE_MULTIPLIER = 4;

export const FIRST_TITLE = '严格 CSP 贴图回归';
const SECOND_TITLE = '第二件贴图回归作品';

export function sha256Base64(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('base64');
}

// Chromium 的 securitypolicyviolation 事件里，blob:/data: 被拦时 blockedURI 常只报 "blob" / "data"。
export function isBlobOrDataUri(uri: string): boolean {
  return uri === 'blob' || uri.startsWith('blob:') || uri === 'data' || uri.startsWith('data:');
}

/**
 * 由真实文档 HTML 生成 CSP。生产/预览（无内联脚本）时与生产头相同；
 * vite dev 仅把 HTML 中确实存在的内联脚本按 sha256 放行，并允许 dev 注入的内联样式。
 * connect-src 'self' 与 img-src 'self' data: blob: 绝不放宽。
 */
export function buildDocumentCsp(html: string): string {
  const devServer = html.includes('/@vite/client') || html.includes('/@react-refresh');
  const inlineScripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)]
    .map((match) => match[1])
    .filter((source) => source.trim().length > 0);
  const scriptHashes = inlineScripts.map((source) => `'sha256-${sha256Base64(source)}'`);
  return PRODUCTION_CSP_DIRECTIVES.map((directive) => {
    if (directive.startsWith('script-src ') && scriptHashes.length > 0) {
      return [directive, ...scriptHashes].join(' ');
    }
    if (directive.startsWith('style-src ') && devServer) {
      return `${directive} 'unsafe-inline'`;
    }
    return directive;
  }).join('; ');
}

export type ProbeFetch = {
  url: string;
  kind: 'glb' | 'blob';
  status?: number;
  bytes?: number;
  error?: string;
  at: number;
};
export type ProbeImageEvent = {
  type: 'load' | 'error';
  src: string;
  naturalWidth: number;
  naturalHeight: number;
  at: number;
};
export type ProbeViolation = {
  directive: string;
  blockedURI: string;
  violatedDirective: string;
  documentURI: string;
  sample: string;
  at: number;
};
type ProbeError = { type: 'error' | 'unhandledrejection'; message: string; at: number };
type ProbeGap = { at: number; gap: number };
type ProbeLink = { at: number; kind: 'compile' | 'link' };
export type ProbeState = {
  fetches: ProbeFetch[];
  blobUrls: { url: string; type: string; size: number; at: number }[];
  imgEvents: ProbeImageEvent[];
  violations: ProbeViolation[];
  errors: ProbeError[];
  longTasks: { at: number; duration: number }[];
  rafGaps: ProbeGap[];
  fpsEvents: { at: number; value: string | null }[];
  gl: { draws: number; compiles: number; links: number; linkEvents: ProbeLink[] };
  startedAt: number;
};
export type PageState = {
  now: number;
  stageMode: string | null;
  intro: string | null;
  canvas: { width: number; height: number } | null;
  fps: string | null;
  title: string;
  errorOverlay: boolean;
  bodyText: string;
  probe: ProbeState | null;
};

function demoSummary(slug: string, title: string) {
  return {
    slug,
    title,
    coverUrl: null,
    createdAt: '2026-12-02T00:00:00Z',
    classifications: [{ dimension: 'genre', slug: 'demo', label: '演示' }],
    lifecycleState: 'published',
    matchedIn: 'title',
  };
}

function demoDetail(slug: string, title: string) {
  return {
    ...demoSummary(slug, title),
    description: `${title}：验证 GLB 内嵌 bufferView 贴图在严格 CSP 下加载。`,
    updatedAt: '2026-12-02T01:00:00Z',
    demoType: 'web',
    canEdit: false,
    downloadable: true,
    lifecycleActions: {},
    viewCount: 12,
    downloadCount: 3,
    rating: { average: 4.5, count: 2 },
    author: { username: slug, displayName: `作者 ${slug}` },
    publishedAt: '2026-12-02T00:00:00Z',
    models: [],
    moderationState: 'approved',
  };
}

export const summaries = [
  demoSummary('csp-glb-first', FIRST_TITLE),
  demoSummary('csp-glb-second', SECOND_TITLE),
];
export const details = new Map([
  ['csp-glb-first', demoDetail('csp-glb-first', FIRST_TITLE)],
  ['csp-glb-second', demoDetail('csp-glb-second', SECOND_TITLE)],
]);

export function summarize(state: PageState) {
  const probe = state.probe;
  if (!probe) {
    return {
      now: state.now,
      stageMode: state.stageMode,
      canvas: state.canvas,
      fps: state.fps,
      title: state.title,
      errorOverlay: state.errorOverlay,
      bodyText: state.bodyText,
    };
  }
  return {
    now: Math.round(state.now),
    stageMode: state.stageMode,
    intro: state.intro,
    canvas: state.canvas,
    fps: state.fps,
    title: state.title,
    errorOverlay: state.errorOverlay,
    bodyText: state.bodyText,
    fetches: probe.fetches,
    blobUrls: probe.blobUrls,
    imgEvents: probe.imgEvents,
    violations: probe.violations,
    errors: probe.errors,
    longTasks: probe.longTasks,
    fpsEvents: probe.fpsEvents.slice(-8),
    worstGaps: [...probe.rafGaps].sort((a, b) => b.gap - a.gap).slice(0, 6),
    gl: {
      draws: probe.gl.draws,
      compiles: probe.gl.compiles,
      links: probe.gl.links,
      recent: probe.gl.linkEvents.slice(-12),
    },
  };
}

/**
 * 传给 browser.addInitScript 的自包含探针（会被序列化到页面里执行，不能引用模块变量）。
 * 记录：GLB/blob fetch、blob URL 创建、未挂 DOM <img> 的 blob 加载、CSP violation、
 * 未捕获错误、longtask、rAF 间隔、#three-scene[data-fps] 写入、WebGL 编译/链接/绘制计数。
 */
export function installCspProbe() {
  const probe: ProbeState = {
    fetches: [],
    blobUrls: [],
    imgEvents: [],
    violations: [],
    errors: [],
    longTasks: [],
    rafGaps: [],
    fpsEvents: [],
    gl: { draws: 0, compiles: 0, links: 0, linkEvents: [] },
    startedAt: performance.now(),
  };
  (window as Window & { __cspProbe?: ProbeState }).__cspProbe = probe;

  // fetch 探针：只记录 GLB 与 blob: 请求，不改变返回给调用方的 Promise。
  const originalFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const kind: ProbeFetch['kind'] | null = url.startsWith('blob:')
      ? 'blob'
      : url.includes('archive-cassette.glb')
        ? 'glb'
        : null;
    const entry: ProbeFetch | null = kind ? { url, kind, at: performance.now() } : null;
    if (entry) probe.fetches.push(entry);
    const result = originalFetch(input, init);
    if (entry) {
      result.then(
        (response) => {
          entry.status = response.status;
          response
            .clone()
            .arrayBuffer()
            .then(
              (buffer) => {
                entry.bytes = buffer.byteLength;
              },
              () => undefined,
            );
        },
        (error: unknown) => {
          entry.error = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
        },
      );
    }
    return result;
  };

  const originalCreateObjectURL = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (object: Blob | MediaSource) => {
    const url = originalCreateObjectURL(object);
    if (object instanceof Blob) {
      probe.blobUrls.push({ url, type: object.type, size: object.size, at: performance.now() });
    }
    return url;
  };

  document.addEventListener('securitypolicyviolation', (event) => {
    probe.violations.push({
      directive: event.effectiveDirective,
      blockedURI: event.blockedURI,
      violatedDirective: event.violatedDirective,
      documentURI: event.documentURI,
      sample: event.sample,
      at: performance.now(),
    });
  });

  const recordImageEvent = (type: 'load' | 'error', image: HTMLImageElement) => {
    const src = image.currentSrc || image.src || '';
    if (!src.startsWith('blob:')) return;
    probe.imgEvents.push({
      type,
      src,
      naturalWidth: image.naturalWidth,
      naturalHeight: image.naturalHeight,
      at: performance.now(),
    });
  };
  // Three 的 ImageLoader 创建的是未挂进 DOM 的 <img>，window 捕获阶段收不到它的 load/error；
  // 因此包住 src setter：凡设置为 blob: 的图片，在属性写入前直接挂上自身的 load/error 监听。
  const watchedImages = new WeakSet<HTMLImageElement>();
  const srcDescriptor = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
  if (
    srcDescriptor &&
    typeof srcDescriptor.set === 'function' &&
    typeof srcDescriptor.get === 'function'
  ) {
    Object.defineProperty(HTMLImageElement.prototype, 'src', {
      configurable: true,
      enumerable: srcDescriptor.enumerable,
      get: srcDescriptor.get,
      set(this: HTMLImageElement, value: string) {
        const text = String(value);
        if (text.startsWith('blob:') && !watchedImages.has(this)) {
          watchedImages.add(this);
          this.addEventListener('load', () => recordImageEvent('load', this));
          this.addEventListener('error', () => recordImageEvent('error', this));
        }
        srcDescriptor.set?.call(this, value);
      },
    });
  }
  window.addEventListener(
    'load',
    (event) => {
      if (event.target instanceof HTMLImageElement) recordImageEvent('load', event.target);
    },
    true,
  );
  window.addEventListener(
    'error',
    (event) => {
      if (event.target instanceof HTMLImageElement) recordImageEvent('error', event.target);
    },
    true,
  );
  window.addEventListener('error', (event) => {
    if (event instanceof ErrorEvent) {
      probe.errors.push({ type: 'error', message: event.message, at: performance.now() });
    }
  });
  window.addEventListener('unhandledrejection', (event) => {
    probe.errors.push({
      type: 'unhandledrejection',
      message: String(event.reason),
      at: performance.now(),
    });
  });

  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        probe.longTasks.push({ at: entry.startTime, duration: entry.duration });
      }
    }).observe({ type: 'longtask', buffered: true });
  } catch {
    // 浏览器不支持 longtask 时仍可用 rAF 间隔与出帧计数判断。
  }

  let lastFrame = performance.now();
  const monitorFrame = (now: number) => {
    const gap = now - lastFrame;
    lastFrame = now;
    if (gap > 30 && probe.rafGaps.length < 500) probe.rafGaps.push({ at: now, gap });
    requestAnimationFrame(monitorFrame);
  };
  requestAnimationFrame(monitorFrame);

  // 应用自身的帧循环每秒把实测帧率写进 #three-scene[data-fps]；记录每次写入，
  // 用于证明退出详情后它仍在推进（静置时场景会降到 2Hz 心跳且跳过重复 draw）。
  new MutationObserver((records) => {
    for (const record of records) {
      const target = record.target;
      if (target instanceof HTMLElement && target.id === 'three-scene') {
        probe.fpsEvents.push({ at: performance.now(), value: target.getAttribute('data-fps') });
      }
    }
  }).observe(document, { attributes: true, attributeFilter: ['data-fps'], subtree: true });

  type GLMethod = (this: unknown, ...args: unknown[]) => unknown;
  const patchGL = (prototype: unknown) => {
    if (!prototype) return;
    const methods = prototype as Record<string, GLMethod>;
    const names = [
      'compileShader',
      'linkProgram',
      'drawArrays',
      'drawElements',
      'drawArraysInstanced',
      'drawElementsInstanced',
    ];
    for (const name of names) {
      const original = methods[name];
      if (typeof original !== 'function') continue;
      methods[name] = function (this: unknown, ...args: unknown[]) {
        if (name === 'compileShader') {
          probe.gl.compiles += 1;
          if (probe.gl.linkEvents.length < 500) {
            probe.gl.linkEvents.push({ at: performance.now(), kind: 'compile' });
          }
        } else if (name === 'linkProgram') {
          probe.gl.links += 1;
          if (probe.gl.linkEvents.length < 500) {
            probe.gl.linkEvents.push({ at: performance.now(), kind: 'link' });
          }
        } else {
          probe.gl.draws += 1;
        }
        return original.apply(this, args);
      };
    }
  };
  if (typeof WebGL2RenderingContext !== 'undefined') patchGL(WebGL2RenderingContext.prototype);
  if (typeof WebGLRenderingContext !== 'undefined') patchGL(WebGLRenderingContext.prototype);
}

/** 读取舞台状态 + 探针快照。evaluate 的函数自包含，只引用被擦除的类型。 */
export async function readExplorePageState(browser: Browser): Promise<PageState> {
  const state = await browser.evaluate(() => {
    const probe = (window as unknown as { __cspProbe?: ProbeState }).__cspProbe;
    const stage = document.querySelector('#stage');
    const scene = document.querySelector('#three-scene');
    const canvas = scene?.querySelector('canvas');
    return {
      now: performance.now(),
      stageMode: stage?.getAttribute('data-mode') ?? null,
      intro: stage?.getAttribute('data-intro') ?? null,
      canvas: canvas ? { width: canvas.width, height: canvas.height } : null,
      fps: scene?.getAttribute('data-fps') ?? null,
      title: document.querySelector('#clean-title-text')?.textContent ?? '',
      errorOverlay: Boolean(document.querySelector('[data-entry="error"]')),
      bodyText: (document.body.textContent ?? '').replace(/\s+/g, ' ').slice(0, 240),
      probe: probe ? JSON.parse(JSON.stringify(probe)) : null,
    };
  });
  return state as unknown as PageState;
}
