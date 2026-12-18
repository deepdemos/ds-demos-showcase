import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_CHUNK_SIZE,
  decryptChunk,
  encryptChunk,
  extractPackage,
  isValidArchivePath,
  keyIdOf,
  parseKeyMaterial,
  readBundle,
} from './legacy-export/bundle.mjs';
import { runExport } from './legacy-export/export.mjs';
import {
  DEFAULT_PRESSURE_THRESHOLDS,
  DEFAULT_RATE_BYTES_PER_SEC,
  MIB,
} from './legacy-export/pressure.mjs';
import { startReceiver } from './legacy-export/receiver.mjs';
import { sendPackage } from './legacy-export/sender.mjs';
import {
  SENTINELS,
  createSyntheticLegacySite,
  listFilesRecursive,
} from './legacy-export/test-fixture.mjs';

const HEALTHY = Object.freeze({
  load1: 0.1,
  cpuCount: 4,
  availableMemoryBytes: 8 * 1024 ** 3,
  totalMemoryBytes: 16 * 1024 ** 3,
  diskFreeBytes: 100 * 1024 ** 3,
  diskTotalBytes: 200 * 1024 ** 3,
});

function healthy() {
  return { ...HEALTHY };
}

function fakeClock() {
  let current = 0;
  return {
    now: () => current,
    sleep: async (ms) => {
      current += ms;
    },
    get: () => current,
  };
}

async function setupEnv(t, { chunkSize = 1024 } = {}) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'legx-transfer-'));
  const site = createSyntheticLegacySite(path.join(base, 'site'));
  const key = randomBytes(32);
  const env = {
    base,
    site,
    key,
    outDir: path.join(base, 'out'),
    tempRoot: path.join(base, 'tmp'),
    receiverRoot: path.join(base, 'quarantine'),
    batch: 'batch-transfer-001',
    packageDir: null,
    bundle: null,
    exportResult: null,
    async prepare(extra = {}) {
      env.exportResult = await runExport({
        sqlitePath: site.sqlitePath,
        worksRoot: site.worksRoot,
        outDir: env.outDir,
        tempRoot: env.tempRoot,
        batch: env.batch,
        key,
        chunkSize,
        ...extra,
      });
      env.packageDir = env.exportResult.packageDir;
      env.bundle = env.exportResult.bundle;
      return env.exportResult;
    },
  };
  t.after(async () => {
    site.close();
    await fs.rm(base, { recursive: true, force: true });
  });
  return env;
}

async function startTestReceiver(t, env, overrides = {}) {
  const receiver = await startReceiver({
    rootDir: env.receiverRoot,
    token: 'test-token',
    key: env.key,
    allowInsecureLoopback: true,
    host: '127.0.0.1',
    port: 0,
    ...overrides,
  });
  t.after(async () => {
    await receiver.close();
  });
  return receiver;
}

test('分块 AES-256-GCM 默认 256 KiB，篡改/换密钥/换序号均失败', async (t) => {
  assert.equal(DEFAULT_CHUNK_SIZE, 256 * 1024);
  assert.equal(DEFAULT_RATE_BYTES_PER_SEC, 2 * MIB);
  assert.equal(DEFAULT_PRESSURE_THRESHOLDS.maxLoadPerCore, 0.8);
  assert.equal(DEFAULT_PRESSURE_THRESHOLDS.maxPauseMs, 10 * 60 * 1000);
  assert.equal(DEFAULT_PRESSURE_THRESHOLDS.maxErrorRate, 0.05);

  const key = randomBytes(32);
  const nonceSeed = randomBytes(16).toString('base64');
  const plaintext = Buffer.from('synthetic chunk payload');
  const ciphertext = encryptChunk({ key, batch: 'b1', nonceSeed, index: 0, plaintext });
  assert.equal(ciphertext.length, plaintext.length + 16);
  assert.notDeepEqual(ciphertext.subarray(0, plaintext.length), plaintext);
  const dec = (overrides = {}) =>
    decryptChunk({ key, batch: 'b1', nonceSeed, index: 0, ciphertext, plaintextBytes: plaintext.length, ...overrides });
  assert.deepEqual(dec(), plaintext);
  const tampered = Buffer.from(ciphertext);
  tampered[0] ^= 0xff;
  assert.throws(() => dec({ ciphertext: tampered }), /认证失败/);
  assert.throws(() => dec({ index: 1 }), /认证失败/);
  assert.throws(() => dec({ batch: 'b2' }), /认证失败/);
  assert.throws(() => dec({ key: randomBytes(32) }), /认证失败/);
  assert.equal(keyIdOf(key).length, 16);
  assert.deepEqual(parseKeyMaterial(`${key.toString('hex')}\n`), key);
  assert.deepEqual(parseKeyMaterial(key), key);
  assert.throws(() => parseKeyMaterial(Buffer.alloc(16)), /32 字节/);

  assert.equal(isValidArchivePath('manifest.json'), true);
  assert.equal(isValidArchivePath('data/demos.jsonl'), true);
  assert.equal(isValidArchivePath('files/demos/public-web/files/index.html'), true);
  assert.equal(isValidArchivePath(`quarantine/blobs/${'a'.repeat(64)}`), true);
  for (const bad of ['../escape', '/abs', 'files/../x', 'files/a/../../b', 'data/x.sql', 'other.txt']) {
    assert.equal(isValidArchivePath(bad), false, bad);
  }

  const env = await setupEnv(t);
  await env.prepare();
  const { bundle } = await readBundle(env.packageDir);
  assert.ok(bundle.chunkCount > 2, `需要多个分块验证续传，实际 ${bundle.chunkCount}`);
  assert.ok(bundle.chunks.every((chunk) => chunk.plaintextBytes <= 1024));
  assert.equal(bundle.plaintextBytes, bundle.chunks.reduce((sum, chunk) => sum + chunk.plaintextBytes, 0));
  assert.deepEqual(bundle.chunks.map((chunk) => chunk.index), bundle.chunks.map((_, index) => index));

  const extractedDir = path.join(env.base, 'extracted-ok');
  const extracted = await extractPackage({ packageDir: env.packageDir, key: env.key, destDir: extractedDir });
  assert.equal(extracted.manifest.batch, env.batch);
  await assert.rejects(
    extractPackage({ packageDir: env.packageDir, key: randomBytes(32), destDir: path.join(env.base, 'bad-key') }),
    /keyId/,
  );
  const tamperedDir = path.join(env.base, 'package-tampered');
  await fs.cp(env.packageDir, tamperedDir, { recursive: true });
  const chunkFile = path.join(tamperedDir, 'chunks', '000000.bin');
  const raw = await fs.readFile(chunkFile);
  raw[5] ^= 0xff;
  await fs.writeFile(chunkFile, raw);
  const badDest = path.join(env.base, 'extracted-tampered');
  await assert.rejects(extractPackage({ packageDir: tamperedDir, key: env.key, destDir: badDest }));
  assert.equal(fsSync.existsSync(badDest), false, '解包失败时不能留下半截目标目录');
});

test('HTTPS/回环传输约束、令牌鉴权与接收端拒绝篡改分块', async (t) => {
  const env = await setupEnv(t);
  await env.prepare();
  await assert.rejects(
    startReceiver({ rootDir: env.receiverRoot, token: 't', key: env.key }),
    /TLS|回环/,
  );
  await assert.rejects(
    startReceiver({
      rootDir: env.receiverRoot,
      token: 't',
      key: env.key,
      allowInsecureLoopback: true,
      host: '0.0.0.0',
    }),
    /TLS|回环/,
  );

  // F1：接收端隔离区 root 使用同一套 realpath 守卫，拒绝公开静态目录与仓库工作树。
  const publicDir = path.join(env.base, 'web', 'public');
  const distDir = path.join(env.base, 'web', 'dist');
  const fakeRepo = path.join(env.base, 'fake-repo');
  await fs.mkdir(publicDir, { recursive: true });
  await fs.mkdir(distDir, { recursive: true });
  await fs.mkdir(path.join(fakeRepo, '.git'), { recursive: true });
  for (const [rootDir, pattern] of [
    [publicDir, /公开静态目录/],
    [path.join(distDir, 'quarantine'), /公开静态目录/],
    [fakeRepo, /仓库工作树内/],
    [process.cwd(), /仓库工作树内/],
  ]) {
    await assert.rejects(
      startReceiver({
        rootDir,
        token: 't',
        key: env.key,
        allowInsecureLoopback: true,
        host: '127.0.0.1',
        port: 0,
      }),
      pattern,
      rootDir,
    );
  }
  assert.equal(fsSync.existsSync(path.join(distDir, 'quarantine')), false);
  const linkPath = path.join(env.base, 'quarantine-link');
  let linked = false;
  try {
    await fs.symlink(publicDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
    linked = true;
  } catch (err) {
    if (!['EPERM', 'EACCES', 'ENOTSUP', 'EINVAL'].includes(err?.code)) throw err;
  }
  if (linked) {
    await assert.rejects(
      startReceiver({
        rootDir: linkPath,
        token: 't',
        key: env.key,
        allowInsecureLoopback: true,
        host: '127.0.0.1',
        port: 0,
      }),
      /公开静态目录/,
    );
  }
  await assert.rejects(
    sendPackage({ packageDir: env.packageDir, url: 'http://example.com', token: 't', allowInsecureLoopback: true }),
    /https/,
  );
  await assert.rejects(
    sendPackage({ packageDir: env.packageDir, url: 'http://127.0.0.1:1', token: 't' }),
    /https/,
  );
  await assert.rejects(
    sendPackage({ packageDir: env.packageDir, url: 'http://127.0.0.1:1', token: '' }),
    /令牌/,
  );

  const receiver = await startTestReceiver(t, env);
  const health = await fetch(`${receiver.url}/v1/health`);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).service, 'legacy-export-receiver/v1');
  const noAuth = await fetch(`${receiver.url}/v1/batches/${env.batch}/status`);
  assert.equal(noAuth.status, 401);
  const wrongAuth = await fetch(`${receiver.url}/v1/batches/${env.batch}/status`, {
    headers: { authorization: 'Bearer wrong-token' },
  });
  assert.equal(wrongAuth.status, 401);
  const headers = { authorization: 'Bearer test-token' };
  const missing = await fetch(`${receiver.url}/v1/batches/${env.batch}/status`, { headers });
  assert.equal(missing.status, 404);

  const bundleBytes = await fs.readFile(path.join(env.packageDir, 'bundle.json'));
  const putBundle = await fetch(`${receiver.url}/v1/batches/${env.batch}/bundle`, {
    method: 'PUT',
    body: bundleBytes,
    headers,
  });
  assert.equal(putBundle.status, 200);
  // 同批次不同 bundle 拒绝覆盖。
  const otherBundle = JSON.parse(bundleBytes.toString('utf8'));
  otherBundle.nonceSeed = randomBytes(16).toString('base64');
  const conflict = await fetch(`${receiver.url}/v1/batches/${env.batch}/bundle`, {
    method: 'PUT',
    body: Buffer.from(JSON.stringify(otherBundle)),
    headers,
  });
  assert.equal(conflict.status, 409);

  const chunk0 = await fs.readFile(path.join(env.packageDir, 'chunks', '000000.bin'));
  const badBody = Buffer.from(chunk0);
  badBody[badBody.length - 1] ^= 0xff;
  const bad = await fetch(`${receiver.url}/v1/batches/${env.batch}/chunks/0`, {
    method: 'PUT',
    body: badBody,
    headers,
  });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error, 'chunk-digest-mismatch');
  const statusAfterBad = await (
    await fetch(`${receiver.url}/v1/batches/${env.batch}/status`, { headers })
  ).json();
  assert.deepEqual(statusAfterBad.receivedChunks, []);
  assert.deepEqual(listFilesRecursive(path.join(env.receiverRoot, env.batch, 'chunks')), []);

  const outOfRange = await fetch(`${receiver.url}/v1/batches/${env.batch}/chunks/999`, {
    method: 'PUT',
    body: chunk0,
    headers,
  });
  assert.equal(outOfRange.status, 404);

  // F2：receiving 状态中途重复 PUT 同一已落盘分块返回 200 duplicate，而不是 500。
  const firstPut = await fetch(`${receiver.url}/v1/batches/${env.batch}/chunks/0`, {
    method: 'PUT',
    body: chunk0,
    headers,
  });
  assert.equal(firstPut.status, 200);
  assert.equal((await firstPut.json()).duplicate, false);
  const duplicatePut = await fetch(`${receiver.url}/v1/batches/${env.batch}/chunks/0`, {
    method: 'PUT',
    body: chunk0,
    headers,
  });
  assert.equal(duplicatePut.status, 200);
  const duplicateJson = await duplicatePut.json();
  assert.equal(duplicateJson.duplicate, true);
  assert.equal(duplicateJson.complete, false);
  assert.deepEqual(duplicateJson.receivedChunks, [0]);
  const tamperedDuplicate = await fetch(`${receiver.url}/v1/batches/${env.batch}/chunks/0`, {
    method: 'PUT',
    body: badBody,
    headers,
  });
  assert.equal(tamperedDuplicate.status, 400);
  // finalize 需要鉴权；未收齐时返回 409 incomplete。
  assert.equal(
    (await fetch(`${receiver.url}/v1/batches/${env.batch}/finalize`, { method: 'POST' })).status,
    401,
  );
  const earlyFinalize = await fetch(`${receiver.url}/v1/batches/${env.batch}/finalize`, {
    method: 'POST',
    headers,
  });
  assert.equal(earlyFinalize.status, 409);
  assert.equal((await earlyFinalize.json()).error, 'incomplete');

  // 接收端持有错误密钥时：密文摘要对，但 GCM 认证失败，不落盘。
  const wrongKeyReceiver = await startReceiver({
    rootDir: path.join(env.base, 'wrong-key-quarantine'),
    token: 'test-token',
    key: randomBytes(32),
    allowInsecureLoopback: true,
    host: '127.0.0.1',
    port: 0,
  });
  try {
    const base = `${wrongKeyReceiver.url}/v1/batches/${env.batch}`;
    assert.equal(
      (await fetch(`${base}/bundle`, { method: 'PUT', body: bundleBytes, headers })).status,
      200,
    );
    const authFail = await fetch(`${base}/chunks/0`, { method: 'PUT', body: chunk0, headers });
    assert.equal(authFail.status, 400);
    assert.equal((await authFail.json()).error, 'chunk-auth-failed');
  } finally {
    await wrongKeyReceiver.close();
  }
});

test('加密直传新机隔离区、重复发送幂等，接收端解包结构与清单一致', async (t) => {
  const env = await setupEnv(t);
  await env.prepare();
  const receiver = await startTestReceiver(t, env);
  const clock = fakeClock();
  const sent = await sendPackage({
    packageDir: env.packageDir,
    url: receiver.url,
    token: 'test-token',
    allowInsecureLoopback: true,
    rateBytesPerSec: 1024 ** 4,
    probeSource: healthy,
    probeTarget: healthy,
    now: clock.now,
    sleep: clock.sleep,
  });
  assert.equal(sent.status, 'complete');
  assert.equal(sent.batch, env.batch);
  assert.equal(sent.chunksSent, env.bundle.chunkCount);
  assert.equal(sent.chunksSkipped, 0);
  assert.equal(sent.bytesSent, env.bundle.ciphertextBytes);
  assert.equal(sent.plaintextSha256, env.bundle.plaintextSha256);
  assert.deepEqual(sent.pauses, []);
  const extracted = sent.receiver.extracted;
  assert.equal(extracted.fileCount, env.exportResult.manifest.summary.files.count);
  assert.equal(extracted.quarantineBlobCount, env.exportResult.manifest.summary.quarantine.blobs);
  assert.equal(extracted.dataFileCount, 10);
  assert.equal(extracted.plaintextSha256, env.bundle.plaintextSha256);
  assert.equal(extracted.manifestSha256, env.exportResult.report.digests.manifestSha256);

  const batchRoot = path.join(env.receiverRoot, env.batch);
  const state = JSON.parse(await fs.readFile(path.join(batchRoot, 'state.json'), 'utf8'));
  assert.equal(state.status, 'complete');
  assert.equal(state.received.length, env.bundle.chunkCount);
  assert.equal(state.extracted.dir, 'incoming');
  assert.deepEqual(listFilesRecursive(path.join(batchRoot, 'chunks')).sort(), env.bundle.chunks.map((chunk) => `${String(chunk.index).padStart(6, '0')}.bin`).sort());
  const incoming = path.join(batchRoot, 'incoming');
  const extractedManifest = JSON.parse(await fs.readFile(path.join(incoming, 'manifest.json'), 'utf8'));
  assert.equal(extractedManifest.batch, env.batch);
  assert.deepEqual(
    listFilesRecursive(path.join(incoming, 'files')),
    env.exportResult.manifest.files.entries.map((item) => item.path),
  );
  const sourceIndex = await fs.readFile(path.join(env.site.worksRoot, 'demos/public-web/files/index.html'), 'utf8');
  assert.equal(await fs.readFile(path.join(incoming, 'files', 'demos/public-web/files/index.html'), 'utf8'), sourceIndex);
  const quarantineBlobs = listFilesRecursive(path.join(incoming, 'quarantine', 'blobs'));
  assert.equal(quarantineBlobs.length, env.exportResult.manifest.quarantine.blobCount);
  // 接收端根目录里除了批次隔离目录外没有额外文件；隔离项不会进入公开文件分区。
  assert.deepEqual(await fs.readdir(env.receiverRoot), [env.batch]);
  assert.ok(!fsSync.existsSync(path.join(incoming, 'files', 'demos/public-web/files/notes.log')));
  assert.ok(!fsSync.existsSync(path.join(incoming, 'files', 'demos/public-web/files/.env')));
  const incomingAllText = listFilesRecursive(incoming)
    .map((rel) => fsSync.readFileSync(path.join(incoming, ...rel.split('/')), 'utf8'))
    .join('\n');
  assert.ok(!incomingAllText.includes(SENTINELS.passwordHash));
  assert.ok(!incomingAllText.includes(SENTINELS.userBio));
  assert.ok(!incomingAllText.includes(SENTINELS.settingsSecret));

  // 重复发送：不重复上传、不重复解包，直接返回完成状态。
  const again = await sendPackage({
    packageDir: env.packageDir,
    url: receiver.url,
    token: 'test-token',
    allowInsecureLoopback: true,
    rateBytesPerSec: 1024 ** 4,
    probeSource: healthy,
    probeTarget: healthy,
    now: clock.now,
    sleep: clock.sleep,
  });
  assert.equal(again.status, 'complete');
  assert.equal(again.chunksSent, 0);
  assert.equal(again.chunksSkipped, env.bundle.chunkCount);
  assert.equal(again.bytesSent, 0);
  assert.equal(again.receiver.extracted.manifestSha256, extracted.manifestSha256);
});

test('中断传输后断点续传：只补传缺失分块，临时文件不残留', async (t) => {
  const env = await setupEnv(t);
  await env.prepare();
  const receiver = await startTestReceiver(t, env);
  const clock = fakeClock();
  const base = {
    packageDir: env.packageDir,
    url: receiver.url,
    token: 'test-token',
    allowInsecureLoopback: true,
    rateBytesPerSec: 1024 ** 4,
    probeSource: healthy,
    probeTarget: healthy,
    now: clock.now,
    sleep: clock.sleep,
  };
  await assert.rejects(
    sendPackage({
      ...base,
      hooks: {
        beforeChunk({ index }) {
          if (index === 2) {
            const err = new Error('simulated process interruption');
            err.fatal = true;
            throw err;
          }
        },
      },
    }),
    /simulated process interruption/,
  );
  const batchRoot = path.join(env.receiverRoot, env.batch);
  const partial = JSON.parse(await fs.readFile(path.join(batchRoot, 'state.json'), 'utf8'));
  assert.equal(partial.status, 'receiving');
  assert.deepEqual(partial.received.map((item) => item.index), [0, 1]);
  assert.deepEqual(listFilesRecursive(path.join(batchRoot, 'chunks')).sort(), ['000000.bin', '000001.bin']);

  const attempted = [];
  const resumed = await sendPackage({
    ...base,
    hooks: {
      beforeChunk({ index }) {
        attempted.push(index);
      },
    },
  });
  assert.equal(resumed.status, 'complete');
  assert.equal(resumed.chunksSkipped, 2);
  assert.equal(resumed.chunksSent, env.bundle.chunkCount - 2);
  assert.deepEqual(attempted, env.bundle.chunks.slice(2).map((chunk) => chunk.index));
  const finalState = JSON.parse(await fs.readFile(path.join(batchRoot, 'state.json'), 'utf8'));
  assert.equal(finalState.status, 'complete');
  assert.equal(finalState.received.length, env.bundle.chunkCount);
  const chunkFiles = listFilesRecursive(path.join(batchRoot, 'chunks'));
  assert.equal(chunkFiles.length, env.bundle.chunkCount);
  assert.ok(chunkFiles.every((name) => /^\d{6}\.bin$/.test(name)), '分块目录不能残留 .tmp');
  const incomingManifest = JSON.parse(await fs.readFile(path.join(batchRoot, 'incoming', 'manifest.json'), 'utf8'));
  assert.equal(incomingManifest.batch, env.batch);
});
