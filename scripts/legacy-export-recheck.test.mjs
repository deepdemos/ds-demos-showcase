import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractPackage } from './legacy-export/bundle.mjs';
import { runExport } from './legacy-export/export.mjs';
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
  const extracted = await extractPackage({
    packageDir: result.packageDir,
    key: env.key,
    destDir: env.extractedDir,
  });
  const manifest = JSON.parse(await fs.readFile(path.join(env.extractedDir, 'manifest.json'), 'utf8'));
  return { result, extracted, manifest };
}

function jsonl(file) {
  const text = fsSync.readFileSync(file, 'utf8').trim();
  return text ? text.split('\n').map((line) => JSON.parse(line)) : [];
}

test('导出窗口内编辑/撤回/删除/新增与文件变化会识别变化并重核受影响对象', async (t) => {
  const env = await setupSite(t);
  const { site } = env;
  site.exec(`
    INSERT INTO demos VALUES (20,'delete-me','将在导出中删除','','web','index.html',NULL,NULL,'approved','main',NULL,1,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z',NULL,NULL);
    INSERT INTO demo_stats VALUES (20,1,1);
    INSERT INTO demos VALUES (22,'files-target','只改文件不改数据行','','web','index.html',NULL,NULL,'approved','main',NULL,2,'2026-01-04T00:00:00Z','2026-01-04T00:00:00Z','2026-01-04T00:00:00Z',NULL,NULL);
    INSERT INTO demo_stats VALUES (22,10,2);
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
          UPDATE demos SET status='withdrawn' WHERE id=2;
          DELETE FROM demos WHERE id=20;
          INSERT INTO demos VALUES (21,'appeared-work','导出中新增的作品','','web','index.html',NULL,NULL,'approved','main',NULL,1,'2026-03-10T00:00:00Z','2026-03-10T00:00:00Z','2026-03-10T00:00:00Z',NULL,NULL);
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
  assert.match(withdrawn.reason, /withdrawn-during-export:status-withdrawn/);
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

  // 重核后以第二次快照为准：只导出编辑后的公开作品与仅文件变化的作品，撤回/删除/新增中作品不进入载荷。
  const demos = jsonl(path.join(env.extractedDir, 'data', 'demos.jsonl'));
  assert.deepEqual(demos.map((row) => row.id), [1, 22]);
  assert.equal(demos[0].title, '编辑后的标题');
  assert.equal(demos[0].description, 'changed-during-export');
  assert.equal(demos[1].title, '只改文件不改数据行');
  assert.deepEqual(jsonl(path.join(env.extractedDir, 'data', 'users.jsonl')), [
    { id: 1, nickname: 'alice' },
    { id: 2, nickname: 'bob' },
  ]);
  assert.deepEqual(jsonl(path.join(env.extractedDir, 'data', 'models.jsonl')).map((r) => r.id), [1]);
  assert.deepEqual(jsonl(path.join(env.extractedDir, 'data', 'demo_models.jsonl')).map((r) => r.demo_id), [1]);
  assert.deepEqual(jsonl(path.join(env.extractedDir, 'data', 'tags.jsonl')).map((r) => r.id), [1]);
  assert.deepEqual(jsonl(path.join(env.extractedDir, 'data', 'tasks.jsonl')).map((r) => r.id), [1]);
  assert.deepEqual(jsonl(path.join(env.extractedDir, 'data', 'demo_stats.jsonl')), [
    { demo_id: 1, views: 120, downloads: 8 },
    { demo_id: 22, views: 10, downloads: 2 },
  ]);

  const filePaths = manifest.files.entries.map((item) => item.path);
  assert.deepEqual(filePaths, [
    'demos/files-target/files/index.html',
    'demos/files-target/files/new.txt',
    'demos/public-web/files/assets/app.js',
    'demos/public-web/files/assets/pixel.png',
    'demos/public-web/files/assets/style.css',
    'demos/public-web/files/data/info.json',
    'demos/public-web/files/index.html',
    'demos/public-web/files/new.txt',
    'media/covers/public-web.webp',
    'media/thumbs/public-web.webp',
  ]);
  assert.equal(
    await fs.readFile(path.join(env.extractedDir, 'files', 'demos/files-target/files/index.html'), 'utf8'),
    'FILES_TARGET_V2_LONGER',
  );
  assert.equal(
    fsSync.existsSync(path.join(env.extractedDir, 'files', 'demos/files-target/files/temp-delete.txt')),
    false,
  );
  const infoEntry = manifest.files.entries.find(
    (item) => item.path === 'demos/public-web/files/data/info.json',
  );
  const infoContent = '{"ok":true,"changed":"CHANGED_AFTER_FIRST_PASS"}';
  assert.equal(infoEntry.sha256, sha256Text(infoContent));
  assert.equal(
    await fs.readFile(path.join(env.extractedDir, 'files', 'demos/public-web/files/data/info.json'), 'utf8'),
    infoContent,
  );
  assert.equal(
    await fs.readFile(path.join(env.extractedDir, 'files', 'demos/public-web/files/new.txt'), 'utf8'),
    'NEW_FILE_AFTER_FIRST_PASS',
  );
  assert.equal(fsSync.existsSync(path.join(env.extractedDir, 'files', 'demos/public-web/files/temp-delete.txt')), false);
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
  assert.equal(
    fsSync.existsSync(path.join(env.extractedDir, 'files', 'demos/public-web/files/flapping.txt')),
    false,
  );
  assert.equal(manifest.summary.files.count, 11);
  assert.equal(manifest.summary.files.bytes, 397 + 'v2-stable-longer'.length);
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
  const publicText = listFilesRecursive(path.join(env.extractedDir, 'files'))
    .map((rel) => fsSync.readFileSync(path.join(env.extractedDir, 'files', ...rel.split('/')), 'utf8'))
    .join('\n');
  assert.ok(!publicText.includes(SENTINELS.outside));
  const quarantineText = listFilesRecursive(path.join(env.extractedDir, 'quarantine'))
    .map((rel) => fsSync.readFileSync(path.join(env.extractedDir, 'quarantine', ...rel.split('/')), 'utf8'))
    .join('\n');
  assert.ok(!quarantineText.includes(SENTINELS.outside));
});

test('输出/临时目录不得位于旧站或公开目录，已存在批次包不覆盖', async (t) => {
  const env = await setupSite(t);
  const baseArgs = {
    sqlitePath: env.site.sqlitePath,
    worksRoot: env.site.worksRoot,
    tempRoot: env.tempRoot,
    batch: 'batch-guard-001',
    key: env.key,
  };
  const insideWorks = path.join(env.site.worksRoot, 'demos', 'export-out');
  await assert.rejects(
    runExport({ ...baseArgs, outDir: insideWorks }),
    /不能位于旧站存储目录内/,
  );
  assert.equal(fsSync.existsSync(insideWorks), false);
  await assert.rejects(
    runExport({ ...baseArgs, outDir: path.join(env.site.rootDir, 'out') }),
    /不能位于旧站数据库目录内/,
  );
  await assert.rejects(
    runExport({ ...baseArgs, outDir: path.join(env.base, 'web', 'dist', 'out') }),
    /不能位于仓库\/公开静态目录/,
  );
  await assert.rejects(
    runExport({ ...baseArgs, outDir: env.outDir, tempRoot: path.join(env.site.worksRoot, 'tmp') }),
    /临时工作区不能位于旧站目录内/,
  );
  await assert.rejects(runExport({ ...baseArgs, outDir: env.outDir, batch: '../evil' }), /批次名非法/);
  await assert.rejects(
    runExport({ ...baseArgs, outDir: env.outDir, key: Buffer.alloc(16) }),
    /32 字节密钥/,
  );
  assert.deepEqual(await fs.readdir(env.tempRoot).catch(() => []), []);

  const first = await runExport({ ...baseArgs, outDir: env.outDir });
  assert.equal(first.status, 'exported');
  const bundleBefore = hashFileSync(path.join(first.packageDir, 'bundle.json'));
  await assert.rejects(
    runExport({ ...baseArgs, outDir: env.outDir }),
    /批次包已存在，拒绝覆盖/,
  );
  assert.equal(hashFileSync(path.join(first.packageDir, 'bundle.json')), bundleBefore);
  assert.deepEqual(await fs.readdir(env.tempRoot), []);
});
