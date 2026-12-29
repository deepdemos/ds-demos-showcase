import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  E2E_GHOST_HEADING,
  assertSafeSiteDir,
  prepareVariantsSite,
  stopVariantsSite,
} from './variants-e2e-site.mjs';

function fixtureDist(root, prefix = '/classic/') {
  const dist = join(root, 'dist');
  mkdirSync(join(dist, 'assets'), { recursive: true });
  writeFileSync(
    join(dist, 'index.html'),
    `<!doctype html><html><head><script type="module" src="${prefix}assets/app.js"></script></head><body><div id="root"></div></body></html>`,
  );
  writeFileSync(join(dist, 'assets', 'app.js'), 'console.info("classic");\n');
  return dist;
}

function withTemp(t) {
  const root = mkdtempSync(join(tmpdir(), 'variants-e2e-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('两产物站点：默认版产物原样 /<id>/，fixture 变种只声明 / 与 /demos/:slug', (t) => {
  const root = withTemp(t);
  const dist = fixtureDist(root);
  const siteDir = join(root, 'site');

  const site = prepareVariantsSite({ siteDir, distDir: dist, port: 18081 });

  assert.equal(site.defaultId, 'classic');
  assert.ok(existsSync(join(siteDir, 'classic', 'index.html')), '默认版 index.html 应被复制到 /classic/');
  assert.ok(existsSync(join(siteDir, 'classic', 'assets', 'app.js')));

  const ghost = readFileSync(site.ghostDocument, 'utf8');
  assert.match(ghost, new RegExp(E2E_GHOST_HEADING));

  const config = readFileSync(site.configPath, 'utf8');
  const posixSite = site.siteDir.split('\\').join('/');
  assert.ok(config.includes(`root  ${posixSite};`), 'root 必须指向临时站点目录');
  assert.ok(config.includes('listen 127.0.0.1:18081;'), '只绑回环 + 专用端口，不能抢 80');
  assert.ok(config.includes('server 127.0.0.1:8080;'), '切换端点要打到本地 Go API');
  assert.ok(config.includes(`error_log         ${posixSite}/error.log`), 'error.log 必须落在站点目录');
  assert.ok(config.includes('@spa_document_ghost'), '判定表里必须有 fixture 变种的具名文档');
  assert.ok(config.includes('worker_processes'), '必须是可独立启动的主配置');
  assert.ok(config.includes('events {') && config.includes('http {'), '必须包出 events/http');
  assert.ok(config.includes(join('deploy', 'nginx', 'security-headers.conf').split('\\').join('/')));
  assert.ok(config.includes(join('deploy', 'nginx', 'preview-security-headers.conf').split('\\').join('/')));
});

test('产物没构建时给出可执行的下一步，而不是 ENOENT', (t) => {
  const root = withTemp(t);
  assert.throws(
    () => prepareVariantsSite({ siteDir: join(root, 'site'), distDir: join(root, 'missing') }),
    /pnpm --dir web build/,
  );
});

test('产物前缀不是 /<default>/ 时直接红，避免拿 dev 产物冒充变种产物', (t) => {
  const root = withTemp(t);
  const dist = fixtureDist(root, '/assets/');
  assert.throws(
    () => prepareVariantsSite({ siteDir: join(root, 'site'), distDir: dist }),
    /\/classic\/assets\//,
  );
});

test('站点目录拒绝根目录 / $HOME / 仓库根目录及其祖先与子目录', () => {
  const repoRoot = fileURLToPath(new URL('..', import.meta.url));
  const cases = [
    ['文件系统根目录', parse(repoRoot).root],
    ['$HOME', homedir()],
    ['仓库根目录', repoRoot],
    ['仓库子目录', join(repoRoot, 'web')],
    ['系统临时目录本身', tmpdir()],
  ];
  for (const [label, path] of cases) {
    assert.throws(() => assertSafeSiteDir(path), /拒绝使用站点目录/, label);
  }
});

test('$RUNNER_TEMP 在 $HOME 下时放行它的严格子目录，但拒绝 $RUNNER_TEMP 本身与 $HOME', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'variants-e2e-runner-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const saved = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    RUNNER_TEMP: process.env.RUNNER_TEMP,
  };
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  // 复现 GitHub Actions Ubuntu 现场：$HOME=/home/runner，$RUNNER_TEMP=/home/runner/work/_temp。
  const home = join(root, 'home');
  const runnerTemp = join(home, 'work', '_temp');
  mkdirSync(runnerTemp, { recursive: true });
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.RUNNER_TEMP = runnerTemp;

  assert.doesNotThrow(
    () => assertSafeSiteDir(join(runnerTemp, 'variants-site')),
    '$RUNNER_TEMP 的严格子目录必须放行',
  );
  assert.throws(() => assertSafeSiteDir(runnerTemp), /拒绝使用站点目录/, '$RUNNER_TEMP 本身要拒绝');
  assert.throws(() => assertSafeSiteDir(home), /拒绝使用站点目录/, '$HOME 本身要拒绝');
});

test('重复准备只清自管条目，不动同目录的其它文件', (t) => {
  const root = withTemp(t);
  const dist = fixtureDist(root);
  const siteDir = join(root, 'site');
  prepareVariantsSite({ siteDir, distDir: dist, port: 18082 });

  writeFileSync(join(siteDir, 'keep.txt'), '别人的文件');
  writeFileSync(join(siteDir, 'logs', 'stale.log'), '上一轮');
  writeFileSync(join(siteDir, 'ghost', 'index.html'), '被改坏');

  prepareVariantsSite({ siteDir, distDir: dist, port: 18082 });

  assert.ok(existsSync(join(siteDir, 'keep.txt')), '同目录的无关文件必须保留');
  assert.ok(!existsSync(join(siteDir, 'logs', 'stale.log')), '自管条目 logs/ 要清掉');
  assert.match(readFileSync(join(siteDir, 'ghost', 'index.html'), 'utf8'), new RegExp(E2E_GHOST_HEADING));
});

test('没有 pid 时 --stop 是幂等的', (t) => {
  const root = withTemp(t);
  const result = stopVariantsSite({ siteDir: join(root, 'never-started') });
  assert.equal(result.stopped, false);
});
