#!/usr/bin/env node
/**
 * 变种边缘配置编译器。
 *
 * 输入只有两份事实源：
 *   - deploy/variants/source-manifest.json（变种认识哪些 URL）
 *   - scripts/variants-config.mjs 的 VARIANT_LAYOUT（产物根与 URL 前缀）
 *
 * 输出：
 *   - deploy/nginx/deepdemos.conf      宿主 nginx
 *   - deploy/docker/nginx.conf.template 容器模板
 *   - deploy/variants/build-meta.json  构建元数据（buildId 只在这里，不回写源清单）
 *
 * 前端 location 生成器按源清单里的每个 enabled 变种各生成一份：默认版占 /，
 * 非默认变种占自己的 artifactRoot；cookie 判定表把已声明路由交给变种文档，
 * 未声明路由、缺失的变种文档与 enabled=false 的变种回退默认版；资源段仍各自 404，不参与回退。
 * 回退时由 @spa_document_fallback 下发一条短时提示 cookie；/_frontend 是独立静态兜底页。
 * build-meta 登记所有启用变种的构建产物；#671 起 labs 也由 frontends/labs 独立构建，
 * 镜像必须把每个 dist 装到对应 artifactRoot。
 *
 * pattern→边缘规则只使用 variant-matcher.compilePattern，不在本文件另写正则。
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { compilePattern } from './variant-matcher.mjs';
import {
  DEFAULT_VARIANT_ID,
  ROOT,
  SOURCE_MANIFEST,
  VARIANT_LAYOUT,
} from './variants-config.mjs';

export const BUILD_META = join(ROOT, 'deploy', 'variants', 'build-meta.json');

const COMPILER_VERSION = 'edge-compiler/4';

/**
 * 两份部署目标的差异只允许出现在这些字段：上游、站点根、TLS/80、安全头 include。
 * 路由与缓存块由 renderFrontend 共用，避免两份配置各写一份。
 */
export const EDGE_TARGETS = Object.freeze({
  host: Object.freeze({
    name: 'host',
    apiUpstream: '127.0.0.1:8080',
    siteRoot: '/srv/deepdemos/web',
    securityInclude: '/etc/nginx/conf.d/deepdemos-security-headers.conf',
    tls: true,
    output: join(ROOT, 'deploy', 'nginx', 'deepdemos.conf'),
  }),
  docker: Object.freeze({
    name: 'docker',
    apiUpstream: '${API_UPSTREAM}',
    siteRoot: '/usr/share/nginx/html',
    securityInclude: '/etc/nginx/snippets/security-headers.conf',
    tls: false,
    output: join(ROOT, 'deploy', 'docker', 'nginx.conf.template'),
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

/** 只用于 build-meta：把每条源 pattern 编译成可复用的规则表示。 */
function compiledRouteRegexes(variant) {
  return variant.routes.map((route) => compilePattern(route).regexp.source);
}

export function buildEdgeMeta({ manifestText, variants = parseManifest(manifestText), layout = VARIANT_LAYOUT }) {
  const defaultVariant = variants.find((variant) => variant.default && variant.enabled);
  if (!defaultVariant) throw new Error('源清单里没有启用的默认变种');

  const variantMeta = {};
  for (const variant of variants.filter((item) => item.enabled)) {
    const layoutEntry = layout[variant.variantId];
    if (!layoutEntry) throw new Error(`变种缺少产物布局：${variant.variantId}`);
    variantMeta[variant.variantId] = {
      document: documentPathFor(layoutEntry),
      routeRegexes: compiledRouteRegexes(variant),
    };
  }

  const digest = sha256(`${manifestText}\n${JSON.stringify(layout)}\n${COMPILER_VERSION}`);
  return {
    buildId: `sha256:${digest.slice(0, 16)}`,
    sourceManifestSha256: sha256(manifestText),
    note: '边沿配置覆盖所有启用变种；build-meta 登记每个启用变种的构建产物，镜像必须逐个装配。buildId 只落在产物旁元数据，不写入源清单。',
    variants: variantMeta,
  };
}

/** 转义 nginx map 正则里的字面量。 */
function escapeMapRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 生成 cookie 判定表：$variant_cookie 只认识启用变种的非默认 id，未知值留空。
 * 名字与 #732 的 deploy/variants/cookie.json 一致；#732 合入后由它提供单一出处。
 */
const VARIANT_COOKIE_NAMES = ['__Host-dd_variant', 'dd_variant'];

function renderVariantCookieMap(variants) {
  const names = VARIANT_COOKIE_NAMES.map(escapeMapRegex).join('|');
  const entries = variants
    .filter((variant) => !variant.default)
    .map((variant) => {
      const value = variant.enabled ? variant.variantId : `${variant.variantId}!`;
      return `    "~*(?:^|;\\s*)(?:${names})=${escapeMapRegex(variant.variantId)}(?:;|$)" "${value}";`;
    });
  return `map $http_cookie $variant_cookie {
    default "";
${entries.join('\n')}
}`;
}

/**
 * 生成 URL 判定表：labs 声明的子集走 labs 文档，其余（包括未实现的路由）
 * 落默认版文档。正则来自 variant-matcher，不在 nginx 里另写一套 pattern。
 */
function renderVariantDocumentMap(variants) {
  const entries = [];
  for (const variant of variants.filter((item) => !item.default)) {
    if (!variant.enabled) {
      // 下线变种的 cookie 全部落兜底文档；即使产物还在，也不再提供它的任何路由。
      entries.push(`    "~^${variant.variantId}!:" @spa_document_fallback;`);
      continue;
    }
    for (const route of variant.routes) {
      const source = compilePattern(route).regexp.source.replace(/^\^/, '');
      entries.push(`    "~^${variant.variantId}:${source}" @spa_document_${variant.variantId};`);
    }
  }
  return `map "$variant_cookie:$uri" $spa_document_fallback {
    default @spa_document;
${entries.join('\n')}
}`;
}

/** 下线变种回退时写一条可被默认版读到的短时 cookie；默认版弹提示后自己删掉。 */
function renderVariantNoticeMap(variants) {
  const entries = variants
    .filter((variant) => !variant.default && !variant.enabled)
    .map((variant) => `    "~^${escapeMapRegex(variant.variantId)}!$" "${variant.variantId}";`);
  return `map $variant_cookie $variant_fallback_notice {
    default "";
${entries.join('\n')}
}`;
}

function renderVariantMaps(variants) {
  return `${renderVariantCookieMap(variants)}

${renderVariantDocumentMap(variants)}

${renderVariantNoticeMap(variants)}`;
}

/** 生成单个变种的前端 location 块；两份 nginx 配置共用同一份文本。 */
function renderVariantFrontend(target, variant, layoutEntry) {
  const assets = layoutEntry.assetsPrefix;
  const root = layoutEntry.artifactRoot;
  const documentPath = documentPathFor(layoutEntry);
  const fallback = variant.default ? '@spa_document' : `@spa_document_${variant.variantId}`;
  const directLocations = variant.default
    ? `    # 文档：直接访问 / 与 /index.html，以及 SPA 回退，都必须拿到同一组头。
    # 只给 location = /index.html 加 no-cache 不够：try_files 内部回退会重新进 location。
    # 根文档由 cookie 判定表选变种；变种文档缺失时由 @spa_document 兜底。
    location = / {
        include ${target.securityInclude};
        add_header Cache-Control "no-cache" always;
        add_header Vary "Cookie" always;
        try_files $uri $spa_document_fallback;
    }

    location = /index.html {
        include ${target.securityInclude};
        add_header Cache-Control "no-cache" always;
        add_header Vary "Cookie" always;
        try_files /__spa_document_missing__ $spa_document_fallback;
    }`
    : `    # 变种文档：直接访问 ${root} 与 ${documentPath}，以及 SPA 回退，都拿同一组头。
    # 产物缺失时回退默认版文档；资源段另走 404，不参与回退。
    location = ${root} {
        include ${target.securityInclude};
        add_header Cache-Control "no-cache" always;
        add_header Vary "Cookie" always;
        try_files ${documentPath} @spa_document;
    }

    location = ${documentPath} {
        include ${target.securityInclude};
        add_header Cache-Control "no-cache" always;
        add_header Vary "Cookie" always;
        try_files ${documentPath} @spa_document;
    }`;
  const prefixLocation = variant.default
    ? ''
    : `

    # 变种 SPA 路由：先回退自己的文档，缺产物再由 @spa_document 回退默认版。
    location ${root} {
        try_files $uri $uri/ ${fallback};
    }`;
  return `    # ---- 前端（${variant.variantId}）：带哈希的产物可以长缓存 ----
    location ${assets} {
        include ${target.securityInclude};
        add_header Cache-Control "public, max-age=31536000, immutable" always;
        try_files $uri =404;
    }

${directLocations}

    # 具名回退：所有未命中文件的 SPA 路由都走这里，文档缓存头不会在内部重定向后丢。
    location ${fallback} {
        include ${target.securityInclude};
        add_header Cache-Control "no-cache" always;
        add_header Vary "Cookie" always;
        try_files ${documentPath}${variant.default ? ' =404' : ' @spa_document'};
    }${prefixLocation}`;
}

/** 生成与部署目标无关的前端 location 块；默认版最后渲染，保证 location / 兜底。 */
function renderFrontend(target, variants, layout) {
  const enabledVariants = variants.filter((variant) => variant.enabled);
  const defaultVariant = enabledVariants.find((variant) => variant.default);
  if (!defaultVariant) throw new Error('源清单里没有启用的默认变种');
  const defaultEntry = layout[defaultVariant.variantId];
  const blocks = enabledVariants
    .filter((variant) => !variant.default)
    .map((variant) => renderVariantFrontend(target, variant, layout[variant.variantId]));
  blocks.push(renderVariantFrontend(target, defaultVariant, defaultEntry));

  // 下线变种的资源前缀仍然必须存在且 404；否则会掉进默认版 SPA，
  // 让一个本应下线的 /labs/assets/x.js 返回 HTML。
  const enabledAssets = new Set(enabledVariants.map((variant) => layout[variant.variantId].assetsPrefix));
  for (const variant of variants.filter((item) => !item.enabled)) {
    const entry = layout[variant.variantId];
    if (!entry || enabledAssets.has(entry.assetsPrefix)) continue;
    blocks.push(`    # 下线变种（${variant.variantId}）：产物保留一个发布周期，但资源不再可达。
    location ${entry.assetsPrefix} {
        include ${target.securityInclude};
        add_header Cache-Control "public, max-age=31536000, immutable" always;
        try_files $uri =404;
    }`);
  }

  // 下线变种的文档回退：默认版 HTML + 一条短时提示 cookie（默认版 UI 读取后删除）。
  blocks.push(`    location @spa_document_fallback {
        include ${target.securityInclude};
        add_header Cache-Control "no-cache" always;
        add_header Vary "Cookie" always;
        add_header Set-Cookie "dd_variant_fallback=$variant_fallback_notice; Path=/; Max-Age=60; SameSite=Lax" always;
        try_files /index.html =404;
    }`);

  // 独立兜底页：不读 SPA、不依赖任何 JS；即使变种脚本整体崩掉也能回到默认版。
  // 裸 /_frontend 必须精确命中；/_frontend/<id> 仍由 #732 的切换端点接管。
  blocks.push(`    location = /_frontend {
        include ${target.securityInclude};
        add_header Cache-Control "no-store" always;
        add_header X-Robots-Tag "noindex" always;
        default_type text/html;
        charset utf-8;
        return 200 '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>前端不可用 · DeepDemos</title><h1>这套前端暂时不可用</h1><p>当前选择的变种没有启用，或它的页面脚本坏了。可以回到默认版继续浏览。</p><p><a href="/_frontend/classic?next=/">切回默认版</a></p></html>';
    }`);

  blocks.push(`    # ---- 前端：SPA 路由（默认版 / cookie 选择的变种）----
    # 未命中的 URL 交给判定表：labs 已实现的路径落 labs 文档，其余落默认版；
    # 变种文档缺失时 @spa_document_labs 再回退 @spa_document。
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
# 生成输入：deploy/variants/source-manifest.json + scripts/variants-config.mjs 的 VARIANT_LAYOUT
# 前端 location 覆盖源清单里所有 enabled 变种；文档产物缺失时回退默认版，资源段保持 404。
# 本机没有装 nginx，这份配置没有在本机执行过；部署机上必须先 \`nginx -t\`。
# 静态门禁 scripts/check-deploy.mjs 只证明结构与关键字还在，证明不了语法与行为。
#
# 三条路由分工：
#   /api/ /healthz /preview/ /download/ /_frontend/  → Go 服务
#   其余                                             → web/dist 的静态文件，找不到就回 index.html（SPA 路由）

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
  return `# 容器版 nginx（由 scripts/compile-variant-edge.mjs 生成）
#
# 与 deploy/nginx/deepdemos.conf 共用前端 location 生成器；差异只有上游、站点根、
# TLS/80-only 与 security-headers include 路径。上游由官方镜像 envsubst。
# 前端 location 覆盖源清单里所有 enabled 变种；文档产物缺失时回退默认版，资源段保持 404。

${variantMaps}

upstream deepdemos_api {
    server ${target.apiUpstream};
    keepalive 16;
}

server {
    listen 80;
    server_name _;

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

export function compileVariantEdge({ manifestText, layout = VARIANT_LAYOUT } = {}) {
  const variants = parseManifest(manifestText);
  const enabledVariants = variants.filter((variant) => variant.enabled);
  if (enabledVariants.length === 0) throw new Error('源清单里没有启用的变种');
  const defaultVariant = enabledVariants.find((variant) => variant.default);
  if (!defaultVariant) throw new Error('源清单里没有启用的默认变种');
  for (const variant of variants) {
    if (!layout[variant.variantId]) throw new Error(`变种缺少产物布局：${variant.variantId}`);
    if (variant.enabled) {
      // 让唯一匹配器先编译每个启用变种的 pattern；边缘规则不另写正则。
      compiledRouteRegexes(variant);
    }
  }

  const hostFrontend = renderFrontend(EDGE_TARGETS.host, variants, layout);
  const dockerFrontend = renderFrontend(EDGE_TARGETS.docker, variants, layout);
  const variantMaps = renderVariantMaps(variants);
  const meta = buildEdgeMeta({ manifestText, variants, layout });
  return {
    host: renderHostConfig(EDGE_TARGETS.host, hostFrontend, variantMaps),
    docker: renderDockerConfig(EDGE_TARGETS.docker, dockerFrontend, variantMaps),
    meta: JSON.stringify(meta, null, 2) + '\n',
  };
}

export function writeVariantEdge({ manifestText, layout = VARIANT_LAYOUT } = {}) {
  const artifacts = compileVariantEdge({ manifestText, layout });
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
  const artifacts = writeVariantEdge({ manifestText });
  const meta = JSON.parse(artifacts.meta);
  console.log(
    `变种边缘配置已生成：${EDGE_TARGETS.host.output} / ${EDGE_TARGETS.docker.output}；buildId=${meta.buildId}`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  await main();
}
