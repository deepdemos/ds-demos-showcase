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
 *   1. 宿主 `deploy/nginx/deepdemos.conf` 与容器 `deploy/docker/nginx.conf.template`
 *      五段反代（/api/ /healthz /preview/ /download/ /_frontend/）都在；
 *   2. 每个启用变种都有文档出口：默认版 `/`、`/index.html`、`@spa_document`，
 *      非默认变种 `artifactRoot` / `artifactRoot/index.html` / `@spa_document_<id>`，
 *      且都带 `Cache-Control: no-cache` + `Vary: Cookie`（内部重定向不能绕过缓存头）；
 *   3. cookie 判定表把 labs 的已声明路由映射到自己的文档，未声明路由落默认版；
 *      变种文档缺失时 `@spa_document_<id>` 回退 `@spa_document`，资源段仍 404；
 *   4. 每个变种的静态资源前缀各自 `Cache-Control: immutable` 且 `try_files $uri =404`；
 *      `/_frontend/` 前缀代理 Go 切换端点，`/_frontend` 精确匹配独立静态 HTML（不落 SPA）；
 *   5. `location /` 的最后一项 `try_files` 必须是 cookie 判定表，不逐字匹配旧写法；
 *   6. 每个出现 `add_header` 的 location 都必须 include 安全头（否则会整体覆盖 server 级）；
 *   7. `client_max_body_size` 不小于契约允许的 200 MiB；
 *   8. `deploy/nginx/security-headers.conf` 有 CSP、nosniff、Referrer-Policy，
 *      且 CSP 含 `script-src 'self'`、`frame-ancestors`、`object-src 'none'`；
 *   9. `deploy/systemd/deepdemos-api.service` 有 EnvironmentFile 与 ExecStart。
 *   10. 裸机手册里的构建入口、安装产物、数据库命令和 ExecStart 对得上。
 *
 * # 它不能证明什么
 *
 * 语法正确、主机名对不对、上传真的能过、systemd 单元真的能起——**一条都证明不了**。
 * `deploy/nginx/deepdemos.conf` 与 `deploy/systemd/deepdemos-api.service`
 * 都没有被 `nginx -t` / `systemctl start` 加载过：宿主与 WSL 的 rootfs 里都没有 nginx，**这份主配置的**
 * 反代一次都没跑过，只能靠 `docs/部署.md` §7 的验证清单在部署机上验。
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

import { DEFAULT_VARIANT_ID, SOURCE_MANIFEST, VARIANT_LAYOUT } from './variants-config.mjs';
import { compilePattern } from './variant-matcher.mjs';
import { COOKIE_SPEC, FRONTEND_SWITCH_GO, checkVariantsCookie } from './check-variants-cookie.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const NGINX = join(ROOT, 'deploy', 'nginx', 'deepdemos.conf');
export const DOCKER_NGINX = join(ROOT, 'deploy', 'docker', 'nginx.conf.template');
export const HEADERS = join(ROOT, 'deploy', 'nginx', 'security-headers.conf');
export const UNIT = join(ROOT, 'deploy', 'systemd', 'deepdemos-api.service');

/** 契约允许 200 MiB 的压缩包；nginx 侧不能比它小。 */
export const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;

const PROXY_PATHS = ['/api/', '/healthz', '/preview/', '/download/', '/_frontend/'];

const CSP_MUST = ['script-src', 'frame-ancestors', "object-src 'none'", "default-src 'self'"];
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

const SECURITY_INCLUDE = /include\s+\S*security-headers\.conf/;
const DOC_NO_CACHE = /add_header\s+Cache-Control\s+"no-cache"/;
const DOC_VARY = /add_header\s+Vary\s+"Cookie"/;
const ASSET_IMMUTABLE = /add_header\s+Cache-Control\s+"public,\s*max-age=31536000,\s*immutable"/;

/** 取配置里的全部 `location <selector> { ... }`；location 不嵌套。 */
function locationBlocks(config) {
  const blocks = [];
  const pattern = /^[ \t]*location\s+([^{]+?)\s*\{([\s\S]*?)\}/gm;
  for (const match of config.matchAll(pattern)) {
    blocks.push({ selector: match[1].trim(), body: match[2] });
  }
  return blocks;
}

function documentPathFor(layoutEntry) {
  const root = layoutEntry.artifactRoot.endsWith('/')
    ? layoutEntry.artifactRoot
    : `${layoutEntry.artifactRoot}/`;
  return `${root}index.html`;
}

/** 取配置里的 `map <key> <var> { ... }`。 */
function mapBlocks(config) {
  const blocks = [];
  const pattern = /^[ \t]*map\s+([^{]+?)\s*\{([\s\S]*?)\}/gm;
  for (const match of config.matchAll(pattern)) {
    blocks.push({ key: match[1].trim(), body: match[2] });
  }
  return blocks;
}

/** 取 `location /` 的 try_files 最后一项；它必须是文档回退的具名 location。 */
function tryFilesLastToken(body) {
  const match = body.match(/try_files\s+([^;]+);/);
  return match?.[1].trim().split(/\s+/).at(-1) ?? '';
}

/**
 * 一份边缘配置的结构断言。宿主与容器各跑一次，问题里带目标名，
 * 这样任一文件坏掉都能独立失败，而不是只查第一份。
 */
function checkEdgeConfig(config, label, variants) {
  const problems = [];
  const blocks = locationBlocks(config);
  const find = (selector, predicate = () => true) =>
    blocks.find((block) => block.selector === selector && predicate(block.body))?.body ?? '';

  for (const path of PROXY_PATHS) {
    if (!blocks.some((block) => block.selector === path || block.selector === `= ${path}`)) {
      problems.push(`${label} 里没有 ${path} 的反代段（那个前缀会 404）`);
    }
  }

  for (const variant of variants) {
    const layoutEntry = VARIANT_LAYOUT[variant.variantId];
    if (!layoutEntry) {
      problems.push(`${label} 的变种 ${variant.variantId} 没有登记产物布局`);
      continue;
    }
    const isDefault = variant.default === true;
    const root = layoutEntry.artifactRoot;
    const documentPath = documentPathFor(layoutEntry);
    const fallback = isDefault ? '@spa_document' : `@spa_document_${variant.variantId}`;
    const directSelectors = isDefault
      ? ['= /', '= /index.html']
      : [`= ${root}`, `= ${documentPath}`];

    for (const selector of [...directSelectors, fallback]) {
      const body = find(selector);
      if (!body) {
        problems.push(`${label} 里没有 location ${selector}（${variant.variantId} 文档出口缺失）`);
        continue;
      }
      if (!DOC_NO_CACHE.test(body)) {
        problems.push(`${label} 的 location ${selector} 没有 Cache-Control "no-cache"（文档会被缓存成旧变种）`);
      }
      if (!DOC_VARY.test(body)) {
        problems.push(`${label} 的 location ${selector} 没有 Vary: Cookie（CDN 会把一份文档发给所有变种）`);
      }
    }

    const prefixSelector = isDefault ? '/' : root;
    const expectedPrefixFallback = isDefault ? '$spa_document_fallback' : fallback;
    const prefixBody = find(prefixSelector, (body) => /try_files\s+/.test(body));
    if (!prefixBody) {
      problems.push(`${label} 的 location ${prefixSelector} 没有 SPA 回退（刷新深链会 404）`);
    } else if (tryFilesLastToken(prefixBody) !== expectedPrefixFallback) {
      problems.push(`${label} 的 location ${prefixSelector} 最后回退项必须是 ${expectedPrefixFallback}`);
    }

    if (isDefault) {
      if (!DOC_NO_CACHE.test(prefixBody ?? '')) {
        problems.push(`${label} 的 location / 没有 Cache-Control "no-cache"（文档会被缓存成旧变种）`);
      }
      if (!DOC_VARY.test(prefixBody ?? '')) {
        problems.push(`${label} 的 location / 没有 Vary: Cookie（CDN 会把一份文档发给所有变种）`);
      }
    } else {
      const expectedTry = `try_files ${documentPath} @spa_document;`;
      const ownDocument = find(`= ${root}`) || find(`= ${documentPath}`);
      if (ownDocument && !ownDocument.replace(/\s+/g, ' ').includes(expectedTry)) {
        problems.push(`${label} 的 ${root} 文档缺失时必须回退 @spa_document（不能 404）`);
      }
      const fallbackBody = find(fallback);
      if (fallbackBody && !fallbackBody.replace(/\s+/g, ' ').includes(expectedTry)) {
        problems.push(`${label} 的 ${fallback} 文档缺失时必须回退 @spa_document（不能 404）`);
      }
    }

    const assets = find(layoutEntry.assetsPrefix);
    if (!assets) {
      problems.push(`${label} 里没有 ${layoutEntry.assetsPrefix} 资源段`);
    } else {
      if (!ASSET_IMMUTABLE.test(assets)) {
        problems.push(`${label} 的 ${layoutEntry.assetsPrefix} 没有长缓存 immutable（带哈希资源被反复回源）`);
      }
      if (!/try_files\s+\$uri\s+=404\s*;/.test(assets)) {
        problems.push(`${label} 的 ${layoutEntry.assetsPrefix} 必须 try_files $uri =404（缺失资源会落 SPA 文档）`);
      }
    }
  }

  const nonDefaultVariants = variants.filter((variant) => variant.default !== true);
  if (nonDefaultVariants.length > 0) {
    const maps = mapBlocks(config);
    const cookieMap = maps.find((block) => /\$http_cookie/.test(block.key));
    if (!cookieMap) {
      problems.push(`${label} 没有 cookie → 变种的判定表（labs cookie 不会生效）`);
    } else {
      const coversProd = /(?:^|[:|(])__Host-dd_variant(?:[:|)])/.test(cookieMap.body);
      const coversDev = /(?:^|[:|(])dd_variant(?:[:|)])/.test(cookieMap.body);
      if (!coversProd || !coversDev) {
        problems.push(`${label} 的 cookie 判定表没有同时覆盖生产/开发 cookie 名`);
      }
      for (const variant of nonDefaultVariants) {
        if (!cookieMap.body.includes(`=${variant.variantId}`)) {
          problems.push(`${label} 的 cookie 判定表没有 ${variant.variantId}`);
        }
      }
    }

    const documentMap = maps.find((block) => /\$spa_document_fallback/.test(block.key));
    if (!documentMap) {
      problems.push(`${label} 没有 URL → 文档的判定表（未实现路由无法回退默认版）`);
    } else {
      if (!/default\s+@spa_document\s*;/.test(documentMap.body)) {
        problems.push(`${label} 的 URL 判定表默认必须落 @spa_document`);
      }
      for (const variant of nonDefaultVariants) {
        for (const route of variant.routes) {
          const source = compilePattern(route).regexp.source.replace(/^\^/, '');
          if (!documentMap.body.includes(`"~^${variant.variantId}:${source}"`)) {
            problems.push(`${label} 的 URL 判定表缺少 ${variant.variantId} 的 ${route}（会回退到默认版或 404）`);
          }
        }
      }
    }
  }

  const fallbackPage = find('= /_frontend');
  if (!fallbackPage) {
    problems.push(`${label} 没有精确 location = /_frontend（裸路径会掉进 SPA 兜底）`);
  } else {
    // 兜底页必须自己是一份静态 HTML，不能靠 SPA 客户端脚本渲染：变种脚本整体坏掉时
    // 它仍要能回到默认版。否则「兜底」只是换了一套同样会白屏的 JS。
    if (!/default_type\s+text\/html/.test(fallbackPage)) {
      problems.push(`${label} 的 /_frontend 没有 default_type text/html`);
    }
    if (!/return\s+200\s+['"]<!doctype html/i.test(fallbackPage)) {
      problems.push(`${label} 的 /_frontend 没有直接返回静态 HTML`);
    }
    if (!/X-Robots-Tag\s+"?noindex/i.test(fallbackPage)) {
      problems.push(`${label} 的 /_frontend 没有 X-Robots-Tag noindex`);
    }
    if (!/href=\"\/_frontend\/classic\?next=\//.test(fallbackPage)) {
      problems.push(`${label} 的 /_frontend 没有切回默认版的链接`);
    }
    if (/id=\"root\"/.test(fallbackPage)) {
      problems.push(`${label} 的 /_frontend 依赖 SPA 根节点，脚本坏掉时会白屏`);
    }
  }

  // add_header 在 location 里会整体覆盖 server 级；只要出现 add_header，就必须重新 include。
  for (const { selector, body } of blocks) {
    if (/\badd_header\b/.test(body) && !SECURITY_INCLUDE.test(body)) {
      problems.push(`${label} 的 location ${selector} 有 add_header 但缺安全头 include（会静默丢 CSP）`);
    }
  }

  const size = parseBodySize(config);
  if (size < MAX_UPLOAD_BYTES) {
    problems.push(
      `${label} 的 client_max_body_size 解析为 ${size} 字节，小于契约允许的 ${MAX_UPLOAD_BYTES}（200 MiB）`,
    );
  }

  if (!SECURITY_INCLUDE.test(config)) {
    problems.push(`${label} 没有 include 安全头文件（location 里的 add_header 会整体覆盖 server 级）`);
  }
  return problems;
}

export function checkDeploy({
  nginx,
  dockerNginx,
  headers,
  unit,
  variants = [{ variantId: DEFAULT_VARIANT_ID, default: true, enabled: true }],
}) {
  const problems = [];
  const enabledVariants = variants.filter((variant) => variant.enabled !== false);
  if (enabledVariants.length === 0) {
    problems.push('源清单里没有启用的变种，无法检查文档出口');
  }

  problems.push(...checkEdgeConfig(nginx, '宿主配置', enabledVariants));
  if (dockerNginx !== undefined) {
    problems.push(...checkEdgeConfig(dockerNginx, '容器配置', enabledVariants));
  }

  if (!/Content-Security-Policy/i.test(headers)) problems.push('security-headers.conf 里没有 Content-Security-Policy');
  if (!/X-Content-Type-Options\s+"?nosniff/i.test(headers)) problems.push('security-headers.conf 里没有 nosniff');
  if (!/Referrer-Policy/i.test(headers)) problems.push('security-headers.conf 里没有 Referrer-Policy');
  for (const part of CSP_MUST) {
    if (!headers.includes(part)) problems.push(`CSP 里缺少 ${part}`);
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
  let variants;
  try {
    variants = JSON.parse(readOrExit(SOURCE_MANIFEST, '变种源清单')).filter((variant) => variant.enabled);
  } catch (error) {
    console.error(`部署门禁失败：源清单不是合法 JSON（${error.message}）`);
    process.exit(1);
  }
  const result = checkDeploy({
    nginx: readOrExit(NGINX, 'nginx 配置'),
    dockerNginx: readOrExit(DOCKER_NGINX, '容器 nginx 配置'),
    headers: readOrExit(HEADERS, '安全头文件'),
    unit,
    variants,
  });
  const docs = readOrExit(join(ROOT, 'docs', '部署.md'), '部署文档');
  const cookieResult = checkVariantsCookie({
    cookieSpecText: readOrExit(COOKIE_SPEC, '变种 Cookie 规范'),
    goSource: readOrExit(FRONTEND_SWITCH_GO, 'Go 切换端点'),
  });
  const problems = [...result.problems, ...checkBareMetalCommands(docs, unit), ...cookieResult.problems];
  if (problems.length > 0) {
    console.error('部署门禁失败：');
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log('部署门禁通过（两份边缘配置、五段反代、SPA 回退、上传上限、安全头、服务单元、裸机命令、变种 Cookie）');
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main();
}
