import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkBareMetalCommands, checkDeploy, parseBodySize, MAX_UPLOAD_BYTES } from './check-deploy.mjs';
import { compileVariantEdge } from './compile-variant-edge.mjs';
import { loadSourceManifest } from './variants-config.mjs';

/**
 * 部署门禁的自测。
 *
 * 门禁本身只判「结构与关键行还在」，所以用例都是「造一份缺了一项的配置，看它报不报」。
 * 每个用例只坏一处，避免一条用例同时证明两件事。
 */

const goodNginx = `
upstream deepdemos_api { server 127.0.0.1:8080; }

server {
    client_max_body_size 220m;
    include /etc/nginx/conf.d/deepdemos-security-headers.conf;

    location /api/ { proxy_pass http://deepdemos_api; }
    location = /healthz { proxy_pass http://deepdemos_api; }
    location /preview/ { proxy_pass http://deepdemos_api; }
    location /download/ { proxy_pass http://deepdemos_api; }
    location /_frontend/ { proxy_pass http://deepdemos_api; }

    location /assets/ {
        include /etc/nginx/conf.d/deepdemos-security-headers.conf;
        add_header Cache-Control "public, max-age=31536000, immutable" always;
        try_files $uri =404;
    }

    location = / {
        include /etc/nginx/conf.d/deepdemos-security-headers.conf;
        add_header Cache-Control "no-cache" always;
        add_header Vary "Cookie" always;
        try_files /index.html =404;
    }

    location = /index.html {
        include /etc/nginx/conf.d/deepdemos-security-headers.conf;
        add_header Cache-Control "no-cache" always;
        add_header Vary "Cookie" always;
        try_files /index.html =404;
    }

    location @spa_document {
        include /etc/nginx/conf.d/deepdemos-security-headers.conf;
        add_header Cache-Control "no-cache" always;
        add_header Vary "Cookie" always;
        try_files /index.html =404;
    }

    location = /_frontend {
        include /etc/nginx/conf.d/deepdemos-security-headers.conf;
        add_header Cache-Control "no-store" always;
        add_header X-Robots-Tag "noindex" always;
        default_type text/html;
        charset utf-8;
        return 200 '<!doctype html><html lang="zh-CN"><title>前端不可用</title><h1>这套前端暂时不可用</h1><a href="/_frontend/classic?next=/">切回默认版</a></html>';
    }

    location / {
        include /etc/nginx/conf.d/deepdemos-security-headers.conf;
        add_header Cache-Control "no-cache" always;
        add_header Vary "Cookie" always;
        try_files $uri $uri/ $spa_document_fallback;
    }
}
`;

const goodHeaders = `
add_header Content-Security-Policy "default-src 'self'; script-src 'self'; object-src 'none'; frame-ancestors 'none'" always;
add_header X-Content-Type-Options "nosniff" always;
add_header Referrer-Policy "strict-origin-when-cross-origin" always;
`;

const goodUnit = `
[Unit]
Description=x

[Service]
EnvironmentFile=/etc/deepdemos/api.env
ExecStart=/usr/local/bin/api

[Install]
WantedBy=multi-user.target
`;

const run = (over = {}) =>
  checkDeploy({
    nginx: over.nginx ?? goodNginx,
    headers: over.headers ?? goodHeaders,
    unit: over.unit ?? goodUnit,
  });

const bareMetalDocs = [
  '## 2. 目录与账号',
  '### 2.1 构建并安装后端',
  '',
  '```bash',
  ...['api', 'migrate', 'admin-grant'].map(
    (name) => `CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o "$build_dir/${name}" ./cmd/${name}`,
  ),
  'sudo install -m 0755 "$build_dir/api" "$build_dir/migrate" "$build_dir/admin-grant" /usr/local/bin/',
  '```',
  '',
  '## 4. 数据库',
  '',
  '```bash',
  'DATABASE_URL=… /usr/local/bin/migrate -schema db/schema -migrations db/migrations up',
  'DATABASE_URL=… /usr/local/bin/migrate -seeds db/seeds seed',
  'DATABASE_URL=… ADMIN_GRANT_PASSWORD="$ADMIN_GRANT_PASSWORD" \\',
  '  /usr/local/bin/admin-grant -email admin@example.com -username admin -display 管理员',
  '```',
].join('\n');

test('裸机构建、安装、数据库命令和 systemd 产物名一致', () => {
  assert.deepEqual(checkBareMetalCommands(bareMetalDocs, goodUnit), []);
});

test('部署文档恢复事故现场的 DATABASE_URL=… ./旧产物 up 形式时失败', () => {
  const legacyName = ['deepdemos', 'api', 'migrate'].join('-');
  const docs = bareMetalDocs.replace(
    'DATABASE_URL=… /usr/local/bin/migrate -schema db/schema -migrations db/migrations up',
    `DATABASE_URL=… ./${legacyName} up      # cmd/migrate`,
  );
  assert.ok(checkBareMetalCommands(docs, goodUnit).some((problem) => problem.includes(legacyName)));
});

test('旧产物路径加单引号或双引号后仍会报告该路径', () => {
  const legacyName = ['deepdemos', 'api', 'migrate'].join('-');
  for (const quote of ['"', "'"]) {
    const docs = bareMetalDocs.replace('/usr/local/bin/migrate -schema', `${quote}./${legacyName}${quote} -schema`);
    assert.ok(checkBareMetalCommands(docs, goodUnit).some((problem) => problem.includes(`./${legacyName}`)));
  }
});

test('安装遗漏 admin-grant 时，拒绝文档中的管理员命令', () => {
  const docs = bareMetalDocs.replace('"$build_dir/admin-grant" /usr/local/bin/', '/usr/local/bin/');
  assert.ok(checkBareMetalCommands(docs, goodUnit).some((problem) => problem.includes('/usr/local/bin/admin-grant')));
});

test('数据库小节缺失时报告缺少迁移、开发种子和管理员命令', () => {
  const docs = bareMetalDocs.split('## 4. 数据库')[0];
  const problems = checkBareMetalCommands(docs, goodUnit).join('\n');
  assert.match(problems, /migrate up/);
  assert.match(problems, /migrate seed/);
  assert.match(problems, /admin-grant/);
});

test('用已安装的 api 替代 migrate 执行 up 时仍报告缺少迁移命令', () => {
  const docs = bareMetalDocs.replace('/usr/local/bin/migrate -schema', '/usr/local/bin/api -schema');
  assert.ok(checkBareMetalCommands(docs, goodUnit).some((problem) => problem.includes('migrate up')));
});

test('构建目标指向不存在的 Go 入口时失败', () => {
  const docs = bareMetalDocs.replace('./cmd/migrate', './cmd/missing');
  assert.ok(checkBareMetalCommands(docs, goodUnit).some((problem) => problem.includes('./cmd/missing')));
});

test('systemd 启动未安装的文件时失败', () => {
  const unit = goodUnit.replace('ExecStart=/usr/local/bin/api', 'ExecStart=/usr/local/bin/deepdemos-api');
  assert.ok(checkBareMetalCommands(bareMetalDocs, unit).some((problem) => problem.includes('ExecStart')));
});

test('三份配置齐全 → 绿', () => {
  const r = run();
  assert.equal(r.ok, true, r.problems.join('; '));
});

test('少了 /api/ 反代段 → 红，并点出是哪个前缀', () => {
  const r = run({ nginx: goodNginx.replace('location /api/ { proxy_pass http://deepdemos_api; }', '') });
  assert.equal(r.ok, false);
  assert.ok(
    r.problems.some((p) => p.includes('/api/')),
    r.problems.join('; '),
  );
});

test('少了 /_frontend/ 反代段 → 红，并点出是哪个前缀', () => {
  const r = run({ nginx: goodNginx.replace('location /_frontend/ { proxy_pass http://deepdemos_api; }', '') });
  assert.equal(r.ok, false);
  assert.ok(
    r.problems.some((p) => p.includes('/_frontend/')),
    r.problems.join('; '),
  );
});

test('location / 不再回退到判定表 → 红（刷新深链会 404）', () => {
  const r = run({ nginx: goodNginx.replace('try_files $uri $uri/ $spa_document_fallback;', 'try_files $uri =404;') });
  assert.equal(r.ok, false);
  assert.ok(
    r.problems.some((p) => p.includes('最后回退项')),
    r.problems.join('; '),
  );
});

test('文档回退 location 缺少 Cache-Control/Vary → 红', () => {
  const r = run({ nginx: goodNginx.replace('add_header Vary "Cookie" always;', '') });
  assert.equal(r.ok, false);
  assert.ok(
    r.problems.some((p) => p.includes('Vary: Cookie')),
    r.problems.join('; '),
  );
});

test('静态资源没有 immutable → 红', () => {
  const r = run({
    nginx: goodNginx.replace('add_header Cache-Control "public, max-age=31536000, immutable" always;', ''),
  });
  assert.equal(r.ok, false);
  assert.ok(
    r.problems.some((p) => p.includes('immutable')),
    r.problems.join('; '),
  );
});

test('上传上限小于 200 MiB → 红，并报出实际解析到的字节数', () => {
  const r = run({ nginx: goodNginx.replace('client_max_body_size 220m;', 'client_max_body_size 1m;') });
  assert.equal(r.ok, false);
  const hit = r.problems.find((p) => p.includes('client_max_body_size'));
  assert.ok(hit, r.problems.join('; '));
  assert.ok(hit.includes(String(1024 * 1024)), hit);
});

test('CSP 缺 script-src → 红（等于允许任意脚本）', () => {
  const r = run({ headers: goodHeaders.replace("script-src 'self'; ", '') });
  assert.equal(r.ok, false);
  assert.ok(
    r.problems.some((p) => p.includes('script-src')),
    r.problems.join('; '),
  );
});

test('nginx 没有 include 安全头文件 → 红（location 里的 add_header 会覆盖 server 级）', () => {
  const r = run({
    nginx: goodNginx.replaceAll('include /etc/nginx/conf.d/deepdemos-security-headers.conf;', ''),
  });
  assert.equal(r.ok, false);
  assert.ok(
    r.problems.some((p) => p.includes('安全头文件')),
    r.problems.join('; '),
  );
});

test('systemd 单元没有 EnvironmentFile → 红（密钥只能从那来）', () => {
  const r = run({ unit: goodUnit.replace('EnvironmentFile=/etc/deepdemos/api.env', '') });
  assert.equal(r.ok, false);
  assert.ok(
    r.problems.some((p) => p.includes('EnvironmentFile')),
    r.problems.join('; '),
  );
});

test('client_max_body_size 支持 k/m/g 三种单位', () => {
  assert.equal(parseBodySize('client_max_body_size 220m;'), 220 * 1024 * 1024);
  assert.equal(parseBodySize('client_max_body_size 512k;'), 512 * 1024);
  assert.equal(parseBodySize('client_max_body_size 1g;'), 1024 ** 3);
  assert.equal(parseBodySize('client_max_body_size 300000000;'), 300000000);
  assert.equal(parseBodySize('没有这一行'), 0);
  assert.equal(MAX_UPLOAD_BYTES, 200 * 1024 * 1024);
});


// ── 两份边缘配置各自触发同一类失败 ──────────────────────────────────────────

const goodDockerNginx = goodNginx.replaceAll(
  '/etc/nginx/conf.d/deepdemos-security-headers.conf',
  '/etc/nginx/snippets/security-headers.conf',
);

test('宿主配置丢一个 location 的安全头 include → 宿主红、容器绿', () => {
  const brokenHost = goodNginx.replace(
    `    location = / {
        include /etc/nginx/conf.d/deepdemos-security-headers.conf;`,
    `    location = / {`,
  );
  const r = checkDeploy({
    nginx: brokenHost,
    dockerNginx: goodDockerNginx,
    headers: goodHeaders,
    unit: goodUnit,
  });
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.includes('宿主配置') && p.includes('location = /')));
  assert.ok(!r.problems.some((p) => p.startsWith('容器配置')));
});

test('容器配置丢一个 location 的安全头 include → 容器红、宿主绿', () => {
  const brokenDocker = goodDockerNginx.replace(
    `        include /etc/nginx/snippets/security-headers.conf;
        add_header Cache-Control "no-cache" always;
        add_header Vary "Cookie" always;
        try_files /index.html =404;`,
    `        add_header Cache-Control "no-cache" always;
        add_header Vary "Cookie" always;
        try_files /index.html =404;`,
  );
  const r = checkDeploy({
    nginx: goodNginx,
    dockerNginx: brokenDocker,
    headers: goodHeaders,
    unit: goodUnit,
  });
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.startsWith('容器配置') && p.includes('安全头 include')));
  assert.ok(!r.problems.some((p) => p.startsWith('宿主配置')));
});

test('容器配置丢 Vary → 容器红、宿主绿', () => {
  const brokenDocker = goodDockerNginx.replace('add_header Vary "Cookie" always;', '');
  const r = checkDeploy({
    nginx: goodNginx,
    dockerNginx: brokenDocker,
    headers: goodHeaders,
    unit: goodUnit,
  });
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.startsWith('容器配置') && p.includes('Vary')));
  assert.ok(!r.problems.some((p) => p.startsWith('宿主配置')));
});

test('新增 location 只要出现 add_header 就必须 include 安全头', () => {
  const brokenHost = goodNginx.replace(
    '    location /_frontend/ {',
    '    location = /new/ { add_header X-Test "1"; }\n\n    location /_frontend/ {',
  );
  const r = checkDeploy({
    nginx: brokenHost,
    headers: goodHeaders,
    unit: goodUnit,
  });
  assert.equal(r.ok, false);
  assert.ok(
    r.problems.some((p) => p.includes('location = /new/') && p.includes('安全头 include')),
    r.problems.join('; '),
  );
});

test('启用变种缺少自己的文档出口 → 红', () => {
  const r = checkDeploy({
    nginx: goodNginx,
    dockerNginx: goodDockerNginx,
    headers: goodHeaders,
    unit: goodUnit,
    variants: [
      { variantId: 'classic', default: true, enabled: true },
      { variantId: 'labs', default: false, enabled: true },
    ],
  });
  assert.equal(r.ok, false);
  assert.ok(
    r.problems.some((p) => p.includes('宿主配置') && p.includes('labs') && p.includes('文档出口')),
    r.problems.join('; '),
  );
  assert.ok(
    r.problems.some((p) => p.includes('容器配置') && p.includes('labs') && p.includes('文档出口')),
    r.problems.join('; '),
  );
});

// ── 真实生成配置：cookie 判定表与子集回退 ──────────────────────────────────

const manifestText = loadSourceManifest();
const variants = JSON.parse(manifestText);
const artifacts = compileVariantEdge({ manifestText });

test('真实生成配置：两份边缘配置与源清单一起绿', () => {
  const r = checkDeploy({
    nginx: artifacts.host,
    dockerNginx: artifacts.docker,
    headers: goodHeaders,
    unit: goodUnit,
    variants,
  });
  assert.equal(r.ok, true, r.problems.join('; '));
});

test('URL 判定表缺一条 labs 路由 → 红，并点出路由', () => {
  const brokenHost = artifacts.host.replace(
    '    "~^labs:\\/demos\\/([^/]+)$" @spa_document_labs;\n',
    '',
  );
  assert.notEqual(brokenHost, artifacts.host);
  const r = checkDeploy({
    nginx: brokenHost,
    dockerNginx: artifacts.docker,
    headers: goodHeaders,
    unit: goodUnit,
    variants,
  });
  assert.equal(r.ok, false);
  assert.ok(
    r.problems.some((p) => p.includes('宿主配置') && p.includes('/demos/:slug') && p.includes('URL 判定表')),
    r.problems.join('; '),
  );
});

test('labs 文档缺失时不再回退默认版 → 红', () => {
  const brokenHost = artifacts.host.replace(
    '        try_files /labs/index.html @spa_document;\n    }\n\n    # 变种 SPA 路由',
    '        try_files /labs/index.html =404;\n    }\n\n    # 变种 SPA 路由',
  );
  assert.notEqual(brokenHost, artifacts.host);
  const r = checkDeploy({
    nginx: brokenHost,
    dockerNginx: artifacts.docker,
    headers: goodHeaders,
    unit: goodUnit,
    variants,
  });
  assert.equal(r.ok, false);
  assert.ok(
    r.problems.some((p) => p.includes('文档缺失时必须回退 @spa_document')),
    r.problems.join('; '),
  );
});

test('cookie 判定表缺开发 cookie 名 → 红', () => {
  const brokenHost = artifacts.host.replace('(?:__Host-dd_variant|dd_variant)', '(?:__Host-dd_variant)');
  assert.notEqual(brokenHost, artifacts.host);
  const r = checkDeploy({
    nginx: brokenHost,
    dockerNginx: artifacts.docker,
    headers: goodHeaders,
    unit: goodUnit,
    variants,
  });
  assert.equal(r.ok, false);
  assert.ok(
    r.problems.some((p) => p.includes('cookie 判定表') && p.includes('生产/开发')),
    r.problems.join('; '),
  );
});

test('URL 判定表默认不回退默认版 → 红', () => {
  const brokenHost = artifacts.host.replace('    default @spa_document;', '    default @spa_document_labs;');
  assert.notEqual(brokenHost, artifacts.host);
  const r = checkDeploy({
    nginx: brokenHost,
    dockerNginx: artifacts.docker,
    headers: goodHeaders,
    unit: goodUnit,
    variants,
  });
  assert.equal(r.ok, false);
  assert.ok(
    r.problems.some((p) => p.includes('默认必须落 @spa_document')),
    r.problems.join('; '),
  );
});
