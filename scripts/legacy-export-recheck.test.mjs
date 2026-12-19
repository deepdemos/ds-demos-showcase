import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractPackage } from './legacy-export/bundle.mjs';
import { runExport } from './legacy-export/export.mjs';
import { createBatchLock } from './legacy-export/receiver.mjs';
import {
  SENTINELS,
  createSyntheticLegacySite,
  hashFileSync,
  listFilesRecursive,
} from './legacy-export/test-fixture.mjs';

function sha256Text(text) {
  return createHash('sha256').update(text).digest('hex');
}

async function setupSite(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'legx-recheck-'));
  const site = createSyntheticLegacySite(path.join(base, 'site'));
  t.after(async () => {
    site.close();
    await fs.rm(base, { recursive: true, force: true });
  });
  return {
    base,
    site,
    key: randomBytes(32),
    outDir: path.join(base, 'out'),
    tempRoot: path.join(base, 'tmp'),
    extractedDir: path.join(base, 'extracted'),
  };
}

async function exportAndExtract(env, extra = {}) {
  const result = await runExport({
    sqlitePath: env.site.sqlitePath,
    worksRoot: env.site.worksRoot,
    outDir: env.outDir,
    tempRoot: env.tempRoot,
    batch: 'batch-recheck-001',
    key: env.key,
    ...extra,
  });
  await extractPackage({
    packageDir: result.packageDir,
    key: env.key,
    destDir: env.extractedDir,
  });
  const manifest = JSON.parse(await fs.readFile(path.join(env.extractedDir, 'manifest.json'), 'utf8'));
  return { result, manifest };
}

function jsonl(file) {
  const text = fsSync.readFileSync(file, 'utf8').trim();
  return text ? text.split('\n').map((line) => JSON.parse(line)) : [];
}

async function makeDirLink(target, link) {
  await fs.mkdir(path.dirname(link), { recursive: true });
  try {
    await fs.symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir');
    return true;
  } catch (err) {
    if (['EPERM', 'EACCES', 'ENOTSUP', 'EINVAL'].includes(err?.code)) return false;
    throw err;
  }
}

test('导出窗口内编辑/撤回/删除/新增与文件变化会识别变化并重核受影响对象', async (t) => {
  const env = await setupSite(t);
  const { site } = env;
  site.exec(`
    INSERT INTO demos (id,slug,title,description,demo_type,status,sites,view_count,download_count,author_id,created_at,updated_at)
      VALUES (20,'delete-me','将在导出中删除','','web','approved','deep',1,1,1,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z');
    INSERT INTO demos (id,slug,title,description,demo_type,status,sites,view_count,download_count,author_id,created_at,updated_at)
      VALUES (22,'files-target','只改文件不改数据行','','web','approved','deep',10,2,2,'2026-01-04T00:00:00Z','2026-01-04T00:00:00Z');
  `);
  site.writeStorage('demos/delete-me/files/index.html', 'DELETE_ME_CONTENT');
  site.writeStorage('demos/files-target/files/index.html', 'FILES_TARGET_V1');
  site.writeStorage('demos/files-target/files/temp-delete.txt', 'TEMP_DELETE_FILE');
  site.writeStorage('demos/public-web/files/temp-delete.txt', 'TEMP_DELETE_FILE');

  const { manifest, result } = await exportAndExtract(env, {
    hooks: {
      afterFirstPass() {
        site.exec(`
          UPDATE demos SET title='编辑后的标题', description='changed-during-export' WHERE id=1;
          UPDATE demos SET status='rejected' WHERE id=2;
          DELETE FROM demos WHERE id=20;
          INSERT INTO demos (id,slug,title,description,demo_type,status,sites,view_count,download_count,author_id,created_at,updated_at)
            VALUES (21,'appeared-work','导出中新增的作品','','web','approved','deep',0,0,1,'2026-03-10T00:00:00Z','2026-03-10T00:00:00Z');
        `);
        site.writeStorage(
          'demos/public-web/files/data/info.json',
          '{"ok":true,"changed":"CHANGED_AFTER_FIRST_PASS"}',
        );
        site.writeStorage('demos/public-web/files/new.txt', 'NEW_FILE_AFTER_FIRST_PASS');
        fsSync.rmSync(path.join(site.worksRoot, 'demos/public-web/files/temp-delete.txt'));
        site.writeStorage('demos/files-target/files/index.html', 'FILES_TARGET_V2_LONGER');
        site.writeStorage('demos/files-target/files/new.txt', 'NEW_FILE_AFTER_FIRST_PASS');
        fsSync.rmSync(path.join(site.worksRoot, 'demos/files-target/files/temp-delete.txt'));
      },
    },
  });

  assert.equal(manifest.recheck.summary.edited, 1);
  assert.equal(manifest.recheck.summary.withdrawn, 1);
  assert.equal(manifest.recheck.summary.deleted, 1);
  assert.equal(manifest.recheck.summary.filesChanged, 1);
  assert.equal(manifest.recheck.summary.reExported, 2);
  assert.equal(manifest.recheck.summary.excluded, 2);
  assert.deepEqual(manifest.recheck.appeared, [{ workId: 21, slug: 'appeared-work' }]);

  const edited = manifest.recheck.changes.find((item) => item.workId === 1 && item.change === 'edited');
  assert.equal(edited.action, 're-exported');
  const withdrawn = manifest.recheck.changes.find((item) => item.workId === 2 && item.change === 'withdrawn');
  assert.equal(withdrawn.action, 'excluded');
  assert.match(withdrawn.reason, /withdrawn-during-export:status-rejected/);
  const deleted = manifest.recheck.changes.find((item) => item.workId === 20 && item.change === 'deleted');
  assert.equal(deleted.reason, 'deleted-during-export');
  const filesChanged = manifest.recheck.changes.find(
    (item) => item.workId === 22 && item.change === 'files-changed',
  );
  assert.equal(filesChanged.action, 're-exported');
  const changeKinds = Object.fromEntries(
    filesChanged.fileChanges.map((item) => [item.path, item.change]),
  );
  assert.equal(changeKinds['demos/files-target/files/index.html'], 'modified');
  assert.equal(changeKinds['demos/files-target/files/new.txt'], 'added');
  assert.equal(changeKinds['demos/files-target/files/temp-delete.txt'], 'removed');

  // 重核后以第二次快照为准；link/image/任意 zip 保留，撤回/删除/新增中作品不进入载荷。
  const demos = jsonl(path.join(env.extractedDir, 'data', 'demos.jsonl'));
  assert.deepEqual(demos.map((row) => row.id), [1, 3, 7, 8, 22]);
  assert.equal(demos[0].title, '编辑后的标题');
  assert.equal(demos[0].description, 'changed-during-export');
  assert.equal(demos[1].demo_type, 'link');
  assert.equal(demos[1].external_url, 'https://example.com/demo-link');
  assert.equal(demos[2].demo_type, 'image');
  assert.equal(demos[2].cover_url, '/media/covers/public-image.png');
  assert.equal(demos[3].demo_type, 'zip');
  assert.equal(demos[4].title, '只改文件不改数据行');
  assert.deepEqual(jsonl(path.join(env.extractedDir, 'data', 'users.jsonl')), [
    { id: 1, username: 'alice', display_name: 'Alice 公开' },
    { id: 2, username: 'bob', display_name: 'Bob 公开' },
  ]);
  assert.deepEqual(jsonl(path.join(env.extractedDir, 'data', 'models.jsonl')).map((r) => r.id), [1]);
  assert.deepEqual(jsonl(path.join(env.extractedDir, 'data', 'model_aliases.jsonl')).map((r) => r.alias), ['dsv4']);
  assert.deepEqual(jsonl(path.join(env.extractedDir, 'data', 'demo_models.jsonl')).map((r) => r.demo_id), [1]);
  assert.deepEqual(jsonl(path.join(env.extractedDir, 'data', 'tags.jsonl')).map((r) => r.id), [1]);
  assert.deepEqual(jsonl(path.join(env.extractedDir, 'data', 'tasks.jsonl')).map((r) => r.id), [1]);
  assert.deepEqual(jsonl(path.join(env.extractedDir, 'data', 'prompts.jsonl')).map((r) => r.id), [1, 2]);

  const filePaths = manifest.files.entries.map((item) => item.path);
  assert.deepEqual([...filePaths].sort(), [
    'demos/files-target/files/index.html',
    'demos/files-target/files/new.txt',
    'demos/public-web/files/assets/app.js',
    'demos/public-web/files/assets/pixel.png',
    'demos/public-web/files/assets/style.css',
    'demos/public-web/files/data/info.json',
    'demos/public-web/files/index.html',
    'demos/public-web/files/new.txt',
    'demos/raw-zip/files/data/notes.json',
    'demos/raw-zip/files/pkg/content.txt',
    'media/covers/public-image.png',
    'media/covers/public-link.webp',
    'media/covers/public-web-thumb.webp',
    'media/covers/public-web.webp',
  ]);
  const infoContent = '{"ok":true,"changed":"CHANGED_AFTER_FIRST_PASS"}';
  assert.equal(
    manifest.files.entries.find((item) => item.path === 'demos/public-web/files/data/info.json').sha256,
    sha256Text(infoContent),
  );
  assert.equal(
    await fs.readFile(path.join(env.extractedDir, 'files', 'demos/public-web/files/data/info.json'), 'utf8'),
    infoContent,
  );
  assert.equal(
    await fs.readFile(path.join(env.extractedDir, 'files', 'demos/files-target/files/index.html'), 'utf8'),
    'FILES_TARGET_V2_LONGER',
  );
  assert.equal(fsSync.existsSync(path.join(env.extractedDir, 'files', 'demos/public-web/files/temp-delete.txt')), false);
  assert.equal(fsSync.existsSync(path.join(env.extractedDir, 'files', 'demos/files-target/files/temp-delete.txt')), false);
  assert.equal(fsSync.existsSync(path.join(env.extractedDir, 'files', 'demos/public-zip')), false);
  assert.equal(fsSync.existsSync(path.join(env.extractedDir, 'files', 'demos/delete-me')), false);
  assert.equal(fsSync.existsSync(path.join(env.extractedDir, 'files', 'demos/appeared-work')), false);
  assert.equal(result.report.cleanup.removed, true);
  assert.deepEqual(await fs.readdir(env.tempRoot), []);
});

test('读取中变化的文件重试 2 次；稳定后采用新内容，持续不稳定则隔离', async (t) => {
  const env = await setupSite(t);
  const { site } = env;
  site.writeStorage('demos/public-web/files/retry.txt', 'v1');
  site.writeStorage('demos/public-web/files/flapping.txt', 'a');
  const attempts = { retry: 0, flapping: 0 };

  const { manifest } = await exportAndExtract(env, {
    hooks: {
      afterFileRead({ absPath, relPath, attempt }) {
        if (relPath === 'retry.txt') {
          attempts.retry += 1;
          if (attempt === 0) fsSync.writeFileSync(absPath, 'v2-stable-longer');
        }
        if (relPath === 'flapping.txt') {
          attempts.flapping += 1;
          fsSync.writeFileSync(absPath, `flap-${attempt}-${'x'.repeat(attempt + 2)}`);
        }
      },
    },
  });

  const retryEntry = manifest.files.entries.find(
    (item) => item.path === 'demos/public-web/files/retry.txt',
  );
  assert.ok(retryEntry);
  assert.equal(retryEntry.sha256, sha256Text('v2-stable-longer'));
  assert.equal(retryEntry.retries, 1);
  assert.equal(
    await fs.readFile(path.join(env.extractedDir, 'files', 'demos/public-web/files/retry.txt'), 'utf8'),
    'v2-stable-longer',
  );
  assert.ok(attempts.retry >= 2);

  const flappingEntry = manifest.quarantine.entries.find(
    (item) => item.path === 'demos/public-web/files/flapping.txt',
  );
  assert.ok(flappingEntry);
  assert.equal(flappingEntry.kind, 'changed-during-export');
  assert.equal(flappingEntry.reason, 'changed-during-export');
  assert.equal(flappingEntry.blob, null);
  assert.ok(!manifest.files.entries.some((item) => item.path.includes('flapping.txt')));
  assert.equal(manifest.summary.files.count, 15);
  assert.equal(
    manifest.summary.files.bytes,
    manifest.files.entries.reduce((sum, item) => sum + item.size, 0),
  );
});

test('符号链接不跟随，按越界隔离且不复制链接目标', async (t) => {
  const env = await setupSite(t);
  const linkPath = path.join(env.site.worksRoot, 'demos/public-web/files/link-out.txt');
  try {
    await fs.symlink(env.site.outsidePath, linkPath);
  } catch (err) {
    if (['EPERM', 'EACCES', 'ENOTSUP', 'EINVAL'].includes(err?.code)) {
      t.skip('当前环境不允许创建符号链接，跳过符号链接隔离用例');
      return;
    }
    throw err;
  }
  const { manifest } = await exportAndExtract(env);
  const entry = manifest.quarantine.entries.find(
    (item) => item.path === 'demos/public-web/files/link-out.txt',
  );
  assert.ok(entry);
  assert.equal(entry.kind, 'out-of-bounds');
  assert.equal(entry.reason, 'symlink');
  assert.equal(entry.blob, null);
  assert.ok(!manifest.files.entries.some((item) => item.path.includes('link-out.txt')));
  const allText = listFilesRecursive(env.extractedDir)
    .map((rel) => fsSync.readFileSync(path.join(env.extractedDir, ...rel.split('/')), 'utf8'))
    .join('\n');
  assert.ok(!allText.includes(SENTINELS.outside));
});

test('目录级符号链接/junction（作品目录与媒体目录本身）不被跟随，目标内容不复制也不进允许清单', async (t) => {
  // A) 初次收集：作品目录本身为 junction、media 目录本身为 junction。
  const env = await setupSite(t);
  const { site } = env;
  const workTarget = path.join(env.base, 'linked-work-target');
  await fs.mkdir(path.join(workTarget, 'files'), { recursive: true });
  await fs.writeFile(path.join(workTarget, 'files', 'index.html'), 'LINKED_WORK_TARGET_SHOULD_NOT_COPY');
  await fs.writeFile(path.join(workTarget, 'files', 'secret.txt'), 'LINKED_WORK_SECRET_SHOULD_NOT_COPY');
  const mediaTarget = path.join(env.base, 'linked-media-target');
  await fs.rename(path.join(site.worksRoot, 'media'), mediaTarget);
  await fs.writeFile(
    path.join(mediaTarget, 'covers', 'public-web.webp'),
    'LINKED_MEDIA_TARGET_SHOULD_NOT_COPY',
  );
  const mediaLinked = await makeDirLink(mediaTarget, path.join(site.worksRoot, 'media'));
  const workLinked = await makeDirLink(workTarget, path.join(site.worksRoot, 'demos', 'linked-work'));
  if (!mediaLinked || !workLinked) {
    t.skip('当前环境不允许创建目录链接，跳过目录级链接隔离用例');
    return;
  }
  site.exec(`
    INSERT INTO demos (id,slug,title,description,demo_type,status,sites,view_count,download_count,author_id,created_at,updated_at)
      VALUES (12,'linked-work','链接目录作品','','web','approved','deep',1,0,1,'2026-03-07T00:00:00Z','2026-03-07T00:00:00Z');
  `);
  const first = await exportAndExtract(env);
  const workQuarantine = first.manifest.quarantine.entries.find(
    (item) => item.path === 'demos/linked-work' && item.kind === 'work',
  );
  assert.ok(workQuarantine);
  assert.equal(workQuarantine.reason, 'symlink');
  assert.match(workQuarantine.detail, /^demos\/linked-work$/);
  assert.ok(!first.manifest.files.entries.some((item) => item.path.startsWith('demos/linked-work/')));
  assert.ok(!first.manifest.files.entries.some((item) => item.path.startsWith('media/')));
  assert.deepEqual(jsonl(path.join(env.extractedDir, 'data', 'demos.jsonl')).map((r) => r.id), [1, 2, 3, 7, 8]);
  const mediaLinks = first.manifest.quarantine.entries.filter(
    (item) => item.role === 'cover' || item.role === 'thumbnail',
  );
  assert.ok(mediaLinks.length >= 4);
  assert.ok(mediaLinks.every((item) => item.reason === 'symlink' && item.blob === null));
  assert.ok(mediaLinks.every((item) => String(item.detail).startsWith('media')));
  const firstText = listFilesRecursive(env.extractedDir)
    .map((rel) => fsSync.readFileSync(path.join(env.extractedDir, ...rel.split('/')), 'utf8'))
    .join('\n');
  assert.ok(!firstText.includes('LINKED_WORK_TARGET_SHOULD_NOT_COPY'));
  assert.ok(!firstText.includes('LINKED_WORK_SECRET_SHOULD_NOT_COPY'));
  assert.ok(!firstText.includes('LINKED_MEDIA_TARGET_SHOULD_NOT_COPY'));

  // B) 第二轮重核：导出窗口内作品目录与媒体目录被替换为 junction。
  const env2 = await setupSite(t);
  const site2 = env2.site;
  const refreshWorkTarget = path.join(env2.base, 'refresh-work-target');
  await fs.mkdir(path.join(refreshWorkTarget, 'files'), { recursive: true });
  await fs.writeFile(path.join(refreshWorkTarget, 'files', 'index.html'), 'REFRESH_WORK_TARGET_SHOULD_NOT_COPY');
  const refreshMediaTarget = path.join(env2.base, 'refresh-media-target');
  const second = await exportAndExtract(env2, {
    hooks: {
      async afterFirstPass() {
        await fs.rename(path.join(site2.worksRoot, 'demos', 'public-zip'), path.join(env2.base, 'public-zip-origin'));
        if (!(await makeDirLink(refreshWorkTarget, path.join(site2.worksRoot, 'demos', 'public-zip')))) {
          throw new Error('无法创建目录链接');
        }
        await fs.rename(path.join(site2.worksRoot, 'media'), refreshMediaTarget);
        await fs.writeFile(
          path.join(refreshMediaTarget, 'covers', 'public-web.webp'),
          'REFRESH_MEDIA_TARGET_SHOULD_NOT_COPY',
        );
        if (!(await makeDirLink(refreshMediaTarget, path.join(site2.worksRoot, 'media')))) {
          throw new Error('无法创建目录链接');
        }
      },
    },
  });
  const zipQuarantine = second.manifest.quarantine.entries.find(
    (item) => item.path === 'demos/public-zip' && item.kind === 'work',
  );
  assert.ok(zipQuarantine);
  assert.equal(zipQuarantine.reason, 'symlink');
  const zipChange = second.manifest.recheck.changes.find((item) => item.workId === 2);
  assert.equal(zipChange.action, 'excluded');
  assert.equal(zipChange.reason, 'symlink');
  assert.ok(!second.manifest.files.entries.some((item) => item.path.startsWith('demos/public-zip/')));
  assert.ok(!second.manifest.files.entries.some((item) => item.path.startsWith('media/')));
  assert.ok(!jsonl(path.join(env2.extractedDir, 'data', 'demos.jsonl')).some((row) => row.id === 2));
  const secondText = listFilesRecursive(env2.extractedDir)
    .map((rel) => fsSync.readFileSync(path.join(env2.extractedDir, ...rel.split('/')), 'utf8'))
    .join('\n');
  assert.ok(!secondText.includes('REFRESH_WORK_TARGET_SHOULD_NOT_COPY'));
  assert.ok(!secondText.includes('REFRESH_MEDIA_TARGET_SHOULD_NOT_COPY'));
});

test('同批锁可控屏障：A 先执行、B 排队挂住后再提交 C，同批最大并发为 1 且严格按 A/B/C 执行', async () => {
  const withLock = createBatchLock();
  const gate = () => {
    let resolve;
    const promise = new Promise((r) => {
      resolve = r;
    });
    return { promise, resolve };
  };
  const started = { A: gate(), B: gate(), C: gate() };
  const release = { A: gate(), B: gate(), C: gate() };
  const order = [];
  let active = 0;
  let maxActive = 0;
  const task = (name) =>
    withLock('batch-concurrency', async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      order.push(`${name}:start`);
      started[name].resolve();
      await release[name].promise;
      order.push(`${name}:end`);
      active -= 1;
    });
  const pA = task('A');
  await started.A.promise;
  const pB = task('B');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(active, 1);
  release.A.resolve();
  await pA;
  await started.B.promise;
  const pC = task('C');
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(!order.includes('C:start'), 'B 仍挂住时 C 不得绕过队尾并发进入');
  assert.equal(maxActive, 1);
  release.B.resolve();
  await pB;
  await started.C.promise;
  assert.equal(active, 1);
  release.C.resolve();
  await pC;
  assert.equal(maxActive, 1);
  assert.deepEqual(order, ['A:start', 'A:end', 'B:start', 'B:end', 'C:start', 'C:end']);
});

test('路径守卫：统一 realpath 拒绝 out/temp-dir 落入公开静态目录、仓库工作树、旧站目录', async (t) => {
  const env = await setupSite(t);
  const baseArgs = {
    sqlitePath: env.site.sqlitePath,
    worksRoot: env.site.worksRoot,
    batch: 'batch-guard-001',
    key: env.key,
  };
  const fakeRepo = path.join(env.base, 'fake-repo');
  await fs.mkdir(path.join(fakeRepo, '.git'), { recursive: true });
  const publicDir = path.join(env.base, 'web', 'public');
  const distDir = path.join(env.base, 'web', 'dist');
  await fs.mkdir(publicDir, { recursive: true });
  await fs.mkdir(distDir, { recursive: true });
  const repoRoot = process.cwd();

  const outCases = [
    [path.join(env.site.worksRoot, 'demos', 'export-out'), /旧站存储目录内/],
    [path.join(env.site.rootDir, 'out'), /旧站数据库目录内/],
    [path.join(distDir, 'out'), /公开静态目录/],
    [path.join(fakeRepo, 'out'), /仓库工作树内/],
    [path.join(repoRoot, 'tmp-should-not-exist-841'), /仓库工作树内/],
  ];
  for (const [target, pattern] of outCases) {
    await assert.rejects(runExport({ ...baseArgs, outDir: target, tempRoot: env.tempRoot }), pattern, target);
    assert.equal(fsSync.existsSync(target), false, target);
  }
  const tempCases = [
    [path.join(env.site.worksRoot, 'demos', 'tmp-guard'), /旧站存储目录内/],
    [path.join(publicDir, 'tmp'), /公开静态目录/],
    [path.join(fakeRepo, 'tmp'), /仓库工作树内/],
    [path.join(repoRoot, 'tmp-should-not-exist-841'), /仓库工作树内/],
  ];
  for (const [target, pattern] of tempCases) {
    await assert.rejects(
      runExport({ ...baseArgs, outDir: env.outDir, tempRoot: target }),
      pattern,
      target,
    );
    assert.equal(fsSync.existsSync(target), false, target);
  }
  assert.deepEqual(await fs.readdir(env.tempRoot).catch(() => []), []);

  // 用目录链接（Windows junction / POSIX symlink）验证 realpath 解析后再判定。
  const linkPublic = path.join(env.base, 'link-public');
  const linkRepo = path.join(env.base, 'link-repo');
  const linkedPublic = await makeDirLink(publicDir, linkPublic);
  const linkedRepo = await makeDirLink(fakeRepo, linkRepo);
  if (linkedPublic) {
    await assert.rejects(
      runExport({ ...baseArgs, outDir: env.outDir, tempRoot: path.join(linkPublic, 'tmp') }),
      /公开静态目录/,
    );
    await assert.rejects(
      runExport({ ...baseArgs, outDir: path.join(linkPublic, 'out'), tempRoot: env.tempRoot }),
      /公开静态目录/,
    );
  }
  if (linkedRepo) {
    await assert.rejects(
      runExport({ ...baseArgs, outDir: path.join(linkRepo, 'out'), tempRoot: env.tempRoot }),
      /仓库工作树内/,
    );
    await assert.rejects(
      runExport({ ...baseArgs, outDir: env.outDir, tempRoot: path.join(linkRepo, 'tmp') }),
      /仓库工作树内/,
    );
  }

  await assert.rejects(runExport({ ...baseArgs, outDir: env.outDir, batch: '../evil' }), /批次名非法/);
  await assert.rejects(
    runExport({ ...baseArgs, outDir: env.outDir, tempRoot: env.tempRoot, key: Buffer.alloc(16) }),
    /32 字节密钥/,
  );

  const first = await runExport({ ...baseArgs, outDir: env.outDir, tempRoot: env.tempRoot });
  assert.equal(first.status, 'exported');
  const bundleBefore = hashFileSync(path.join(first.packageDir, 'bundle.json'));
  await assert.rejects(
    runExport({ ...baseArgs, outDir: env.outDir, tempRoot: env.tempRoot }),
    /批次包已存在，拒绝覆盖/,
  );
  assert.equal(hashFileSync(path.join(first.packageDir, 'bundle.json')), bundleBefore);
  assert.deepEqual(await fs.readdir(env.tempRoot), []);
});
