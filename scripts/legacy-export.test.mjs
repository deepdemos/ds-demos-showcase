import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { cli } from './legacy-export.mjs';
import { extractPackage } from './legacy-export/bundle.mjs';
import { runExport } from './legacy-export/export.mjs';
import { findOutOfBoundsReferences } from './legacy-export/file-rules.mjs';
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

function readExtracted(env, rel) {
  return fsSync.readFileSync(path.join(env.equipment, ...rel.split('/')), 'utf8');
}

const ALLOWED_FILES = [
  'demos/public-web/files/assets/app.js',
  'demos/public-web/files/assets/pixel.png',
  'demos/public-web/files/assets/style.css',
  'demos/public-web/files/data/info.json',
  'demos/public-web/files/index.html',
  'demos/public-zip/files/index.html',
  'demos/public-zip/files/level.js',
  'demos/raw-zip/files/data/notes.json',
  'demos/raw-zip/files/pkg/content.txt',
  'media/covers/public-image.png',
  'media/covers/public-link.webp',
  'media/covers/public-web-thumb.webp',
  'media/covers/public-web.webp',
  'media/covers/public-zip.png',
];

const FORBIDDEN_PUBLIC = [
  SENTINELS.passwordHash,
  SENTINELS.userBio,
  SENTINELS.avatarUrl,
  SENTINELS.internalContentHash,
  SENTINELS.idempotencyKey,
  SENTINELS.modelDescription,
  SENTINELS.privatePrompt,
  SENTINELS.pendingPrompt,
  SENTINELS.orphanPrompt,
  SENTINELS.rejectedPrompt,
  SENTINELS.sessionLog,
  SENTINELS.timeline,
  SENTINELS.viewSentinel,
  SENTINELS.ratingSentinel,
  SENTINELS.notification,
  SENTINELS.settingsSecret,
  SENTINELS.tagKeyDescription,
  SENTINELS.pending,
  SENTINELS.astra,
  SENTINELS.rejected,
  SENTINELS.excludedSession,
  SENTINELS.excludedDownload,
  SENTINELS.excludedBackup,
  SENTINELS.excludedTmp,
  SENTINELS.unreferencedMedia,
  SENTINELS.outside,
];

test('只读快照包含 WAL 已提交记录，按旧栈 schema 导出允许字段/文件/隔离项并清理临时数据', async (t) => {
  const env = await setupSite(t);
  const { site, base, tempRoot } = env;
  const wal = `${site.sqlitePath}-wal`;
  assert.ok(fsSync.statSync(wal).size > 0, 'WAL 中必须有未 checkpoint 的已提交记录');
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

  // 旧栈 demos 白名单字段 + 公开范围（approved 且 sites 含 deep；Astra 独占/待审/驳回排除）。
  const demos = jsonl(path.join(env.equipment, 'data', 'demos.jsonl'));
  assert.deepEqual(demos.map((row) => row.id), [1, 2, 3, 7, 8]);
  assert.deepEqual(Object.keys(demos[0]).sort(), [
    'author_id',
    'cover_thumb_url',
    'cover_url',
    'created_at',
    'demo_type',
    'description',
    'download_count',
    'external_url',
    'gen_minutes',
    'gen_rounds',
    'guest_name',
    'id',
    'model_hint',
    'prompt',
    'prompt_id',
    'single_file',
    'sites',
    'slug',
    'status',
    'title',
    'updated_at',
    'video_url',
    'view_count',
  ]);
  assert.equal(demos[0].view_count, 120);
  assert.equal(demos[0].download_count, 8);
  assert.equal(demos[0].cover_url, '/media/covers/public-web.webp');
  assert.equal(demos[0].cover_thumb_url, '/media/covers/public-web-thumb.webp');
  assert.equal(demos[0].prompt, SENTINELS.publicPrompt);
  assert.equal(demos[0].prompt_id, 1);
  assert.equal(demos[0].video_url, SENTINELS.videoUrlWeb);
  assert.equal(demos[0].model_hint, SENTINELS.modelHintWeb);
  assert.equal(demos[0].gen_rounds, 3);
  assert.equal(demos[0].gen_minutes, 12);
  assert.equal(demos[1].sites, 'deep,astra');
  assert.equal(demos[1].prompt, SENTINELS.publicPromptZip);
  assert.equal(demos[1].video_url, SENTINELS.videoUrlZip);
  assert.equal(demos[1].model_hint, SENTINELS.modelHintZip);
  assert.equal(demos[1].gen_rounds, 2);
  assert.equal(demos[1].gen_minutes, 6);
  // F2：四项字段同时进入 allowlist 声明表与清单表结构，导出值经加密/解包后原样保留。
  const allowlistDemos = manifest.allowlist.tables.find((item) => item.name === 'demos');
  const manifestDemos = manifest.tables.find((item) => item.name === 'demos');
  for (const field of ['video_url', 'model_hint', 'gen_rounds', 'gen_minutes']) {
    assert.ok(allowlistDemos.columns.includes(field), `allowlist 缺 ${field}`);
    assert.ok(manifestDemos.columns.includes(field), `manifest 表结构缺 ${field}`);
  }
  assert.equal(demos[2].demo_type, 'link');
  assert.equal(demos[2].external_url, 'https://example.com/demo-link');
  assert.equal(demos[2].cover_url, '/media/covers/public-link.webp');
  assert.equal(demos[3].demo_type, 'image');
  assert.equal(demos[3].cover_url, '/media/covers/public-image.png');
  assert.equal(demos[3].cover_thumb_url, '/media/covers/public-image-missing-thumb.webp');
  assert.equal(demos[4].demo_type, 'zip');
  assert.equal(demos[4].external_url, null);
  const demosText = fsSync.readFileSync(path.join(env.equipment, 'data', 'demos.jsonl'), 'utf8');
  assert.ok(!demosText.includes(SENTINELS.idempotencyKey));
  assert.ok(!demosText.includes(SENTINELS.internalContentHash));

  // 提示词按公开作品的 prompt_id 过滤，不读未引用/私有提示词。
  const prompts = jsonl(path.join(env.equipment, 'data', 'prompts.jsonl'));
  assert.deepEqual(prompts.map((row) => [row.id, row.content]), [
    [1, SENTINELS.publicPrompt],
    [2, SENTINELS.publicLinkPrompt],
  ]);
  assert.deepEqual(Object.keys(prompts[0]).sort(), ['content', 'content_hash', 'created_at', 'id']);

  assert.deepEqual(jsonl(path.join(env.equipment, 'data', 'users.jsonl')), [
    { id: 1, username: 'alice', display_name: 'Alice 公开' },
    { id: 2, username: 'bob', display_name: 'Bob 公开' },
  ]);
  const models = jsonl(path.join(env.equipment, 'data', 'models.jsonl'));
  assert.deepEqual(models.map((row) => row.id), [1, 2]);
  assert.deepEqual(Object.keys(models[0]).sort(), [
    'id',
    'merged_into_id',
    'name',
    'resolution',
    'slug',
    'status',
    'vendor',
  ]);
  assert.deepEqual(jsonl(path.join(env.equipment, 'data', 'model_aliases.jsonl')), [
    { alias: 'dsv4', model_id: 1 },
    { alias: 'other-alias', model_id: 2 },
  ]);
  assert.deepEqual(jsonl(path.join(env.equipment, 'data', 'tags.jsonl')), [
    { id: 1, key: 'genre', value: 'game' },
    { id: 2, key: 'subject', value: 'art' },
  ]);
  assert.deepEqual(jsonl(path.join(env.equipment, 'data', 'tasks.jsonl')).map((r) => r.id), [1, 2]);
  assert.equal(fsSync.existsSync(path.join(env.equipment, 'data', 'demo_stats.jsonl')), false);
  assert.ok(!manifest.allowlist.tables.some((item) => item.name === 'demo_stats'));
  assert.equal(manifest.allowlist.excludedTables.find((item) => item.table === 'session_logs').reason, 'session-trail');
  assert.equal(manifest.allowlist.excludedTables.find((item) => item.table === 'demo_views').reason, 'private-activity');
  assert.equal(manifest.allowlist.excludedTables.find((item) => item.table === 'notifications').reason, 'private-data');
  assert.equal(manifest.allowlist.excludedTables.find((item) => item.table === 'settings').reason, 'sensitive-config');
  assert.equal(manifest.allowlist.excludedTables.find((item) => item.table === 'tag_keys').reason, 'not-in-export-scope');

  // 文件：公开作品所需文件 + 引用到的旧栈 cover_url/cover_thumb_url；不复制整卷。
  const filePaths = manifest.files.entries.map((entry) => entry.path);
  assert.deepEqual([...filePaths].sort(), ALLOWED_FILES);
  assert.equal(manifest.files.count, 14);
  assert.equal(manifest.files.bytes, manifest.files.entries.reduce((sum, item) => sum + item.size, 0));
  assert.deepEqual(listFilesRecursive(path.join(env.equipment, 'files')), filePaths);
  for (const entry of manifest.files.entries) {
    assert.equal(hashFileSync(path.join(env.equipment, 'files', ...entry.path.split('/'))), entry.sha256, entry.path);
    assert.equal(entry.archivePath, `files/${entry.path}`);
  }
  assert.ok(filePaths.some((item) => item === 'media/covers/public-link.webp'));
  // F7：无根 index 的任意 zip 全部文件进入公开载荷；F8：image 无 files/ 目录，仅封面进入载荷并记录缺失缩略图。
  assert.equal(readExtracted(env, 'files/demos/raw-zip/files/pkg/content.txt'), 'ZIP_ARBITRARY_CONTENT');
  assert.equal(readExtracted(env, 'files/demos/raw-zip/files/data/notes.json'), '{"zip":true}');
  assert.equal(readExtracted(env, 'files/media/covers/public-image.png'), 'COVER_IMAGE_OK');
  assert.ok(!fsSync.existsSync(path.join(env.site.worksRoot, 'demos/public-image')));
  assert.equal(manifest.summary.missingFiles, 1);
  assert.deepEqual(manifest.missingFiles, [
    {
      path: 'media/covers/public-image-missing-thumb.webp',
      role: 'thumbnail',
      reason: 'missing-thumbnail',
      workId: 7,
      slug: 'public-image',
    },
  ]);

  // 隔离项：日志、可执行、敏感配置、越界引用、入口缺失工作、非法 slug 候选。
  const quarantineByPath = new Map(manifest.quarantine.entries.map((item) => [item.path, item]));
  assert.equal(quarantineByPath.get('demos/public-web/files/notes.log').kind, 'log');
  assert.equal(quarantineByPath.get('demos/public-web/files/tool.exe').kind, 'executable');
  assert.equal(quarantineByPath.get('demos/public-web/files/.env').kind, 'sensitive-config');
  assert.equal(quarantineByPath.get('demos/public-web/files/escape.html').kind, 'out-of-bounds');
  assert.equal(quarantineByPath.get('demos/public-web/files/escape.html').reason, 'out-of-bounds-reference');
  assert.match(quarantineByPath.get('demos/public-web/files/escape.html').detail, /outside\.txt/);
  assert.equal(quarantineByPath.get('demos/missing-entry').reason, 'missing-entry');
  assert.equal(quarantineByPath.get('demos/missing-entry/files/other.html').kind, 'work-quarantined');
  assert.ok(quarantineByPath.get('demos/missing-entry/files/other.html').blob);
  const invalid = manifest.quarantine.entries.find((item) => item.reason === 'invalid-slug');
  assert.ok(invalid);
  assert.equal(invalid.kind, 'work');
  assert.match(invalid.detail, /\.\.\/escape/);
  assert.equal(manifest.quarantine.count, 7);
  assert.equal(manifest.quarantine.blobCount, 5);
  const blobFiles = listFilesRecursive(path.join(env.equipment, 'quarantine', 'blobs'));
  assert.equal(blobFiles.length, 5);
  const blobText = blobFiles
    .map((rel) => fsSync.readFileSync(path.join(env.equipment, 'quarantine', 'blobs', rel), 'utf8'))
    .join('\n');
  assert.ok(blobText.includes(SENTINELS.suspiciousLog));
  assert.ok(blobText.includes(SENTINELS.executable));
  assert.ok(blobText.includes(SENTINELS.suspiciousEnv));
  assert.ok(blobText.includes(SENTINELS.missingEntry));
  assert.ok(!blobText.includes(SENTINELS.outside), '越界引用的目标文件本身不能被复制');

  // 跳过原因与每个候选作品唯一结果。
  assert.equal(manifest.summary.candidateWorks, 7);
  assert.equal(manifest.summary.exportedWorks, 5);
  assert.equal(manifest.summary.quarantinedWorks, 2);
  assert.equal(manifest.summary.excludedDemos, 3);
  for (const reason of ['temp-download', 'backup', 'session-trail', 'unrelated', 'status-pending', 'non-main-channel', 'status-rejected']) {
    assert.ok(manifest.skipped.byReason[reason] >= 1, `缺少跳过原因 ${reason}`);
  }
  assert.deepEqual(manifest.skipped.demos.map((item) => [item.id, item.reason]), [
    [4, 'status-pending'],
    [5, 'non-main-channel'],
    [6, 'status-rejected'],
  ]);
  assert.ok(manifest.skipped.filesystem.some((item) => item.path === 'downloads' && item.reason === 'temp-download'));
  assert.ok(manifest.skipped.filesystem.some((item) => item.path === 'demos/public-web/sessions' && item.reason === 'session-trail'));

  // 公开载荷与清单/批包外层元数据不含任何敏感或排除项哨兵。
  const allExtractedText = listFilesRecursive(env.equipment)
    .map((rel) => fsSync.readFileSync(path.join(env.equipment, ...rel.split('/')), 'utf8'))
    .join('\n');
  for (const secret of FORBIDDEN_PUBLIC) {
    assert.ok(!allExtractedText.includes(secret), `解包内容不应包含 ${secret}`);
  }
  const bundleText = await fs.readFile(path.join(result.packageDir, 'bundle.json'), 'utf8');
  assert.ok(!bundleText.includes('public-web'));
  assert.ok(!bundleText.includes(SENTINELS.passwordHash));
  const bundle = JSON.parse(bundleText);
  assert.equal(bundle.format, 'legacy-export-bundle/v1');
  assert.equal(bundle.chunkSize, 256 * 1024);
  assert.equal(bundle.report.cleanup.removed, true);
  assert.equal(bundle.report.summary.files.count, 14);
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
  assert.equal(result.manifest.summary.exportedWorks, 5);
  assert.equal(result.manifest.summary.files.count, 14);
  assert.equal(
    result.manifest.summary.files.bytes,
    result.manifest.files.entries.reduce((sum, item) => sum + item.size, 0),
  );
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
});

test('>2 MiB 文本与 .vue/.ts/.yaml 流式扫描越界引用，大文本安全文件正常导出', async (t) => {
  const env = await setupSite(t);
  const largeEscape = `${'a'.repeat(2 * 1024 * 1024 + 128)}<img src="../../../outside.txt"> file:///etc/passwd`;
  const largeSafe = `${'b'.repeat(2 * 1024 * 1024 + 64)}<a href="level.js">ok</a> https://example.com/x`;
  env.site.writeStorage('demos/public-web/files/large-escape.html', largeEscape);
  env.site.writeStorage('demos/public-zip/files/large-safe.html', largeSafe);
  env.site.writeStorage('demos/public-web/files/App.vue', '<template><img src="../../../../outside.txt"></template>');
  env.site.writeStorage('demos/public-web/files/main.ts', "const r = fetch('../../../outside.txt');");
  env.site.writeStorage('demos/public-web/files/config.yaml', 'path: "../../../outside.txt"');
  // F9：URI 编码越界引用小文本命中，且 src=" 前缀落在 64 KiB 块末尾、编码值在下一块时仍命中。
  const encodedRef = '%2e%2e/%2e%2e/secret.txt';
  assert.equal(
    findOutOfBoundsReferences('index.html', `<img src="${encodedRef}">`).length,
    1,
  );
  env.site.writeStorage('demos/public-web/files/encoded-small.html', `<img src="${encodedRef}">`);
  const crossPrefix = 'x'.repeat(64 * 1024 - '<img src="'.length);
  env.site.writeStorage(
    'demos/public-web/files/encoded-cross.html',
    `${crossPrefix}<img src="${encodedRef}">`,
  );
  const { manifest } = await exportAndExtract(env);
  const byPath = new Map(manifest.quarantine.entries.map((item) => [item.path, item]));
  for (const rel of [
    'demos/public-web/files/large-escape.html',
    'demos/public-web/files/App.vue',
    'demos/public-web/files/main.ts',
    'demos/public-web/files/config.yaml',
    'demos/public-web/files/encoded-small.html',
    'demos/public-web/files/encoded-cross.html',
  ]) {
    assert.equal(byPath.get(rel)?.kind, 'out-of-bounds', rel);
    assert.equal(byPath.get(rel)?.reason, 'out-of-bounds-reference', rel);
    assert.ok(!manifest.files.entries.some((item) => item.path === rel), rel);
  }
  const safeEntry = manifest.files.entries.find(
    (item) => item.path === 'demos/public-zip/files/large-safe.html',
  );
  assert.ok(safeEntry);
  assert.equal(safeEntry.size, Buffer.byteLength(largeSafe));
  assert.equal(
    safeEntry.sha256,
    createHash('sha256').update(largeSafe).digest('hex'),
  );
  assert.equal(readExtracted(env, 'files/demos/public-zip/files/large-safe.html'), largeSafe);
  assert.equal(manifest.summary.files.count, 15);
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
    'inventory', '--sqlite', env.site.sqlitePath, '--works', env.site.worksRoot,
    '--batch', 'cli-inventory', '--temp-dir', env.tempRoot,
  ]);
  assert.equal(inventory.code, 0, inventory.err);
  assert.equal(inventory.err, '');
  const inventoryJson = JSON.parse(inventory.out);
  assert.equal(inventoryJson.status, 'inventory');
  assert.equal(inventoryJson.summary.exportedWorks, 5);
  assert.equal(inventoryJson.summary.files.count, 14);
  assert.equal(inventoryJson.cleanup.removed, true);

  const keyFile = path.join(env.base, 'export.key');
  await fs.writeFile(keyFile, env.key);
  const exported = await run([
    'export', '--sqlite', env.site.sqlitePath, '--works', env.site.worksRoot,
    '--batch', 'cli-export', '--out', env.outDir, '--key-file', keyFile, '--temp-dir', env.tempRoot,
  ]);
  assert.equal(exported.code, 0, exported.err);
  const exportedJson = JSON.parse(exported.out);
  assert.equal(exportedJson.status, 'exported');
  assert.equal(exportedJson.packageDir, path.join(env.outDir, 'cli-export'));
  assert.equal(exportedJson.cleanup.verifiedEmpty, true);
  assert.deepEqual(await fs.readdir(env.tempRoot), []);
});
