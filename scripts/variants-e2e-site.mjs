#!/usr/bin/env node
/**
 * 两产物站点：给 e2e 装一个「真 nginx + 两套产物 + 生成配置」的站点。
 *
 * # 为什么不是第二份配置
 *
 * 判定表只有一处出处：scripts/compile-variant-edge.mjs 生成的容器片段。这个脚本不重写
 * location，只做三件事——把 web/dist 摆到 /<default>/、造一套 fixture 变种产物、
 * 把编译好的片段套进一个独立 nginx 主配置（含 events/http、临时目录与日志）。
 * 仓库里再加一份 nginx 配置就会漂移，e2e 也就证明不了线上那份。
 *
 * # fixture 变种
 *
 * 当前仓库只有 classic 一套真实前端。e2e 需要第二套产物才能验「切换 / 首屏即所选 /
 * 未实现路由回退 / 切回默认」，所以造一个 `ghost`：静态 HTML，只声明 `/` 与
 * `/demos/:slug`。它不是产品前端，也不进 frontends.json；只出现在这个临时站点里。
 *
 * # 用法
 *
 *   node scripts/variants-e2e-site.mjs --serve          # 准备 + nginx -t + 起服务
 *   node scripts/variants-e2e-site.mjs --prepare        # 只准备，不碰 nginx
 *   node scripts/variants-e2e-site.mjs --stop           # 停掉 --serve 起的那个
 *
 * 省略 --serve/--stop 时可只跑 --prepare；本机没有 nginx 也在这一步就过得去。
 * `--serve` 找不到 nginx、dist 没构建、端口被占用、nginx -t 不过时，都会打印
 * 下一步该做什么，而不是一个裸的 ENOENT。
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { EDGE_TARGETS, assertApiUpstream, compileVariantEdge } from './compile-variant-edge.mjs';
import { FRONTENDS_CONFIG, SOURCE_MANIFEST, parseFrontendsConfig } from './variants-config.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const E2E_VARIANT_ID = 'ghost';
export const E2E_GHOST_HEADING = 'Ghost 变种';
/** fixture 只认这两条 URL：/ 用来验「首屏即所选」，/demos/:slug 用来验变种自己的路由。 */
export const E2E_GHOST_ROUTES = Object.freeze(['/', '/demos/:slug']);
/** 站点目录默认放 OS 临时目录：仓库、$HOME 与根目录一律拒绝（见 assertSafeSiteDir）。 */
export const DEFAULT_SITE_DIR = join(tmpdir(), 'deepdemos-variants-e2e-site');
export const DEFAULT_PORT = 8081;
export const DEFAULT_API = '127.0.0.1:8080';

const SECURITY_HEADERS = join(ROOT, 'deploy', 'nginx', 'security-headers.conf');
const PREVIEW_SECURITY_HEADERS = join(ROOT, 'deploy', 'nginx', 'preview-security-headers.conf');

const MIME_TYPES = `types {
    text/html                 html htm;
    text/css                  css;
    application/javascript    js mjs;
    application/json          json map;
    application/wasm          wasm;
    image/svg+xml             svg;
    image/png                 png;
    image/jpeg                jpg jpeg;
    image/webp                webp;
    image/avif                avif;
    image/x-icon              ico;
    font/woff2                woff2;
    font/woff                 woff;
    text/plain                txt;
    application/octet-stream  bin;
}
`;

function toPosix(path) {
  return path.split('\\').join('/');
}

/** 只把真实存在的祖先 realpath 掉，再把还不存在的尾段拼回去（站点目录可能第一次创建）。 */
function canonicalPath(path) {
  let existing = resolve(path);
  const tail = [];
  while (!existsSync(existing)) {
    const parent = dirname(existing);
    if (parent === existing) break;
    tail.unshift(basename(existing));
    existing = parent;
  }
  return resolve(realpathSync(existing), ...tail);
}

function comparablePath(path) {
  return process.platform === 'win32' ? path.toLowerCase() : path;
}

/** child 等于 parent 或在其内部（Windows 大小写不敏感）。 */
function sameOrInside(child, parent) {
  const rel = relative(comparablePath(parent), comparablePath(child));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/**
 * 站点目录的清理边界。
 *
 * 只允许落在 OS 临时目录或 $RUNNER_TEMP 下的专用子目录：根目录、$HOME、仓库根目录及其祖先/子目录一律拒绝
 * （Windows 的 %TEMP% 在 $HOME 下、GitHub Actions 的 $RUNNER_TEMP 也在 $HOME 下，
 * 所以「在系统临时目录 / $RUNNER_TEMP 内」单独放行）。
 * 拒绝的是「拿来当站点目录」，真正的删除只发生在本脚本自管的固定条目上，见 prepareVariantsSite。
 */
export function assertSafeSiteDir(siteDir) {
  const target = canonicalPath(siteDir);
  const rootDir = canonicalPath(parse(target).root);
  const home = canonicalPath(homedir());
  const temp = canonicalPath(tmpdir());
  const runnerTemp = process.env.RUNNER_TEMP ? canonicalPath(process.env.RUNNER_TEMP) : null;
  const repo = canonicalPath(ROOT);
  const reject = (what) => {
    throw new Error(
      `拒绝使用站点目录 ${target}：它是${what}或其祖先/子目录。` +
        `默认用 ${DEFAULT_SITE_DIR}；CI 用 $RUNNER_TEMP 下的专用目录，别指向仓库或家目录。`,
    );
  };

  if (target === rootDir) reject('文件系统根目录');
  if (target === home) reject('$HOME');
  if (target === repo) reject('仓库根目录');
  if (target === temp) reject('系统临时目录本身');
  if (runnerTemp && target === runnerTemp) reject('$RUNNER_TEMP（运行器临时目录）本身');

  if (sameOrInside(target, repo) || sameOrInside(repo, target)) reject('仓库根目录');

  const insideTemp = sameOrInside(target, temp) && target !== temp;
  const insideRunnerTemp =
    runnerTemp !== null && target !== runnerTemp && sameOrInside(target, runnerTemp);
  if (!insideTemp) {
    if (sameOrInside(target, temp) || sameOrInside(temp, target)) reject('系统临时目录');
    if (!insideRunnerTemp && (sameOrInside(target, home) || sameOrInside(home, target))) reject('$HOME');
  }

  return target;
}

/** 本脚本唯一会删的条目：产物根、fixture、生成配置、pid、日志与临时目录。 */
function managedEntries(defaultId) {
  return [defaultId, E2E_VARIANT_ID, 'nginx.conf', 'mime.types', 'nginx.pid', 'error.log', 'logs', 'tmp'];
}

function ghostDocumentHtml() {
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>${E2E_GHOST_HEADING} · e2e fixture</title>
  </head>
  <body>
    <h1>${E2E_GHOST_HEADING}</h1>
    <p>这是 <code>scripts/variants-e2e-site.mjs</code> 造的第二套产物，不是产品前端。</p>
    <p>它只声明 / 与 /demos/:slug；其它 URL 应由边缘回退到默认文档。</p>
  </body>
</html>
`;
}

/** 读真实配置，构造 e2e 专用的两变种输入：默认版原样 + fixture ghost。 */
export function buildFixtureInputs({
  manifestText = readFileSync(SOURCE_MANIFEST, 'utf8'),
  frontendsText = readFileSync(FRONTENDS_CONFIG, 'utf8'),
  ghostSource = '',
} = {}) {
  const variants = JSON.parse(manifestText);
  const frontends = parseFrontendsConfig(frontendsText);
  if (!Array.isArray(variants)) throw new Error('源清单必须是变种数组');
  if (variants.some((variant) => variant.variantId === E2E_VARIANT_ID)) {
    throw new Error(`fixture 变种 id ${E2E_VARIANT_ID} 与真实变种重名；换一个 e2e 专用 id`);
  }
  const defaultId = frontends.default;
  const defaultVariant = variants.find((variant) => variant.variantId === defaultId);
  if (!defaultVariant) throw new Error(`源清单里没有默认变种 ${defaultId}`);

  return {
    defaultId,
    manifestText: JSON.stringify([
      defaultVariant,
      { variantId: E2E_VARIANT_ID, routes: [...E2E_GHOST_ROUTES] },
    ]),
    frontendsText: JSON.stringify({
      default: defaultId,
      enabled: [defaultId, E2E_VARIANT_ID],
      sources: { [defaultId]: 'web', [E2E_VARIANT_ID]: ghostSource || `${E2E_VARIANT_ID}/` },
    }),
  };
}

function assertDist(distDir, defaultId) {
  const indexPath = join(distDir, 'index.html');
  if (!existsSync(indexPath)) {
    throw new Error(
      `找不到前端产物：${indexPath}。先构建：pnpm --dir web build（两产物站点用的是真产物，不是 vite dev server）。`,
    );
  }
  const html = readFileSync(indexPath, 'utf8');
  const prefix = `/${defaultId}/assets/`;
  if (!html.includes(prefix)) {
    throw new Error(
      `${indexPath} 没有引用 ${prefix}——这份 dist 不是按 frontends.json 的默认变种 ${defaultId} 构建的。` +
        '重新跑 pnpm --dir web build（vite base 必须落在 /<id>/）。',
    );
  }
}

function writeStandaloneNginxConfig({ siteDir, fragment }) {
  const posix = toPosix(siteDir);
  return `# 由 scripts/variants-e2e-site.mjs 生成：独立主配置，把编译出来的容器片段装进 http{}。
# 片段本身来自 scripts/compile-variant-edge.mjs，仓库里没有第二份判定表。

worker_processes  1;
pid               ${posix}/nginx.pid;
error_log         ${posix}/error.log warn;

events {
    worker_connections 1024;
}

http {
    include           ${posix}/mime.types;
    default_type      application/octet-stream;
    access_log        ${posix}/logs/access.log;

    # 非 root 也能起：临时目录全部落在站点目录里。
    client_body_temp_path ${posix}/tmp/client_body;
    proxy_temp_path       ${posix}/tmp/proxy;
    fastcgi_temp_path     ${posix}/tmp/fastcgi;
    uwsgi_temp_path       ${posix}/tmp/uwsgi;
    scgi_temp_path        ${posix}/tmp/scgi;

${fragment}}
`;
}

/**
 * 准备站点目录（不启动任何进程）。
 * 返回 { siteDir, configPath, port, defaultId, ghostDocument }。
 */
export function prepareVariantsSite({
  siteDir = DEFAULT_SITE_DIR,
  distDir = join(ROOT, 'web', 'dist'),
  port = DEFAULT_PORT,
  apiUpstream = DEFAULT_API,
} = {}) {
  const target = assertSafeSiteDir(siteDir);
  assertApiUpstream(apiUpstream);
  if (!existsSync(SECURITY_HEADERS)) {
    throw new Error(`缺少 ${SECURITY_HEADERS}；两产物站点要用仓库里同一份安全头`);
  }
  if (!existsSync(PREVIEW_SECURITY_HEADERS)) {
    throw new Error(`缺少 ${PREVIEW_SECURITY_HEADERS}；预览站点要用独立安全头`);
  }

  const inputs = buildFixtureInputs({ ghostSource: toPosix(join(target, E2E_VARIANT_ID)) });
  assertDist(distDir, inputs.defaultId);

  // 不递归删整个 siteDir：只清本脚本自管的固定条目，别人放在同目录的东西保持原样。
  mkdirSync(target, { recursive: true });
  for (const entry of managedEntries(inputs.defaultId)) {
    rmSync(join(target, entry), { recursive: true, force: true });
  }
  for (const dir of ['logs', 'tmp/client_body', 'tmp/proxy', 'tmp/fastcgi', 'tmp/uwsgi', 'tmp/scgi']) {
    mkdirSync(join(target, dir), { recursive: true });
  }
  cpSync(distDir, join(target, inputs.defaultId), { recursive: true });

  const ghostDir = join(target, E2E_VARIANT_ID);
  mkdirSync(join(ghostDir, 'assets'), { recursive: true });
  writeFileSync(join(ghostDir, 'index.html'), ghostDocumentHtml());
  // 产物里放一个真资源：证明 /<id>/assets/ 是按产物前缀服务的，而不是靠回退。
  writeFileSync(join(ghostDir, 'assets', 'fixture.js'), `console.info(${JSON.stringify(E2E_GHOST_HEADING)});\n`);

  const { docker } = compileVariantEdge({
    manifestText: inputs.manifestText,
    frontendsText: inputs.frontendsText,
    targets: {
      ...EDGE_TARGETS,
      docker: {
        ...EDGE_TARGETS.docker,
        siteRoot: toPosix(target),
        apiUpstream,
        securityInclude: toPosix(SECURITY_HEADERS),
        previewSecurityInclude: toPosix(PREVIEW_SECURITY_HEADERS),
        listen: `127.0.0.1:${port}`,
      },
    },
  });

  writeFileSync(join(target, 'mime.types'), MIME_TYPES);
  const configPath = join(target, 'nginx.conf');
  writeFileSync(configPath, writeStandaloneNginxConfig({ siteDir: target, fragment: docker }));

  return {
    siteDir: target,
    configPath,
    port,
    apiUpstream,
    defaultId: inputs.defaultId,
    ghostDocument: join(ghostDir, 'index.html'),
  };
}

function nginxBinary() {
  return process.env.NGINX_BIN ?? 'nginx';
}

function assertNginxAvailable() {
  const bin = nginxBinary();
  const result = spawnSync(bin, ['-v'], { encoding: 'utf8' });
  if (result.error) {
    throw new Error(
      `两产物站点要真 nginx，但本机找不到 ${bin}（可用 NGINX_BIN 指定路径）。` +
        'CI 的 ubuntu-latest 用 apt 安装；本地请用 WSL2 / Linux，或装好 nginx 再跑 --serve。' +
        '只想生成站点目录时用 --prepare。',
    );
  }
}

function runNginx(args, options = {}) {
  return spawnSync(nginxBinary(), args, { encoding: 'utf8', ...options });
}

function tailLog(path, lines = 20) {
  if (!existsSync(path)) return '（没有 error.log）';
  const text = readFileSync(path, 'utf8').trimEnd().split('\n');
  return text.slice(-lines).join('\n');
}

function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function fatalLogLine(errorLog) {
  if (!existsSync(errorLog)) return '';
  return readFileSync(errorLog, 'utf8').split('\n').find((line) => line.includes('[emerg]')) ?? '';
}

async function assertApiReachable(apiUpstream) {
  const url = `http://${apiUpstream}/healthz`;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(3_000) });
    if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
  } catch (error) {
    throw new Error(
      `--api ${apiUpstream} 不可达（${url}）：${error.message}。` +
        '先起 Go API（CI 的 e2e job 有「起 Go API」这一步）。',
    );
  }
}

async function waitForHttp(url, { timeoutMs = 30_000, pidFile, errorLog } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = '无响应';
  while (Date.now() < deadline) {
    const fatal = errorLog ? fatalLogLine(errorLog) : '';
    if (fatal) throw new Error(`nginx 启动失败：${fatal.trim()}`);
    if (pidFile && existsSync(pidFile)) {
      const pid = Number(readFileSync(pidFile, 'utf8').trim());
      if (Number.isInteger(pid) && pid > 0 && !processAlive(pid)) {
        throw new Error(`nginx 启动后立即退出（pid ${pid} 不在了）`);
      }
    }
    try {
      const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(2_000) });
      if (response.status === 200) return;
      last = `HTTP ${response.status}`;
    } catch (error) {
      last = String(error);
    }
    await new Promise((done) => setTimeout(done, 250));
  }
  throw new Error(`等了 ${timeoutMs / 1000}s，${url} 还是没回 200（最后：${last}）`);
}

/** 准备站点并起真 nginx（前台脚本退出后 nginx 继续跑）；失败时给出可执行的下一步。 */
export async function serveVariantsSite(options = {}) {
  const site = prepareVariantsSite(options);
  assertNginxAvailable();
  await assertApiReachable(site.apiUpstream);
  const errorLog = join(site.siteDir, 'error.log');
  const nginxArgs = ['-c', site.configPath, '-p', site.siteDir, '-e', errorLog];

  const tested = runNginx(['-t', ...nginxArgs]);
  if (tested.status !== 0) {
    throw new Error(`nginx -t 没过（配置：${site.configPath}）：\n${tested.stderr || tested.stdout}`);
  }

  // stdio 交给 ignore：nginx 会 daemonize，常驻进程若继承 step 的管道，CI 会挂到超时。
  const started = runNginx(nginxArgs, { stdio: 'ignore' });
  if (started.status !== 0) {
    throw new Error(
      `nginx 没起来（端口 ${site.port} 被占用？）：\n${started.stderr || started.stdout}\nerror.log 末尾：\n${tailLog(errorLog)}`,
    );
  }

  const origin = `http://127.0.0.1:${site.port}`;
  try {
    await waitForHttp(`${origin}/`, { pidFile: join(site.siteDir, 'nginx.pid'), errorLog });
  } catch (error) {
    // 超时 / 早退都先收尸，别把一个半死的 nginx 留在 CI 机器上。
    try {
      stopVariantsSite({ siteDir: site.siteDir });
    } catch {
      // --stop 失败不覆盖原始错误；error.log 已经给出原因。
    }
    throw new Error(`${error.message}\nerror.log 末尾：\n${tailLog(errorLog)}`);
  }

  return { ...site, url: origin };
}

export function stopVariantsSite({ siteDir = DEFAULT_SITE_DIR } = {}) {
  const target = canonicalPath(siteDir);
  const pidFile = join(target, 'nginx.pid');
  if (!existsSync(pidFile)) return { stopped: false, siteDir: target };

  const pid = Number(readFileSync(pidFile, 'utf8').trim());
  if (!Number.isInteger(pid) || pid <= 0) throw new Error(`pid 文件不合法：${pidFile}`);
  if (!processAlive(pid)) {
    rmSync(pidFile, { force: true });
    return { stopped: false, siteDir: target };
  }

  // 先用 nginx 自己的优雅退出：让 master 收掉 worker。
  // 直接 SIGTERM master 在 Windows 上会把 worker 留成孤儿，端口仍然被占。
  const graceful = runNginx(
    ['-c', join(target, 'nginx.conf'), '-p', target, '-e', join(target, 'error.log'), '-s', 'quit'],
    { stdio: 'ignore' },
  );

  const waitGone = (timeoutMs) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && processAlive(pid)) sleepSync(100);
    return !processAlive(pid);
  };

  if (graceful.status !== 0 || !waitGone(10_000)) {
    // 优雅退出失败才直接发信号；这是兜底，不覆盖上面的正常路径。
    try {
      process.kill(pid, 'SIGTERM');
    } catch (error) {
      throw new Error(`停止 nginx 失败（pid ${pid}）：${error.message}`);
    }
    if (!waitGone(5_000)) throw new Error(`停止 nginx 超时（pid ${pid} 还在跑）`);
  }

  rmSync(pidFile, { force: true });
  return { stopped: true, siteDir: target };
}

function parseArgs(argv) {
  const options = {
    mode: 'prepare',
    siteDir: DEFAULT_SITE_DIR,
    distDir: join(ROOT, 'web', 'dist'),
    port: DEFAULT_PORT,
    apiUpstream: DEFAULT_API,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--serve') options.mode = 'serve';
    else if (arg === '--stop') options.mode = 'stop';
    else if (arg === '--prepare') options.mode = 'prepare';
    else if (arg === '--site') {
      const value = argv[++i];
      if (!value) throw new Error('--site 需要一个目录');
      options.siteDir = value;
    } else if (arg === '--dist') {
      const value = argv[++i];
      if (!value) throw new Error('--dist 需要一个目录');
      options.distDir = value;
    } else if (arg === '--port') {
      options.port = Number(argv[++i]);
    } else if (arg === '--api') {
      const value = String(argv[++i] ?? '').replace(/^https?:\/\//, '').replace(/\/+$/, '');
      options.apiUpstream = assertApiUpstream(value);
    } else throw new Error(`未知参数：${arg}`);
  }
  if (!Number.isInteger(options.port) || options.port <= 0 || options.port > 65535) {
    throw new Error(`--port 不是合法端口：${options.port}`);
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.mode === 'stop') {
    const { stopped, siteDir } = stopVariantsSite({ siteDir: options.siteDir });
    console.log(stopped ? `已停止：${siteDir}` : `没有在跑：${siteDir}`);
    return;
  }
  if (options.mode === 'serve') {
    const site = await serveVariantsSite(options);
    console.log(`两产物站点已起：${site.url}`);
    console.log(`  classic 产物：${join(site.siteDir, site.defaultId)}（来自 web/dist）`);
    console.log(`  fixture 变种：${join(site.siteDir, E2E_VARIANT_ID)}（${E2E_GHOST_ROUTES.join(' ')}）`);
    console.log(`  nginx 配置：${site.configPath}`);
    console.log('跑用例：E2E_SITE=variants APP_URL=' + site.url + ' pnpm --dir web test:e2e');
    return;
  }
  const site = prepareVariantsSite(options);
  console.log(`两产物站点已准备：${site.siteDir}`);
  console.log(`  ${site.defaultId} 产物：${join(site.siteDir, site.defaultId)}（来自 web/dist）`);
  console.log(`  fixture 变种：${join(site.siteDir, E2E_VARIANT_ID)}（${E2E_GHOST_ROUTES.join(' ')}）`);
  console.log(`  nginx 配置：${site.configPath}（未启动；加 --serve 起服务）`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  try {
    await main();
  } catch (error) {
    console.error(`两产物站点失败：${error.message}`);
    process.exitCode = 1;
  }
}
