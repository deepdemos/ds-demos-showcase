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
 *   1. `deploy/nginx/deepdemos.conf` 里四段反代（/api/ /healthz /preview/ /download/）都在；
 *   2. SPA 文档回退经 `@spa_document`，且 `/`、`/index.html`、`@spa_document` 都带
 *      `Cache-Control: no-cache` + `Vary: Cookie`（内部重定向不能绕过缓存头）；
 *   3. 静态资源 `Cache-Control: immutable` 且 `try_files $uri =404`，`/_frontend` 是精确匹配；
 *   4. `client_max_body_size` 不小于契约允许的 200 MiB；
 *   5. `deploy/nginx/security-headers.conf` 有 CSP、nosniff、Referrer-Policy，
 *      且 CSP 含 `script-src 'self'`、`frame-ancestors`、`object-src 'none'`；
 *   6. `deploy/systemd/deepdemos-api.service` 有 EnvironmentFile 与 ExecStart。
 *   7. 裸机手册里的构建入口、安装产物、数据库命令和 ExecStart 对得上。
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

import { DEFAULT_VARIANT_ID, VARIANT_LAYOUT } from './variants-config.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const NGINX = join(ROOT, 'deploy', 'nginx', 'deepdemos.conf');
export const HEADERS = join(ROOT, 'deploy', 'nginx', 'security-headers.conf');
export const UNIT = join(ROOT, 'deploy', 'systemd', 'deepdemos-api.service');

/** 契约允许 200 MiB 的压缩包；nginx 侧不能比它小。 */
export const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;

const PROXY_PATHS = ['/api/', '/healthz', '/preview/', '/download/'];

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

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 取 `location <selector> { ... }` 的 body；配置里 location 不嵌套。 */
function locationBody(nginx, selector) {
  const match = new RegExp(`location\\s+${selector}\\s*\\{([\\s\\S]*?)\\}`).exec(nginx);
  return match?.[1] ?? '';
}

/** 80 端口跳转 server 里也有 `location /`；取带 SPA try_files 的那一个。 */
function spaLocationBody(nginx) {
  const pattern = /location\s+\/\s*\{([\s\S]*?)\}/g;
  for (const match of nginx.matchAll(pattern)) {
    if (/try_files\s+\$uri\s+\$uri\/\s+@spa_document\s*;/.test(match[1])) return match[1];
  }
  return '';
}

export function checkDeploy({ nginx, headers, unit }) {
  const problems = [];

  for (const path of PROXY_PATHS) {
    const block = new RegExp(`location\\s+(?:=\\s+)?${path.replace(/[/]/g, '\\/')}`);
    if (!block.test(nginx)) problems.push(`deepdemos.conf 里没有 ${path} 的反代段（那个前缀会 404）`);
  }

  // 文档回退必须走具名 location；try_files 的最后一项是内部重定向，
  // 只给根 index.html 加头会让变种文档在重定向后丢头。
  const documentLocations = [
    ['location = /', '=\\s+\\/'],
    ['location = /index.html', '=\\s+\\/index\\.html'],
    ['location @spa_document', '@spa_document'],
  ];
  for (const [label, selector] of documentLocations) {
    const body = locationBody(nginx, selector);
    if (!body) {
      problems.push(`deepdemos.conf 里没有 ${label}（SPA 文档回退会绕开文档头或 404）`);
      continue;
    }
    if (!/add_header\s+Cache-Control\s+"no-cache"/.test(body)) {
      problems.push(`${label} 没有 Cache-Control "no-cache"（文档会被缓存成旧变种）`);
    }
    if (!/add_header\s+Vary\s+"Cookie"/.test(body)) {
      problems.push(`${label} 没有 Vary: Cookie（CDN 会把一份文档发给所有变种）`);
    }
  }

  const spa = spaLocationBody(nginx);
  if (!spa) {
    problems.push('deepdemos.conf 的 location / 没有 SPA 回退 try_files $uri $uri/ @spa_document（刷新深链会 404）');
  }

  const assetsPrefix = VARIANT_LAYOUT[DEFAULT_VARIANT_ID].assetsPrefix;
  const assets = locationBody(nginx, escapeRegExp(assetsPrefix));
  if (!assets) {
    problems.push(`deepdemos.conf 里没有 ${assetsPrefix} 资源段`);
  } else {
    if (!/add_header\s+Cache-Control\s+"public,\s*max-age=31536000,\s*immutable"/.test(assets)) {
      problems.push(`${assetsPrefix} 没有长缓存 immutable（带哈希资源被反复回源）`);
    }
    if (!/try_files\s+\$uri\s+=404\s*;/.test(assets)) {
      problems.push(`${assetsPrefix} 必须 try_files $uri =404（缺失资源会落 SPA 文档）`);
    }
  }

  if (!/location\s+=\s+\/_frontend\s*\{/.test(nginx)) {
    problems.push('deepdemos.conf 没有精确 location = /_frontend（裸路径会掉进 SPA 兜底）');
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
    nginx: readOrExit(NGINX, 'nginx 配置'),
    headers: readOrExit(HEADERS, '安全头文件'),
    unit,
  });
  const docs = readOrExit(join(ROOT, 'docs', '部署.md'), '部署文档');
  const problems = [...result.problems, ...checkBareMetalCommands(docs, unit)];
  if (problems.length > 0) {
    console.error('部署门禁失败：');
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log('部署门禁通过（四段反代、SPA 回退、上传上限、安全头、服务单元、裸机命令）');
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main();
}
