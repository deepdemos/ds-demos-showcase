/**
 * 部署配置的结构门禁：关键的反代路径、SPA 回退、上传上限、安全头、服务单元。
 *
 * # 为什么需要这个
 *
 * 2026-11-09 之前，仓库里**没有任何 nginx 配置**。生产能跑起来靠的是当值的人记得住
 * 那几行——「/api/ 反代到 8080」「刷新深链要 try_files」「上传上限要够 200 MiB」。
 * 这类东西没法靠 code review 兜：它不是代码，谁都不读。
 *
 * 直接后果是那次预览 404：本地用 Vite dev server，生产用 nginx，两条路径的差异
 * （SPA 回退、前缀转发）没有任何东西在比。把配置收进仓库，至少让它和代码一起被读。
 *
 * # 判据
 *
 * 只判「结构还在」：
 *
 *   1. `deploy/nginx/deepdemos.conf` 与容器模板里五段反代（/api/ /healthz /preview/ /download/ /_frontend/）都在；
 *   2. SPA 回退按判定表走（`$uri $uri/ $spa_document_fallback` + `@spa_document_<id>`）；
 *   3. `client_max_body_size` 不小于契约允许的 200 MiB；
 *   4. `deploy/nginx/security-headers.conf` 有 CSP、nosniff、Referrer-Policy，
 *      且 CSP 含 `script-src 'self'`、`frame-ancestors`、`object-src 'none'`；
 *   5. `deploy/systemd/deepdemos-api.service` 有 EnvironmentFile 与 ExecStart。
 *   6. 裸机手册里的构建入口、安装产物、数据库命令和 ExecStart 对得上。
 *
 * # 它不能证明什么
 *
 * 语法正确、主机名对不对、上传真的能过、systemd 单元真的能起——**一条都证明不了**。
 * 2026-12-09 已在 WSL2 Docker 用 nginx 1.27-alpine 跑过 `nginx -t`，并在隔离配置与完整 compose 栈上
 * 验过缓存头、308、开关端点与兜底页；但生产的 TLS/证书与 `systemctl start` 仍未验，部署机仍要按
 * `docs/部署.md` §7 的验证清单走一遍。
 *
 * 唯一被真正加载过的是安全头：容器镜像把同一个 `deploy/nginx/security-headers.conf` 拷进
 * `/etc/nginx/snippets/` 并 include 四次；`docs/部署.md` §10.4 的记录只 grep 了 CSP 与 nosniff，
 * 另外两个头在 2026-11-13 的补测里单独确认。容器那条路的 web 层同样是 nginx（1.27-alpine），但主配置是另一份
 * `deploy/docker/nginx.conf.template`。所以容器跑通证明的是「这份片段在 1.27 上能加载、能发头」，
 * **不**证明这份主配置能用。
 *
 * 所以这道门禁的定位是「防止配置被整段删掉或改歪」，不是「证明部署可用」。
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  COOKIE_SPEC,
  EDGE_COMPILER,
  FRONTEND_SWITCH_GO,
  WEB_FALLBACK,
  checkVariantsCookie,
} from './check-variants-cookie.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const NGINX = join(ROOT, 'deploy', 'nginx', 'deepdemos.conf');
export const DOCKER_NGINX = join(ROOT, 'deploy', 'docker', 'nginx.conf.template');
export const HEADERS = join(ROOT, 'deploy', 'nginx', 'security-headers.conf');
export const PREVIEW_HEADERS = join(ROOT, 'deploy', 'nginx', 'preview-security-headers.conf');
export const UNIT = join(ROOT, 'deploy', 'systemd', 'deepdemos-api.service');

/** 契约允许 200 MiB 的压缩包；nginx 侧不能比它小。 */
export const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;

const PROXY_PATHS = ['/api/', '/healthz', '/preview/', '/download/', '/_frontend/'];

const CSP_MUST = ['script-src', "frame-ancestors 'none'", "object-src 'none'", "default-src 'self'"];

function extractLocationBlocks(config) {
  const blocks = [];
  const head = /location\s+([^\n{]+?)\s*\{/g;
  let match;
  while ((match = head.exec(config)) !== null) {
    const start = head.lastIndex;
    let depth = 1;
    let index = start;
    while (index < config.length && depth > 0) {
      const ch = config[index];
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
      index += 1;
    }
    if (depth === 0) {
      blocks.push({ selector: match[1].trim(), body: config.slice(start, index - 1) });
      head.lastIndex = index;
    }
  }
  return blocks;
}

/**
 * 边缘配置的缓存头/安全头逐块检查（宿主与容器两份配置都要过）。
 *
 * 为什么要逐块：add_header 在 location 里会整体覆盖 server 级，所以「server 级 include 了安全头」
 * 不代表每个带 add_header 的 location 都有；同理，文档出口少了 Vary: Cookie 会被 CDN 按 URL
 * 混发两套 HTML，资源段给 404 也带 immutable 会把错误缓存一年。
 */
export function checkEdgeCache(config, label) {
  const problems = [];
  if (!/absolute_redirect\s+off;/.test(config)) {
    problems.push(`${label} 没有 absolute_redirect off（302/308 会带内部端口）`);
  }

  const blocks = extractLocationBlocks(config);
  if (blocks.length === 0) problems.push(`${label} 没有 location 块`);

  let documents = 0;
  let assets = 0;
  for (const { selector, body } of blocks) {
    if (selector === '/preview/') {
      if (!/include\s+\S*preview-security-headers\.conf/.test(body)) {
        problems.push(`${label} 的 location /preview/ 必须 include preview-security-headers.conf（避免继承站点 CSP）`);
      }
      if (/include\s+\S*(?<!preview-)security-headers\.conf/.test(body)) {
        problems.push(`${label} 的 location /preview/ 不得 include 站点级 security-headers.conf`);
      }
      if (/add_header\s+Content-Security-Policy\b/i.test(body)) {
        problems.push(`${label} 的 location /preview/ 不得直接追加 Content-Security-Policy（由预览安全头片段与 Go 处理器分层控制）`);
      }
    } else if (/add_header/.test(body) && !/include\s+\S*(?<!preview-)security-headers\.conf/.test(body)) {
      problems.push(`${label} 的 location ${selector} 有 add_header 却没有 include 安全头（会整体覆盖 server 级）`);
    }

    const noCache = /add_header\s+Cache-Control\s+"no-cache"/.test(body);
    const vary = /add_header\s+Vary\s+"Cookie"/.test(body);
    if (noCache) {
      documents += 1;
      if (!vary) problems.push(`${label} 的文档出口 ${selector} 有 no-cache 但没有 Vary: Cookie`);
    } else if (vary) {
      problems.push(`${label} 的 ${selector} 有 Vary: Cookie 但没有 no-cache`);
    }

    const immutable = /add_header\s+Cache-Control\s+"[^"]*immutable"/.test(body);
    if (immutable) {
      assets += 1;
      if (!/\/assets\/$/.test(selector)) {
        problems.push(`${label} 的 ${selector} 有 immutable 但不在 /<id>/assets/ 资源段`);
      }
      if (/add_header\s+Cache-Control\s+"[^"]*immutable"[^;]*\balways\b/.test(body)) {
        problems.push(`${label} 的资源段 ${selector} 把 immutable 也加了 always（404 会被缓存一年）`);
      }
      if (noCache) problems.push(`${label} 的 ${selector} 同时有 no-cache 与 immutable`);
    }
  }
  if (documents === 0) problems.push(`${label} 没有任何 no-cache 的文档出口`);
  if (assets === 0) problems.push(`${label} 没有任何 immutable 的资源段`);

  const shim = blocks.find((block) => /return\s+308\s+\/classic\$request_uri;/.test(block.body));
  if (!shim) {
    problems.push(`${label} 没有 /assets/* → /classic 的 308 shim`);
  } else if (!/Cache-Control\s+"no-store"/.test(shim.body)) {
    problems.push(`${label} 的 /assets 308 没有 no-store`);
  }

  return problems;
}
const BARE_METAL_BINARIES = ['api', 'migrate', 'admin-grant'];

export function checkBareMetalCommands(docs, unit) {
  const problems = [];
  const sections = docs.split(/^## /m);
  const bashInSection = (number) => {
    const section = sections.find((text) => text.startsWith(`${number}. `)) ?? '';
    return [...section.matchAll(/^```bash\r?\n([\s\S]*?)^```\s*$/gm)].map((match) => match[1]).join('\n');
  };
  const setup = bashInSection(2);
  const builds = new Set();
  for (const [, name, target] of setup.matchAll(
    /^CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o "\$build_dir\/([\w-]+)" (\.\/cmd\/[\w-]+)\s*$/gm,
  )) {
    if (target !== `./cmd/${name}` || !existsSync(join(ROOT, 'backend', target, 'main.go'))) {
      problems.push(`docs/部署.md 的 ${target} 不是 ${name} 对应的 Go 构建入口`);
    } else {
      builds.add(name);
    }
  }

  const install = setup.match(/^sudo install -m 0755 (.+) \/usr\/local\/bin\/\s*$/m);
  const installed = new Set();
  for (const name of BARE_METAL_BINARIES) {
    if (builds.has(name) && install?.[1].split(/\s+/).includes(`"$build_dir/${name}"`)) {
      installed.add(`/usr/local/bin/${name}`);
    } else {
      problems.push(`docs/部署.md 缺少 /usr/local/bin/${name} 的构建或安装命令`);
    }
  }

  const database = bashInSection(4).replace(/(?:^|[ \t]+)#.*$/gm, '');
  const databaseCommands = new Set();
  const invocation = /(?:^|[ \t])(['"]?)((?:\.\/|\/usr\/local\/bin\/)[\w.-]+)\1(?=[ \t]|\r?$)([^\r\n]*)/gm;
  for (const [, , path, args] of database.matchAll(invocation)) {
    if (!installed.has(path)) problems.push(`docs/部署.md 调用了未通过裸机安装步骤提供的 ${path}`);
    if (path === '/usr/local/bin/migrate') {
      databaseCommands.add(`migrate ${args.trim().split(/\s+/).at(-1)}`);
    }
    if (path === '/usr/local/bin/admin-grant') databaseCommands.add('admin-grant');
  }
  for (const command of ['migrate up', 'migrate seed', 'admin-grant']) {
    if (!databaseCommands.has(command)) problems.push(`docs/部署.md §4 缺少 ${command} 命令`);
  }

  const execStart = unit.match(/^ExecStart=([^\s]+)/m)?.[1];
  if (execStart !== '/usr/local/bin/api' || !installed.has(execStart)) {
    problems.push('systemd 单元的 ExecStart 必须指向裸机安装的 /usr/local/bin/api');
  }
  return problems;
}

/** 把 `client_max_body_size 220m;` 解析成字节数；看不懂就返回 0。 */
export function parseBodySize(text) {
  const m = text.match(/client_max_body_size\s+(\d+)\s*([kKmMgG]?)\s*;/);
  if (!m) return 0;
  const value = Number(m[1]);
  const unit = m[2].toLowerCase();
  const scale = unit === 'k' ? 1024 : unit === 'm' ? 1024 * 1024 : unit === 'g' ? 1024 ** 3 : 1;
  return value * scale;
}

export function checkDeploy({ nginx, dockerNginx = '', headers, previewHeaders = '', unit }) {
  const problems = [...checkEdgeCache(nginx, 'deepdemos.conf')];
  if (dockerNginx) problems.push(...checkEdgeCache(dockerNginx, 'nginx.conf.template'));

  for (const path of PROXY_PATHS) {
    const block = new RegExp(`location\\s+(?:=\\s+)?${path.replace(/[/]/g, '\\/')}`)
    if (!block.test(nginx)) problems.push(`deepdemos.conf 里没有 ${path} 的反代段（那个前缀会 404）`);
  }

  const spaFallback = /try_files\s+\$uri\s+\$uri\/\s+\$spa_document_fallback\s*;/.test(nginx);
  const rootDocument = /location = \/\s*\{[\s\S]*?try_files\s+\/__spa_document_missing__\s+\$spa_document_fallback\s*;/.test(
    nginx,
  );
  const namedDocument = /location\s+@spa_document_\w+\s*\{[\s\S]*?try_files\s+\/[^\s;]+\/index\.html\s+=\s*404\s*;/.test(
    nginx,
  );
  if (!spaFallback || !rootDocument || !namedDocument) {
    problems.push(
      'deepdemos.conf 没有按判定表选文档的 SPA 回退（$uri $uri/ $spa_document_fallback + @spa_document_<id> 的 index.html 的 =404）',
    );
  }

  const size = parseBodySize(nginx);
  if (size < MAX_UPLOAD_BYTES) {
    problems.push(
      `deepdemos.conf 的 client_max_body_size 解析为 ${size} 字节，小于契约允许的 ${MAX_UPLOAD_BYTES}（200 MiB）`,
    );
  }

  if (!/include\s+\S*deepdemos-security-headers\.conf/.test(nginx)) {
    problems.push('deepdemos.conf 没有 include 安全头文件（location 里的 add_header 会整体覆盖 server 级）');
  }

  if (!/Content-Security-Policy/i.test(headers)) problems.push('security-headers.conf 里没有 Content-Security-Policy');
  if (!/X-Content-Type-Options\s+"?nosniff/i.test(headers)) problems.push('security-headers.conf 里没有 nosniff');
  if (!/Referrer-Policy/i.test(headers)) problems.push('security-headers.conf 里没有 Referrer-Policy');
  for (const part of CSP_MUST) {
    if (!headers.includes(part)) problems.push(`CSP 里缺少 ${part}`);
  }

  const activePreviewHeaders = previewHeaders.replace(/^\s*#.*$/gm, '');
  if (!activePreviewHeaders.trim()) {
    problems.push('preview-security-headers.conf 不能为空');
  } else {
    if (!/X-Content-Type-Options\s+"?nosniff/i.test(activePreviewHeaders)) {
      problems.push('preview-security-headers.conf 里没有 nosniff');
    }
    if (!/Referrer-Policy/i.test(activePreviewHeaders)) {
      problems.push('preview-security-headers.conf 里没有 Referrer-Policy');
    }
    if (!/Content-Security-Policy\s+"[^"]*frame-ancestors 'self'/i.test(activePreviewHeaders)) {
      problems.push("preview-security-headers.conf 里缺少 frame-ancestors 'self'");
    }
    for (const forbidden of ['script-src', 'default-src', "frame-ancestors 'none'", 'allow-same-origin']) {
      if (activePreviewHeaders.includes(forbidden)) {
        problems.push(`preview-security-headers.conf 不得包含 ${forbidden}`);
      }
    }
  }

  if (!/^EnvironmentFile=/m.test(unit)) problems.push('systemd 单元没有 EnvironmentFile=（密钥只能从那来）');
  if (!/^ExecStart=/m.test(unit)) problems.push('systemd 单元没有 ExecStart=');
  if (!/^\[Install\]/m.test(unit) || !/^WantedBy=/m.test(unit)) {
    problems.push('systemd 单元缺少 [Install] WantedBy=（enable 会失败）');
  }

  return { ok: problems.length === 0, problems };
}

function readOrExit(path, label) {
  if (!existsSync(path)) {
    console.error(`部署门禁失败：找不到${label} ${path}`);
    process.exit(1);
  }
  return readFileSync(path, 'utf8');
}

function main() {
  const unit = readOrExit(UNIT, 'systemd 单元');
  const result = checkDeploy({
    nginx: readOrExit(NGINX, '裸机 nginx 配置'),
    dockerNginx: readOrExit(DOCKER_NGINX, '容器 nginx 配置'),
    headers: readOrExit(HEADERS, '安全头文件'),
    previewHeaders: readOrExit(PREVIEW_HEADERS, '预览安全头文件'),
    unit,
  });
  const docs = readOrExit(join(ROOT, 'docs', '部署.md'), '部署文档');
  const cookieResult = checkVariantsCookie({
    cookieSpecText: readOrExit(COOKIE_SPEC, '变种 Cookie 规范'),
    goSource: readOrExit(FRONTEND_SWITCH_GO, 'Go 切换端点'),
    webFallbackSource: readOrExit(WEB_FALLBACK, '默认版回退提示'),
    edgeSource: readOrExit(EDGE_COMPILER, '边缘编译器'),
  });
  const problems = [...result.problems, ...checkBareMetalCommands(docs, unit), ...cookieResult.problems];
  if (problems.length > 0) {
    console.error('部署门禁失败：');
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log('部署门禁通过（五段反代、SPA 回退、缓存头逐块、上传上限、安全头、服务单元、裸机命令、变种 Cookie）');
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main();
}
