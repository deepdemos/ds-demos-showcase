import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkDockerDeploy } from './check-docker-deploy.mjs';

/**
 * 容器部署门禁的自测：每个用例只坏一处，避免一条用例同时证明两件事。
 */

const goodCompose = `
services:
  db:
    image: postgres:18-alpine
    healthcheck:
      test: ["CMD-SHELL", "pg_isready"]
    volumes:
      - db-data:/var/lib/postgresql

  api:
    build:
      context: .
    depends_on:
      db:
        condition: service_healthy
    volumes:
      - storage:/app/var/storage

  web:
    ports:
      - "8080:80"

volumes:
  db-data:
  storage:
`;

const goodApi = `
FROM golang:1.27-alpine AS build
FROM alpine:3.22
USER app
ENTRYPOINT ["/app/entrypoint.sh"]
`;

const goodWeb = `
FROM nginx:1.27-alpine
COPY deploy/docker/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY deploy/nginx/preview-security-headers.conf /etc/nginx/snippets/preview-security-headers.conf
COPY --from=build /src/web/dist /usr/share/nginx/html/classic
`;

const run = (over = {}) =>
  checkDockerDeploy({
    compose: over.compose ?? goodCompose,
    apiDockerfile: over.apiDockerfile ?? goodApi,
    webDockerfile: over.webDockerfile ?? goodWeb,
    frontends: over.frontends ?? { default: 'classic', enabled: ['classic'] },
  });

test('三份文件齐全 → 绿', () => {
  const r = run();
  assert.equal(r.ok, true, r.problems.join('; '));
});

test('api 发布了端口 → 红（绕过反代的安全头）', () => {
  const compose = goodCompose.replace(
    '    depends_on:',
    '    ports:\n      - "8080:8080"\n    depends_on:',
  );
  const r = run({ compose });
  assert.equal(r.ok, false);
  assert.ok(
    r.problems.some((p) => p.includes('api 服务发布了端口')),
    r.problems.join('; '),
  );
});

test('依赖没有 condition: service_healthy → 红', () => {
  const compose = goodCompose.replace('        condition: service_healthy', '        condition: service_started');
  const r = run({ compose });
  assert.equal(r.ok, false);
  assert.ok(
    r.problems.some((p) => p.includes('service_healthy')),
    r.problems.join('; '),
  );
});

test('存储卷挂错位置 → 红（作品文件会随容器消失）', () => {
  const compose = goodCompose.replace('storage:/app/var/storage', 'storage:/app/storage');
  const r = run({ compose });
  assert.equal(r.ok, false);
  assert.ok(
    r.problems.some((p) => p.includes('/app/var/storage')),
    r.problems.join('; '),
  );
});

test('postgres 数据卷挂到 .../data → 红（18 起会被判成旧数据）', () => {
  const compose = goodCompose.replace('db-data:/var/lib/postgresql', 'db-data:/var/lib/postgresql/data');
  const r = run({ compose });
  assert.equal(r.ok, false);
  assert.ok(
    r.problems.some((p) => p.includes('postgres 数据卷')),
    r.problems.join('; '),
  );
});

test('api 镜像以 root 跑 → 红', () => {
  const r = run({ apiDockerfile: goodApi.replace('USER app', 'USER root') });
  assert.equal(r.ok, false);
  assert.ok(
    r.problems.some((p) => p.includes('非 root')),
    r.problems.join('; '),
  );
});

test('web 镜像把 dist 装到根 → 红（根路径不再放前端产物）', () => {
  const r = run({
    webDockerfile: goodWeb.replace(
      '/usr/share/nginx/html/classic',
      '/usr/share/nginx/html',
    ),
  });
  assert.equal(r.ok, false);
  assert.ok(
    r.problems.some((p) => p.includes('装到了 /usr/share/nginx/html 根')),
    r.problems.join('; '),
  );
});

test('启用变种没有对应产物 → 红（产物缺失会静默回退）', () => {
  const r = run({ webDockerfile: goodWeb.replace('COPY --from=build /src/web/dist /usr/share/nginx/html/classic\n', '') });
  assert.equal(r.ok, false);
  assert.ok(
    r.problems.some((p) => p.includes('没有把 classic 的 dist 装到')),
    r.problems.join('; '),
  );
});

test('web 镜像没把模板放进 templates → 红（上游地址会写死）', () => {
  const r = run({ webDockerfile: goodWeb.replace('nginx.conf.template ', '') });
  assert.equal(r.ok, false);
  assert.ok(
    r.problems.some((p) => p.includes('nginx.conf.template')),
    r.problems.join('; '),
  );
});

test('web 镜像没拷预览安全头片段或仅注释 COPY → 红（/preview/ 会加载失败）', () => {
  const r = run({
    webDockerfile: goodWeb.replace(
      'COPY deploy/nginx/preview-security-headers.conf /etc/nginx/snippets/preview-security-headers.conf\n',
      '',
    ),
  });
  assert.equal(r.ok, false);
  assert.ok(
    r.problems.some((p) => p.includes('preview-security-headers.conf')),
    r.problems.join('; '),
  );

  const commented = run({
    webDockerfile: goodWeb.replace(
      'COPY deploy/nginx/preview-security-headers.conf',
      '# COPY deploy/nginx/preview-security-headers.conf',
    ),
  });
  assert.equal(commented.ok, false);
  assert.ok(
    commented.problems.some((p) => p.includes('preview-security-headers.conf')),
    commented.problems.join('; '),
  );
});

// ── TLS 侧车（可选服务，但一旦存在就必须分档） ──────────────────────────────

const withCaddy = goodCompose.replace(
  `  web:
    ports:
      - "8080:80"
`,
  `  caddy:
    image: caddy:2.10-alpine
    profiles: ["tls"]
    ports:
      - "\${TLS_HTTPS_PORT:-443}:443"
    volumes:
      - ./deploy/docker/Caddyfile:/etc/caddy/Caddyfile:ro

  web:
    ports:
      - "8080:80"
`,
);

test('有 caddy 侧车且写法正确 → 绿', () => {
  const r = run({ compose: withCaddy });
  assert.equal(r.ok, true, r.problems.join('; '));
});

test('caddy 侧车没分档 → 红（否则每个部署都被强制要域名）', () => {
  const compose = withCaddy.replace('    profiles: ["tls"]\n', '');
  const r = run({ compose });
  assert.equal(r.ok, false);
  assert.ok(
    r.problems.some((p) => p.includes('profiles: ["tls"]')),
    r.problems.join('; '),
  );
});

test('caddy 侧车没挂 Caddyfile → 红（站点与反代会全空）', () => {
  const compose = withCaddy.replace('      - ./deploy/docker/Caddyfile:/etc/caddy/Caddyfile:ro\n', '');
  const r = run({ compose });
  assert.equal(r.ok, false);
  assert.ok(
    r.problems.some((p) => p.includes('Caddyfile')),
    r.problems.join('; '),
  );
});

test('caddy 侧车没发布 443 → 红（__Host- cookie 只认 443）', () => {
  const compose = withCaddy.replace('      - "\${TLS_HTTPS_PORT:-443}:443"\n', '');
  const r = run({ compose });
  assert.equal(r.ok, false);
  assert.ok(
    r.problems.some((p) => p.includes('443')),
    r.problems.join('; '),
  );
});