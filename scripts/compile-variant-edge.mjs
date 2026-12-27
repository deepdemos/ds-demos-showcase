#!/usr/bin/env node
/**
 * 变种边缘配置编译器（运行期角色版）。
 *
 * 输入：
 *   - frontends.json：谁是 default、谁 enabled、源码目录在哪；
 *   - deploy/variants/source-manifest.json：每套前端认识哪些 URL；
 *   - 目录布局由 id 派生：每套前端一律 /<id>/ + /<id>/assets/。
 *
 * 输出：
 *   - deploy/nginx/deepdemos.conf
 *   - deploy/docker/nginx.conf.template
 *   - deploy/variants/build-meta.json
 *
 * 关键变化（相对 #741）：
 *   - 没有「默认版占根」：所有变种（包括默认）都有自己的 /<id>/ 产物；
 *   - 根路径 / 与 /index.html 由 cookie 判定表选择当前 default 或变种的文档；
 *   - 换 default 只改 frontends.json，边缘配置重新生成即可，不搬产物；
 *   - /assets/* 只保留一个发布周期的 308 兼容跳转到 /classic/assets/*。
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { compilePattern } from './variant-matcher.mjs';
import {
  FRONTENDS_CONFIG,
  SOURCE_MANIFEST,
  buildVariantLayout,
  parseFrontendsConfig,
} from './variants-config.mjs';

export const BUILD_META = join(ROOT_DIR(), 'deploy', 'variants', 'build-meta.json');
function ROOT_DIR() {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..');
}

const COMPILER_VERSION = 'edge-compiler/10';
const LEGACY_ROOT_VARIANT = 'classic';

/** 容器模板里的占位符，由官方镜像 envsubst；只有它允许不是 host:port。 */
const API_UPSTREAM_PLACEHOLDER = '${API_UPSTREAM}';
const HOST_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/;
const PORT_PATTERN = /^\d{1,5}$/;

function assertPort(portText, what) {
  const port = Number(portText);
  if (!PORT_PATTERN.test(portText) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${what} 的端口不合法：${portText}（只接受 1–65535）`);
  }
  return port;
}

/** `--api` / upstream 只接受 host:port：协议、路径、IPv6 一律拒绝，免得 nginx 配置被拼坏。 */
export function assertApiUpstream(value) {
  const text = String(value ?? '');
  const parts = text.split(':');
  if (parts.length !== 2 || !HOST_PATTERN.test(parts[0])) {
    throw new Error(`API 上游必须写成 host:port（例如 127.0.0.1:8080），实际：${JSON.stringify(text)}`);
  }
  assertPort(parts[1], 'API 上游');
  return text;
}

/** nginx `listen` 只接受 port 或 host:port；校验格式与端口范围。 */
export function assertListen(value) {
  const text = String(value ?? '');
  const parts = text.split(':');
  if (parts.length === 1) {
    assertPort(parts[0], 'listen');
    return text;
  }
  if (parts.length !== 2 || !HOST_PATTERN.test(parts[0])) {
    throw new Error(`listen 必须是 port 或 host:port（例如 127.0.0.1:8081），实际：${JSON.stringify(text)}`);
  }
  assertPort(parts[1], 'listen');
  return text;
}

export const EDGE_TARGETS = Object.freeze({
  host: Object.freeze({
    name: 'host',
    apiUpstream: '127.0.0.1:8080',
    siteRoot: '/srv/deepdemos/web',
    securityInclude: '/etc/nginx/conf.d/deepdemos-security-headers.conf',
    previewSecurityInclude: '/etc/nginx/conf.d/deepdemos-preview-security-headers.conf',
    tls: true,
    output: join(ROOT_DIR(), 'deploy', 'nginx', 'deepdemos.conf'),
  }),
  docker: Object.freeze({
    name: 'docker',
    apiUpstream: '${API_UPSTREAM}',
    siteRoot: '/usr/share/nginx/html',
    securityInclude: '/etc/nginx/snippets/security-headers.conf',
    previewSecurityInclude: '/etc/nginx/snippets/preview-security-headers.conf',
    listen: '80',
    tls: false,
    output: join(ROOT_DIR(), 'deploy', 'docker', 'nginx.conf.template'),
  }),
});

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function parseManifest(manifestText) {
  const variants = JSON.parse(manifestText);
  if (!Array.isArray(variants)) throw new Error('源清单必须是变种数组');
  return variants;
}

function documentPathFor(layoutEntry) {
  const prefix = layoutEntry.artifactRoot.endsWith('/')
    ? layoutEntry.artifactRoot
    : `${layoutEntry.artifactRoot}/`;
  return `${prefix}index.html`;
}

function compiledRouteRegexes(variant) {
  return variant.routes.map((route) => compilePattern(route).regexp.source);
}

function validateInputs({ variants, frontends, layout }) {
  for (const id of frontends.enabled) {
    if (!variants.some((variant) => variant.variantId === id)) {
      throw new Error(`frontends.json 启用了源清单里不存在的变种：${id}`);
    }
  }
  const defaultVariant = variants.find((variant) => variant.variantId === frontends.default);
  if (!defaultVariant) throw new Error(`源清单里没有默认变种 ${frontends.default}`);
  if (!frontends.enabled.includes(frontends.default)) {
    throw new Error('frontends.json 的 default 必须在 enabled 内');
  }
  for (const variant of variants) {
    if (!layout[variant.variantId]) throw new Error(`变种缺少产物布局：${variant.variantId}`);
  }
  return { defaultVariant, enabledVariants: variants.filter((variant) => frontends.enabled.includes(variant.variantId)) };
}

export function buildEdgeMeta({
  manifestText,
  frontendsText,
  variants = parseManifest(manifestText),
  frontends = parseFrontendsConfig(frontendsText),
  layout = buildVariantLayout(variants.map((variant) => variant.variantId)),
}) {
  const { enabledVariants } = validateInputs({ variants, frontends, layout });
  const variantMeta = {};
  for (const variant of enabledVariants) {
    const layoutEntry = layout[variant.variantId];
    variantMeta[variant.variantId] = {
      artifactRoot: layoutEntry.artifactRoot,
      document: documentPathFor(layoutEntry),
      routeRegexes: compiledRouteRegexes(variant),
    };
  }

  const digest = sha256(
    `${manifestText}\n${frontendsText}\n${JSON.stringify(layout)}\n${COMPILER_VERSION}`,
  );
  return {
    buildId: `sha256:${digest.slice(0, 16)}`,
    sourceManifestSha256: sha256(manifestText),
    note: '边沿配置覆盖所有启用变种；每套产物落在自己的 /<id>/；build-meta 只登记启用变种。buildId 只落在产物旁元数据，不写入源清单。',
    variants: variantMeta,
  };
}

function escapeMapRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const VARIANT_COOKIE_NAMES = ['__Host-dd_variant', 'dd_variant'];

function renderVariantCookieMap(variants, frontends) {
  const names = VARIANT_COOKIE_NAMES.map(escapeMapRegex).join('|');
  const entries = variants
    .filter((variant) => variant.variantId !== frontends.default)
    .map((variant) => {
      const enabled = frontends.enabled.includes(variant.variantId);
      const value = enabled ? variant.variantId : `${variant.variantId}!`;
      return `    "~*(?:^|;\\s*)(?:${names})=${escapeMapRegex(variant.variantId)}(?:;|$)" "${value}";`;
    });
  return `map $http_cookie $variant_cookie {
    default "";
${entries.join('\n')}
}`;
}

function renderVariantDocumentMap(variants, frontends) {
  const entries = [];
  for (const variant of variants) {
    if (variant.variantId === frontends.default) continue;
    if (!frontends.enabled.includes(variant.variantId)) {
      entries.push(`    "~^${variant.variantId}!:" @spa_document_fallback;`);
      continue;
    }
    for (const route of variant.routes) {
      const source = compilePattern(route).regexp.source.replace(/^\^/, '');
      entries.push(`    "~^${variant.variantId}:${source}" @spa_document_${variant.variantId};`);
    }
    if (variant.routes.includes('/')) {
      entries.push(`    "~^${variant.variantId}:\\/index\\.html$" @spa_document_${variant.variantId};`);
    }
  }
  return `map "$variant_cookie:$uri" $spa_document_fallback {
    default @spa_document_${frontends.default};
${entries.join('\n')}
}`;
}

function renderVariantNoticeMap(variants, frontends) {
  const entries = variants
    .filter((variant) => variant.variantId !== frontends.default)
    .filter((variant) => !frontends.enabled.includes(variant.variantId))
    .map((variant) => `    "~^${escapeMapRegex(variant.variantId)}!$" "${variant.variantId}";`);
  return `map $variant_cookie $variant_fallback_notice {
    default "";
${entries.join('\n')}
}`;
}

function renderVariantMaps(variants, frontends) {
  return `${renderVariantCookieMap(variants, frontends)}

${renderVariantDocumentMap(variants, frontends)}

${renderVariantNoticeMap(variants, frontends)}`;
}

function renderVariantFrontend(target, variant, layoutEntry, frontends) {
  const id = variant.variantId;
  const isDefault = id === frontends.default;
  const enabled = frontends.enabled.includes(id);
  const assets = layoutEntry.assetsPrefix;
  const root = layoutEntry.artifactRoot;
  const documentPath = documentPathFor(layoutEntry);
  const defaultFallback = `@spa_document_${frontends.default}`;
  const named = `@spa_document_${id}`;

  if (!enabled) {
    return `    # ---- 前端（${id}，已下线）：产物可留，但资源与页面都不再可达 ----
    location ${assets} {
        include ${target.securityInclude};
        add_header Cache-Control "public, max-age=31536000, immutable";
        try_files $uri =404;
    }

    location ${root} {
        return 404;
    }`;
  }

  const documentFallback = isDefault ? '=404' : defaultFallback;
  return `    # ---- 前端（${id}）：带哈希的产物可以长缓存 ----
    location ${assets} {
        include ${target.securityInclude};
        add_header Cache-Control "public, max-age=31536000, immutable";
        try_files $uri =404;
    }

    # 直接访问产物根与 index.html：不依赖 cookie；缺产物时非默认回退默认。
    location = ${root} {
        include ${target.securityInclude};
        add_header Cache-Control "no-cache" always;
        add_header Vary "Cookie" always;
        try_files ${documentPath} ${documentFallback};
    }

    location = ${documentPath} {
        include ${target.securityInclude};
        add_header Cache-Control "no-cache" always;
        add_header Vary "Cookie" always;
        try_files ${documentPath} ${documentFallback};
    }

    # 产物子路径只服务真实文件；不要把 /<id>/foo 当成 SPA 路由。
    location ${root} {
        try_files $uri $uri/ =404;
    }

    # 具名回退：所有未命中文件的 SPA 路由都走这里，文档缓存头不会在内部重定向后丢。
    location ${named} {
        include ${target.securityInclude};
        add_header Cache-Control "no-cache" always;
        add_header Vary "Cookie" always;
        try_files ${documentPath} ${isDefault ? '=404' : defaultFallback};
    }`;
}

function renderFrontend(target, variants, frontends, layout) {
  const { defaultVariant, enabledVariants } = validateInputs({ variants, frontends, layout });
  const blocks = variants
    .filter((variant) => variant.variantId !== defaultVariant.variantId)
    .map((variant) => renderVariantFrontend(target, variant, layout[variant.variantId], frontends));
  blocks.push(renderVariantFrontend(target, defaultVariant, layout[defaultVariant.variantId], frontends));

  if (variants.some((variant) => variant.variantId === LEGACY_ROOT_VARIANT)) {
    blocks.push(`    # 一次性兼容：旧默认版 HTML 里的 /assets/* 仍指向 classic 的资产。
    # 只保留一个发布周期；新 HTML 已引用 /classic/assets/*。
    location /assets/ {
        include ${target.securityInclude};
        add_header Cache-Control "no-store" always;
        return 308 /classic$request_uri;
    }`);
  }

  blocks.push(`    # 下线变种的文档回退：默认版 HTML + 一条短时提示 cookie（默认版 UI 读取后删除）。
    location @spa_document_fallback {
        include ${target.securityInclude};
        add_header Cache-Control "no-cache" always;
        add_header Vary "Cookie" always;
        add_header Set-Cookie "dd_variant_fallback=$variant_fallback_notice; Path=/; Max-Age=60; SameSite=Lax" always;
        try_files ${layout[frontends.default].artifactRoot}index.html =404;
    }`);

  blocks.push(`    # 独立兜底页：不读 SPA、不依赖任何 JS；即使变种脚本整体崩掉也能回到默认版。
    # 裸 /_frontend 必须精确命中；/_frontend/<id> 仍由 #732 的切换端点接管。
    location = /_frontend {
        include ${target.securityInclude};
        add_header Cache-Control "no-store" always;
        add_header X-Robots-Tag "noindex" always;
        default_type text/html;
        charset utf-8;
        return 200 '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>前端不可用 · DeepDemos</title><h1>这套前端暂时不可用</h1><p>当前选择的变种没有启用，或它的页面脚本坏了。可以回到默认版继续浏览。</p><p><a href="/_frontend/default?next=/">切回默认版</a></p></html>';
    }`);

  blocks.push(`    # 稳定别名：页面不写死当前 default；边缘按 frontends.json 解析。
    location = /_frontend/default {
        include ${target.securityInclude};
        add_header Cache-Control "no-store" always;
        return 302 /_frontend/${frontends.default}$is_args$args;
    }`);

  blocks.push(`    # ---- 前端：根文档由 cookie 判定表选择当前 default 或变种 ----
    # / 与 /index.html 不读磁盘上的 index.html：否则 nginx 的 index 模块会先发某个产物。
    location = / {
        include ${target.securityInclude};
        add_header Cache-Control "no-cache" always;
        add_header Vary "Cookie" always;
        try_files /__spa_document_missing__ $spa_document_fallback;
    }

    location = /index.html {
        include ${target.securityInclude};
        add_header Cache-Control "no-cache" always;
        add_header Vary "Cookie" always;
        try_files /__spa_document_missing__ $spa_document_fallback;
    }

    # 未命中的 URL 交给判定表：已声明路由落变种文档，其余落默认文档。
    location / {
        include ${target.securityInclude};
        add_header Cache-Control "no-cache" always;
        add_header Vary "Cookie" always;
        try_files $uri $uri/ $spa_document_fallback;
    }`);
  return blocks.join('\n\n');
}

function renderHostConfig(target, frontend, variantMaps) {
  return `# DeepDemos Showcase —— 生产反向代理与静态站（由 scripts/compile-variant-edge.mjs 生成）
#
# 放这里：/etc/nginx/conf.d/deepdemos.conf（Debian/Ubuntu 的 sites-available 亦可，
# 记得软链到 sites-enabled）。
#
# 生成输入：frontends.json + deploy/variants/source-manifest.json。
# 每套前端一律 /<id>/；根文档由 default 角色决定。换 default 只改 frontends.json 并重生成。
# 本机没有装 nginx，这份配置没有在本机执行过；部署机上必须先 \`nginx -t\`。
# 静态门禁 scripts/check-deploy.mjs 只证明结构与关键字还在，证明不了语法与行为。
#
# 三条路由分工：
#   /api/ /healthz /preview/ /download/ /_frontend/  → Go 服务
#   其余                                             → 每套前端的 /<id>/ 静态产物，按 cookie 选文档

${variantMaps}

upstream deepdemos_api {
    # PORT 的默认值是 8080（backend/internal/platform/config/config.go）
    server ${target.apiUpstream};
    keepalive 16;
}

# HTTP 只用来跳转；证书就绪后把 80 换成「全部跳 443」。
server {
    listen 80;
    listen [::]:80;
    server_name _;

    # Let's Encrypt 的 http-01 校验走这里，放在跳转之前
    location /.well-known/acme-challenge/ {
        root /var/www/certbot;
    }

    location / {
        return 301 https://$host$request_uri;
    }
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name _;

    # 308/302 的 Location 保持相对，避免泄露内部端口（与切换端点同一原则）。
    absolute_redirect off;

    ssl_certificate     /etc/letsencrypt/live/deepdemos/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/deepdemos/privkey.pem;
    ssl_protocols       TLSv1.2 TLSv1.3;
    ssl_prefer_server_ciphers off;

    client_max_body_size 220m;
    client_body_timeout  300s;

    root  ${target.siteRoot};
    index index.html;

    gzip              on;
    gzip_comp_level   5;
    gzip_min_length   1024;
    gzip_types        text/plain text/css application/javascript application/json
                      image/svg+xml application/xml;

    # add_header 在 location 里会整体覆盖 server 级，所以每个加缓存头的 location 都重新 include。
    include ${target.securityInclude};

    # ---- 后端：契约端点 ----
    location /api/ {
        proxy_pass http://deepdemos_api;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_request_buffering off;
        proxy_read_timeout      300s;
        proxy_send_timeout      300s;
    }

    location = /healthz {
        proxy_pass http://deepdemos_api;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        include ${target.securityInclude};
        add_header Cache-Control "no-store" always;
    }

    # 预览要给 iframe 用，所以不能套 frame-ancestors 'none'；预览响应自带 sandbox CSP。
    location /preview/ {
        proxy_pass http://deepdemos_api;
        proxy_http_version 1.1;
        proxy_set_header Host       $host;
        proxy_set_header X-Real-IP  $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_request_buffering off;
        include ${target.previewSecurityInclude};
    }

    location /download/ {
        proxy_pass http://deepdemos_api;
        proxy_http_version 1.1;
        proxy_set_header Host       $host;
        proxy_set_header X-Real-IP  $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header Range $http_range;
        proxy_set_header If-Range $http_if_range;
        proxy_request_buffering off;
        proxy_read_timeout 300s;
    }

    # ---- 后端：前端变种切换（非契约端点，写 cookie 后 302 相对跳转）----
    location /_frontend/ {
        proxy_pass http://deepdemos_api;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_redirect off;
    }

${frontend}
}
`;
}

function renderDockerConfig(target, frontend, variantMaps) {
  const listen = String(target.listen ?? 80);
  assertListen(listen);
  if (target.apiUpstream !== API_UPSTREAM_PLACEHOLDER) assertApiUpstream(target.apiUpstream);
  return `# 容器版 nginx（由 scripts/compile-variant-edge.mjs 生成）
#
# 与 deploy/nginx/deepdemos.conf 共用前端 location 生成器；差异只有上游、站点根、
# TLS/80-only 与 security-headers include 路径。上游由官方镜像 envsubst。
# 前端 location 覆盖所有启用变种；根文档由 frontends.json 的 default 决定。

${variantMaps}

upstream deepdemos_api {
    server ${target.apiUpstream};
    keepalive 16;
}

server {
    listen ${listen};
    server_name _;

    # 308/302 的 Location 保持相对，避免泄露内部端口。
    absolute_redirect off;

    client_max_body_size 220m;
    client_body_timeout  300s;

    root  ${target.siteRoot};
    index index.html;

    gzip              on;
    gzip_comp_level   5;
    gzip_min_length   1024;
    gzip_types        text/plain text/css application/javascript application/json
                      image/svg+xml application/xml;

    # add_header 在 location 里会整体覆盖 server 级，所以每个加缓存头的 location 都重新 include。
    include ${target.securityInclude};

    location /api/ {
        proxy_pass http://deepdemos_api;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_request_buffering off;
        proxy_read_timeout      300s;
        proxy_send_timeout      300s;
    }

    location = /healthz {
        proxy_pass http://deepdemos_api;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        include ${target.securityInclude};
        add_header Cache-Control "no-store" always;
    }

    location /preview/ {
        proxy_pass http://deepdemos_api;
        proxy_http_version 1.1;
        proxy_set_header Host            $host;
        proxy_set_header X-Real-IP       $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_request_buffering off;
        include ${target.previewSecurityInclude};
    }

    location /download/ {
        proxy_pass http://deepdemos_api;
        proxy_http_version 1.1;
        proxy_set_header Host            $host;
        proxy_set_header X-Real-IP       $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header Range $http_range;
        proxy_set_header If-Range $http_if_range;
        proxy_request_buffering off;
        proxy_read_timeout 300s;
    }

    # ---- 后端：前端变种切换（非契约端点，写 cookie 后 302 相对跳转）----
    location /_frontend/ {
        proxy_pass http://deepdemos_api;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_redirect off;
    }

${frontend}
}
`;
}

/**
 * 渲染两份边缘配置。
 *
 * `targets` 只给 e2e 用：两产物站点要把同一份判定表装进临时目录、用非 80 端口起真 nginx，
 * 又不能在仓库里维护第二份配置（第二份必然漂移）。默认仍是 EDGE_TARGETS，生成物逐字不变。
 */
export function compileVariantEdge({ manifestText, frontendsText, layout, targets = EDGE_TARGETS } = {}) {
  const variants = parseManifest(manifestText);
  const frontends = parseFrontendsConfig(frontendsText);
  const actualLayout = layout ?? buildVariantLayout(variants.map((variant) => variant.variantId));
  const { enabledVariants } = validateInputs({ variants, frontends, layout: actualLayout });
  if (enabledVariants.length === 0) throw new Error('frontends.json 没有启用任何变种');

  for (const variant of enabledVariants) compiledRouteRegexes(variant);

  const hostFrontend = renderFrontend(targets.host, variants, frontends, actualLayout);
  const dockerFrontend = renderFrontend(targets.docker, variants, frontends, actualLayout);
  const variantMaps = renderVariantMaps(variants, frontends);
  const meta = buildEdgeMeta({ manifestText, frontendsText, variants, frontends, layout: actualLayout });
  return {
    host: renderHostConfig(targets.host, hostFrontend, variantMaps),
    docker: renderDockerConfig(targets.docker, dockerFrontend, variantMaps),
    meta: JSON.stringify(meta, null, 2) + '\n',
  };
}

export function writeVariantEdge({ manifestText, frontendsText, layout } = {}) {
  const artifacts = compileVariantEdge({ manifestText, frontendsText, layout });
  for (const [name, target] of Object.entries(EDGE_TARGETS)) {
    mkdirSync(dirname(target.output), { recursive: true });
    writeFileSync(target.output, artifacts[name]);
  }
  mkdirSync(dirname(BUILD_META), { recursive: true });
  writeFileSync(BUILD_META, artifacts.meta);
  return artifacts;
}

async function main() {
  const manifestText = readFileSync(SOURCE_MANIFEST, 'utf8');
  const frontendsText = readFileSync(FRONTENDS_CONFIG, 'utf8');
  const artifacts = writeVariantEdge({ manifestText, frontendsText });
  const meta = JSON.parse(artifacts.meta);
  console.log(
    `变种边缘配置已生成：${EDGE_TARGETS.host.output} / ${EDGE_TARGETS.docker.output}；buildId=${meta.buildId}`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  await main();
}
