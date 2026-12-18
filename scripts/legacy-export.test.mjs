import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { cli } from './legacy-export.mjs';
import { extractPackage } from './legacy-export/bundle.mjs';
import { runExport } from './legacy-export/export.mjs';
import {
  SENTINELS,
  createSyntheticLegacySite,
  hashFileSync,
  listFilesRecursive,
} from './legacy-export/test-fixture.mjs';

async function setupSite(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'legx-test-'));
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
    equipment: path.join(base, 'extracted'),
  };
}

async function exportAndExtract(env, extra = {}) {
  const result = await runExport({
    sqlitePath: env.site.sqlitePath,
    worksRoot: env.site.worksRoot,
    outDir: env.outDir,
    tempRoot: env.tempRoot,
    batch: 'batch-test-001',
    key: env.key,
    ...extra,
  });
  const extracted = await extractPackage({
    packageDir: result.packageDir,
    key: env.key,
    destDir: env.equipment,
  });
  const manifest = JSON.parse(await fs.readFile(path.join(env.equipment, 'manifest.json'), 'utf8'));
  return { result, extracted, manifest };
}

function jsonl(file) {
  const text = fsSync.readFileSync(file, 'utf8').trim();
  return text ? text.split('\n').map((line) => JSON.parse(line)) : [];
}

test('只读快照包含 WAL 已提交记录，记录源时间与清单并清理临时数据', async (t) => {
  const env = await setupSite(t);
  const { site, base, tempRoot } = env;
  const wal = `${site.sqlitePath}-wal`;
  assert.ok(fsSync.statSync(wal).size > 0, 'WAL 中必须有未 checkpoint 的已提交记录');
  // 只拷贝主库文件时看不到任何表，证明业务行确实只在 WAL 里。
  const mainOnly = path.join(base, 'main-only.sqlite');
  await fs.copyFile(site.sqlitePath, mainOnly);
  const mainDb = new DatabaseSync(mainOnly, { readOnly: true });
  assert.equal(
    mainDb.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table'").get().n,
    0,
  );
  mainDb.close();

  const mainHashBefore = hashFileSync(site.sqlitePath);
  const walHashBefore = hashFileSync(wal);
  const siteFilesBefore = listFilesRecursive(path.join(base, 'site'));
  const storageFilesBefore = Object.fromEntries(
    listFilesRecursive(site.worksRoot).map((rel) => [
      rel,
      hashFileSync(path.join(site.worksRoot, ...rel.split('/'))),
    ]),
  );

  const { result, manifest } = await exportAndExtract(env);
  assert.equal(result.status, 'exported');
  assert.deepEqual(result.report.cleanup, {
    artifacts: ['snapshot-1.sqlite', 'staged/', 'snapshot-2.sqlite'],
    removed: true,
    verifiedEmpty: true,
    errors: [],
  });
  assert.deepEqual(await fs.readdir(tempRoot), [], '临时工作区必须清空');

  // 源库、WAL 与整个旧站文件树均未被修改，旧站目录没有多出任何文件。
  assert.equal(hashFileSync(site.sqlitePath), mainHashBefore);
  assert.equal(hashFileSync(wal), walHashBefore);
  assert.deepEqual(listFilesRecursive(path.join(base, 'site')), siteFilesBefore);
  for (const [rel, digest] of Object.entries(storageFilesBefore)) {
    assert.equal(hashFileSync(path.join(site.worksRoot, ...rel.split('/'))), digest, rel);
  }

  // 源时间与快照信息。
  assert.equal(manifest.source.journalMode, 'wal');
  assert.equal(manifest.source.walPresent, true);
  assert.ok(manifest.source.walSizeAtCapture > 0);
  assert.match(manifest.source.capturedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.ok(manifest.source.first.sha256);
  assert.ok(manifest.source.second.sha256);
  assert.ok(manifest.source.first.capturedAt <= manifest.source.second.capturedAt);

  // 允许字段与公开范围：只包含 public-web / public-zip，WAL 中已提交行可见。
  const demos = jsonl(path.join(env.equipment, 'data', 'demos.jsonl'));
  assert.deepEqual(demos.map((row) => row.id), [1, 2]);
  assert.deepEqual(Object.keys(demos[0]).sort(), [
    'author_id',
    'channel',
    'cover_path',
    'created_at',
    'deleted_at',
    'demo_type',
    'description',
    'entry_file',
    'id',
    'published_at',
    'slug',
    'status',
    'thumbnail_path',
    'title',
    'updated_at',
  ]);
  const stats = jsonl(path.join(env.equipment, 'data', 'demo_stats.jsonl'));
  assert.deepEqual(stats, [
    { demo_id: 1, views: 120, downloads: 8 },
    { demo_id: 2, views: 50, downloads: 3 },
  ]);
  const prompts = jsonl(path.join(env.equipment, 'data', 'prompts.jsonl'));
  assert.deepEqual(prompts, [{ id: 1, demo_id: 1, content: SENTINELS.publicPrompt }]);
  const users = jsonl(path.join(env.equipment, 'data', 'users.jsonl'));
  assert.deepEqual(users, [
    { id: 1, nickname: 'alice' },
    { id: 2, nickname: 'bob' },
  ]);
  const models = jsonl(path.join(env.equipment, 'data', 'models.jsonl'));
  assert.deepEqual(models.map((row) => row.id), [1, 2]);
  assert.deepEqual(Object.keys(models[0]).sort(), ['id', 'name', 'slug', 'vendor', 'verified']);
  assert.deepEqual(jsonl(path.join(env.equipment, 'data', 'model_aliases.jsonl')).map((r) => r.id), [1, 2]);
  assert.deepEqual(jsonl(path.join(env.equipment, 'data', 'tags.jsonl')).map((r) => r.id), [1, 2]);
  assert.deepEqual(jsonl(path.join(env.equipment, 'data', 'tasks.jsonl')).map((r) => r.id), [1, 2]);
  assert.deepEqual(jsonl(path.join(env.equipment, 'data', 'demo_models.jsonl')).map((r) => r.demo_id), [1, 2]);

  // 排除表只记录表名与原因，不读内容。
  const excluded = Object.fromEntries(manifest.allowlist.excludedTables.map((item) => [item.table, item.reason]));
  assert.equal(excluded.session_logs, 'session-trail');
  assert.equal(excluded.demo_views, 'private-activity');
  assert.equal(excluded.notifications, 'private-data');
  assert.equal(excluded.site_settings, 'sensitive-config');

  // 只导出公开作品所需文件 + 已引用封面/缩略图；不含任何排除目录或未引用媒体。
  const filePaths = manifest.files.entries.map((entry) => entry.path);
  assert.deepEqual(filePaths, [
    'demos/public-web/files/assets/app.js',
    'demos/public-web/files/assets/pixel.png',
    'demos/public-web/files/assets/style.css',
    'demos/public-web/files/data/info.json',
    'demos/public-web/files/index.html',
    'demos/public-zip/files/game/index.html',
    'demos/public-zip/files/game/level.js',
    'media/covers/public-web.webp',
    'media/covers/public-zip.png',
    'media/thumbs/public-web.webp',
  ]);
  assert.equal(manifest.files.count, 10);
  assert.equal(manifest.files.bytes, manifest.files.entries.reduce((sum, item) => sum + item.size, 0));
  const extractedFiles = listFilesRecursive(path.join(env.equipment, 'files'));
  assert.deepEqual(extractedFiles, filePaths.map((item) => item));
  for (const entry of manifest.files.entries) {
    const full = path.join(env.equipment, 'files', ...entry.path.split('/'));
    assert.equal(hashFileSync(full), entry.sha256, entry.path);
  }
  for (const entry of manifest.files.entries) {
    assert.equal(entry.archivePath, `files/${entry.path}`);
  }
  const publicPayloadText = extractedFiles
    .map((rel) => fsSync.readFileSync(path.join(env.equipment, 'files', ...rel.split('/')), 'utf8'))
    .join('\n');
  for (const forbidden of [
    SENTINELS.pending,
    SENTINELS.astra,
    SENTINELS.rejected,
    SENTINELS.withdrawn,
    SENTINELS.missingEntry,
    SENTINELS.escapeEntry,
    SENTINELS.excludedSession,
    SENTINELS.excludedDownload,
    SENTINELS.excludedBackup,
    SENTINELS.excludedTmp,
    SENTINELS.unreferencedMedia,
    SENTINELS.suspiciousLog,
    SENTINELS.executable,
    SENTINELS.suspiciousEnv,
    SENTINELS.outside,
  ]) {
    assert.ok(!publicPayloadText.includes(forbidden), `公开载荷不应包含 ${forbidden}`);
  }

  // 疑似项：日志、可执行文件、敏感配置、越界引用，以及入口缺失/越界的工作。
  const quarantineByPath = new Map(manifest.quarantine.entries.map((item) => [item.path, item]));
  assert.equal(quarantineByPath.get('demos/public-web/files/notes.log').kind, 'log');
  assert.equal(quarantineByPath.get('demos/public-web/files/tool.exe').kind, 'executable');
  assert.equal(quarantineByPath.get('demos/public-web/files/.env').kind, 'sensitive-config');
  assert.equal(quarantineByPath.get('demos/public-web/files/escape.html').kind, 'out-of-bounds');
  assert.equal(quarantineByPath.get('demos/public-web/files/escape.html').reason, 'out-of-bounds-reference');
  assert.match(quarantineByPath.get('demos/public-web/files/escape.html').detail, /outside\.txt/);
  assert.equal(quarantineByPath.get('demos/missing-entry').reason, 'missing-entry');
  assert.equal(quarantineByPath.get('demos/escape-entry').reason, 'out-of-bounds-entry');
  assert.equal(quarantineByPath.get('demos/missing-entry/files/index.html').kind, 'work-quarantined');
  assert.equal(quarantineByPath.get('demos/missing-entry/files/index.html').blob !== null, true);
  const blobFiles = listFilesRecursive(path.join(env.equipment, 'quarantine', 'blobs'));
  assert.equal(blobFiles.length, manifest.quarantine.blobCount);
  assert.equal(blobFiles.length, 5);
  const blobText = blobFiles
    .map((rel) => fsSync.readFileSync(path.join(env.equipment, 'quarantine', 'blobs', rel), 'utf8'))
    .join('\n');
  assert.ok(blobText.includes(SENTINELS.suspiciousLog));
  assert.ok(blobText.includes(SENTINELS.executable));
  assert.ok(blobText.includes(SENTINELS.suspiciousEnv));
  assert.ok(!blobText.includes(SENTINELS.outside), '越界引用的目标文件本身不能被复制');
  assert.equal(manifest.quarantine.count, 7);
  assert.equal(manifest.quarantine.blobCount, 5);

  // 跳过原因与排除对象逐项可追溯，每个候选作品有唯一结果。
  assert.equal(manifest.summary.candidateWorks, 4);
  assert.equal(manifest.summary.exportedWorks, 2);
  assert.equal(manifest.summary.quarantinedWorks, 2);
  assert.equal(manifest.summary.excludedDemos, 4);
  for (const reason of ['temp-download', 'backup', 'session-trail', 'unrelated', 'status-pending', 'non-main-channel', 'status-rejected', 'status-withdrawn']) {
    assert.ok(manifest.skipped.byReason[reason] >= 1, `缺少跳过原因 ${reason}`);
  }
  assert.deepEqual(
    manifest.skipped.demos.map((item) => [item.id, item.reason]),
    [
      [3, 'status-pending'],
      [4, 'non-main-channel'],
      [5, 'status-rejected'],
      [6, 'status-withdrawn'],
    ],
  );
  assert.ok(manifest.skipped.filesystem.some((item) => item.path === 'downloads' && item.reason === 'temp-download'));
  assert.ok(manifest.skipped.filesystem.some((item) => item.path === 'demos/public-web/sessions' && item.reason === 'session-trail'));
  assert.ok(manifest.skipped.filesystem.some((item) => item.path === 'demos/public-web/files/omit.tmp' && item.reason === 'temp-download'));

  // 敏感字段/私有数据绝不会出现在公开数据和清单/批包外层元数据里。
  const allExtractedText = listFilesRecursive(env.equipment)
    .map((rel) => fsSync.readFileSync(path.join(env.equipment, ...rel.split('/')), 'utf8'))
    .join('\n');
  for (const secret of [
    SENTINELS.userEmail,
    SENTINELS.passwordHash,
    SENTINELS.sessionToken,
    SENTINELS.userIp,
    SENTINELS.internalNote,
    SENTINELS.demosPrompt,
    SENTINELS.privatePrompt,
    'PRIVATE_PROMPT_ON_PUBLIC_DEMO',
    SENTINELS.sessionLog,
    SENTINELS.viewIp,
    SENTINELS.notification,
    SENTINELS.settingsSecret,
    'MODEL_COST_SECRET',
  ]) {
    assert.ok(!allExtractedText.includes(secret), `解包内容不应包含敏感值 ${secret}`);
  }
  const bundleText = await fs.readFile(path.join(result.packageDir, 'bundle.json'), 'utf8');
  assert.ok(!bundleText.includes('public-web'));
  assert.ok(!bundleText.includes(SENTINELS.userEmail));
  const bundle = JSON.parse(bundleText);
  assert.equal(bundle.format, 'legacy-export-bundle/v1');
  assert.equal(bundle.keyId.length, 16);
  assert.equal(bundle.chunkSize, 256 * 1024);
  assert.equal(bundle.plaintextBytes, bundle.chunks.reduce((sum, item) => sum + item.plaintextBytes, 0));
  assert.equal(bundle.plaintextSha256.length, 64);
  assert.equal(bundle.report.cleanup.removed, true);
  assert.equal(bundle.report.summary.files.count, 10);
  assert.equal(bundle.report.summary.quarantine.count, 7);
  assert.equal(bundle.report.summary.skipped.byReason['temp-download'] >= 1, true);
});

test('只读盘点模式不生成批次包，仍记录源时间、文件数量与清理结果', async (t) => {
  const env = await setupSite(t);
  const mainHashBefore = hashFileSync(env.site.sqlitePath);
  const result = await runExport({
    sqlitePath: env.site.sqlitePath,
    worksRoot: env.site.worksRoot,
    tempRoot: env.tempRoot,
    batch: 'inventory-001',
    inventoryOnly: true,
  });
  assert.equal(result.status, 'inventory');
  await assert.rejects(fs.stat(env.outDir));
  assert.equal(result.report.cleanup.removed, true);
  assert.equal(result.report.cleanup.verifiedEmpty, true);
  assert.deepEqual(await fs.readdir(env.tempRoot), []);
  assert.equal(result.manifest.source.second, null);
  assert.equal(result.manifest.source.journalMode, 'wal');
  assert.match(result.manifest.source.capturedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(result.manifest.summary.exportedWorks, 2);
  assert.equal(result.manifest.summary.files.count, 10);
  assert.equal(result.manifest.summary.files.bytes, 397);
  assert.equal(result.manifest.summary.quarantine.count, 7);
  assert.equal(hashFileSync(env.site.sqlitePath), mainHashBefore);
});

test('魔数嗅探与私钥内容识别：伪装扩展名同样隔离', async (t) => {
  const env = await setupSite(t);
  env.site.writeStorage(
    'demos/public-web/files/key-notes.txt',
    '-----BEGIN PRIVATE KEY-----\nSECRET_KEY_BODY\n-----END PRIVATE KEY-----\n',
  );
  env.site.writeStorage('demos/public-web/files/disguised.png', `MZ${SENTINELS.executable}`);
  const { manifest } = await exportAndExtract(env);
  const byPath = new Map(manifest.quarantine.entries.map((item) => [item.path, item]));
  assert.equal(byPath.get('demos/public-web/files/key-notes.txt').kind, 'sensitive-config');
  assert.equal(byPath.get('demos/public-web/files/disguised.png').kind, 'executable');
  assert.ok(!manifest.files.entries.some((item) => item.path.includes('key-notes.txt')));
  assert.ok(!manifest.files.entries.some((item) => item.path.includes('disguised.png')));
  const extractedPublic = listFilesRecursive(path.join(env.equipment, 'files'));
  assert.ok(!extractedPublic.includes('demos/public-web/files/key-notes.txt'));
  assert.ok(!extractedPublic.includes('demos/public-web/files/disguised.png'));
});

test('CLI inventory/export 参数接线与密钥文件加载可用', async (t) => {
  const env = await setupSite(t);
  const run = async (argv) => {
    let out = '';
    let err = '';
    const code = await cli(
      argv,
      { write: (text) => (out += text) },
      { write: (text) => (err += text) },
    );
    return { code, out, err };
  };
  const help = await run(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.out, /inventory/);
  assert.match(help.out, /export/);
  assert.equal((await run(['export'])).code, 1);

  const inventory = await run([
    'inventory',
    '--sqlite',
    env.site.sqlitePath,
    '--works',
    env.site.worksRoot,
    '--batch',
    'cli-inventory',
    '--temp-dir',
    env.tempRoot,
  ]);
  assert.equal(inventory.code, 0, inventory.err);
  assert.equal(inventory.err, '');
  const inventoryJson = JSON.parse(inventory.out);
  assert.equal(inventoryJson.status, 'inventory');
  assert.equal(inventoryJson.summary.exportedWorks, 2);
  assert.equal(inventoryJson.summary.files.count, 10);
  assert.equal(inventoryJson.cleanup.removed, true);

  const keyFile = path.join(env.base, 'export.key');
  await fs.writeFile(keyFile, env.key);
  const exported = await run([
    'export',
    '--sqlite',
    env.site.sqlitePath,
    '--works',
    env.site.worksRoot,
    '--batch',
    'cli-export',
    '--out',
    env.outDir,
    '--key-file',
    keyFile,
    '--temp-dir',
    env.tempRoot,
  ]);
  assert.equal(exported.code, 0, exported.err);
  const exportedJson = JSON.parse(exported.out);
  assert.equal(exportedJson.status, 'exported');
  assert.equal(exportedJson.packageDir, path.join(env.outDir, 'cli-export'));
  assert.equal(exportedJson.cleanup.verifiedEmpty, true);
  assert.deepEqual(await fs.readdir(env.tempRoot), []);
});
