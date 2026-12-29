import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkBareMetalCommands, checkDeploy, checkEdgeCache, parseBodySize, MAX_UPLOAD_BYTES } from './check-deploy.mjs';

/**
 * 部署门禁的自测。
 *
 * 门禁本身只判「结构与关键行还在」，所以用例都是「造一份缺了一项的配置，看它报不报」。
 * 每个用例只坏一处，避免一条用例同时证明两件事。
 */

const goodNginx = `
upstream deepdemos_api { server 127.0.0.1:8080; }

server {
    absolute_redirect off;
    client_max_body_size 220m;
    include /etc/nginx/conf.d/deepdemos-security-headers.conf;

    location /api/ { proxy_pass http://deepdemos_api; }
    location = /healthz { proxy_pass http://deepdemos_api; }
    location /preview/ {
        proxy_pass http://deepdemos_api;
        include /etc/nginx/conf.d/deepdemos-preview-security-headers.conf;
    }
    location /download/ { proxy_pass http://deepdemos_api; }
    location /_frontend/ { proxy_pass http://deepdemos_api; }

    location = / {
        include /etc/nginx/conf.d/deepdemos-security-headers.conf;
        add_header Cache-Control "no-cache";
        add_header Vary "Cookie";
        try_files /__spa_document_missing__ $spa_document_fallback;
    }

    location / {
        include /etc/nginx/conf.d/deepdemos-security-headers.conf;
        add_header Cache-Control "no-cache";
        add_header Vary "Cookie";
        try_files $uri $uri/ $spa_document_fallback;
    }

    location @spa_document_classic {
        include /etc/nginx/conf.d/deepdemos-security-headers.conf;
        add_header Cache-Control "no-cache";
        add_header Vary "Cookie";
        try_files /classic/index.html =404;
    }

    location = /classic/ {
        include /etc/nginx/conf.d/deepdemos-security-headers.conf;
        add_header Cache-Control "no-cache";
        add_header Vary "Cookie";
        try_files /classic/index.html =404;
    }

    location /classic/assets/ {
        include /etc/nginx/conf.d/deepdemos-security-headers.conf;
        add_header Cache-Control "public, max-age=31536000, immutable";
        try_files $uri =404;
    }

    location /assets/ {
        include /etc/nginx/conf.d/deepdemos-security-headers.conf;
        add_header Cache-Control "no-store" always;
        return 308 /classic$request_uri;
    }
}
`;

const goodHeaders = `
add_header Content-Security-Policy "default-src 'self'; script-src 'self'; object-src 'none'; frame-ancestors 'none'" always;
add_header X-Content-Type-Options "nosniff" always;
add_header Referrer-Policy "strict-origin-when-cross-origin" always;
`;

const goodPreviewHeaders = `
add_header Content-Security-Policy "frame-ancestors 'self'" always;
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
    dockerNginx: over.dockerNginx ?? '',
    headers: over.headers ?? goodHeaders,
    previewHeaders: over.previewHeaders ?? goodPreviewHeaders,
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

test('少了 SPA 回退 → 红（刷新深链会 404）', () => {
  const r = run({ nginx: goodNginx.replace('try_files $uri $uri/ $spa_document_fallback;', 'try_files $uri =404;') });
  assert.equal(r.ok, false);
  assert.ok(
    r.problems.some((p) => p.includes('SPA 回退')),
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
  const stripped = goodNginx.split('include /etc/nginx/conf.d/deepdemos-security-headers.conf;').join('');
  const r = run({ nginx: stripped });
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

test('边缘配置逐块检查：fixture 合法 → 空', () => {
  assert.deepEqual(checkEdgeCache(goodNginx, 'fixture'), []);
});

test('带 add_header 的 location 少了安全头 include → 红', () => {
  const broken = goodNginx.replace(
    `    location /classic/assets/ {
        include /etc/nginx/conf.d/deepdemos-security-headers.conf;
`,
    `    location /classic/assets/ {
`,
  );
  const problems = checkEdgeCache(broken, 'fixture');
  assert.ok(
    problems.some((p) => p.includes('有 add_header 却没有 include 安全头')),
    problems.join('; '),
  );
});

test('文档出口少了 Vary: Cookie → 红', () => {
  const broken = goodNginx.replace(
    `    location = / {
        include /etc/nginx/conf.d/deepdemos-security-headers.conf;
        add_header Cache-Control "no-cache";
        add_header Vary "Cookie";
`,
    `    location = / {
        include /etc/nginx/conf.d/deepdemos-security-headers.conf;
        add_header Cache-Control "no-cache";
`,
  );
  const problems = checkEdgeCache(broken, 'fixture');
  assert.ok(
    problems.some((p) => p.includes('有 no-cache 但没有 Vary: Cookie')),
    problems.join('; '),
  );
});

test('资源段给 immutable 加了 always → 红（404 会被缓存一年）', () => {
  const broken = goodNginx.replace(
    'add_header Cache-Control "public, max-age=31536000, immutable";',
    'add_header Cache-Control "public, max-age=31536000, immutable" always;',
  );
  const problems = checkEdgeCache(broken, 'fixture');
  assert.ok(
    problems.some((p) => p.includes('immutable 也加了 always')),
    problems.join('; '),
  );
});

test('/assets 308 少了 no-store → 红', () => {
  const broken = goodNginx.replace(
    '        add_header Cache-Control "no-store" always;\n        return 308',
    '        return 308',
  );
  const problems = checkEdgeCache(broken, 'fixture');
  assert.ok(
    problems.some((p) => p.includes('308 没有 no-store')),
    problems.join('; '),
  );
});

test('容器配置单独坏了也红（宿主好、容器坏，不是只查第一份）', () => {
  const broken = goodNginx.replace('location /classic/assets/ {', 'location /classic/assets-broken/ {');
  const r = run({ dockerNginx: broken });
  assert.equal(r.ok, false);
  assert.ok(
    r.problems.some((p) => p.startsWith('nginx.conf.template')),
    r.problems.join('; '),
  );
});

test('absolute_redirect off 缺失 → 红（Location 会带内部端口）', () => {
  const broken = goodNginx.replace('    absolute_redirect off;\n', '');
  const problems = checkEdgeCache(broken, 'fixture');
  assert.ok(
    problems.some((p) => p.includes('absolute_redirect off')),
    problems.join('; '),
  );
});

test('/preview/ 少了独立预览安全头 include → 红', () => {
  const broken = goodNginx.replace(
    '        include /etc/nginx/conf.d/deepdemos-preview-security-headers.conf;\n',
    '',
  );
  const problems = checkEdgeCache(broken, 'fixture');
  assert.ok(
    problems.some((p) => p.includes('preview-security-headers.conf')),
    problems.join('; '),
  );
});

test('/preview/ 含嵌套花括号且漏掉预览安全头，或直接追加 CSP → 红', () => {
  const nestedMissing = goodNginx.replace(
    '        include /etc/nginx/conf.d/deepdemos-preview-security-headers.conf;',
    '        if ($arg_x) { return 403; }',
  );
  assert.ok(
    checkEdgeCache(nestedMissing, 'fixture').some((p) => p.includes('preview-security-headers.conf')),
  );

  const extraCsp = goodNginx.replace(
    '        include /etc/nginx/conf.d/deepdemos-preview-security-headers.conf;',
    '        include /etc/nginx/conf.d/deepdemos-preview-security-headers.conf;\n        add_header Content-Security-Policy "script-src \'self\'" always;',
  );
  assert.ok(
    checkEdgeCache(extraCsp, 'fixture').some((p) => p.includes('不得直接追加 Content-Security-Policy')),
  );
});

test('preview-security-headers.conf 为空、混入 script-src 或站点级 frame-ancestors 放宽 → 红', () => {
  const emptyPreview = run({ previewHeaders: '' });
  assert.equal(emptyPreview.ok, false);
  assert.ok(emptyPreview.problems.some((p) => p.includes('preview-security-headers.conf 不能为空')));

  const withScriptSrc = run({
    previewHeaders: `${goodPreviewHeaders}add_header Content-Security-Policy "script-src 'self'" always;\n`,
  });
  assert.equal(withScriptSrc.ok, false);
  assert.ok(withScriptSrc.problems.some((p) => p.includes('script-src')));

  const missingFrame = run({
    previewHeaders: goodPreviewHeaders.replace(`frame-ancestors 'self'`, ''),
  });
  assert.equal(missingFrame.ok, false);
  assert.ok(missingFrame.problems.some((p) => p.includes("frame-ancestors 'self'")));

  const looseSiteFrame = run({
    headers: goodHeaders.replace("frame-ancestors 'none'", "frame-ancestors 'self'"),
  });
  assert.equal(looseSiteFrame.ok, false);
  assert.ok(looseSiteFrame.problems.some((p) => p.includes("frame-ancestors 'none'")));
});
