import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runExport } from './legacy-export/export.mjs';
import {
  DEFAULT_PRESSURE_THRESHOLDS,
  DEFAULT_RATE_BYTES_PER_SEC,
  MIB,
  RateLimiter,
  evaluatePressure,
} from './legacy-export/pressure.mjs';
import { startReceiver } from './legacy-export/receiver.mjs';
import { sendPackage } from './legacy-export/sender.mjs';
import { createSyntheticLegacySite } from './legacy-export/test-fixture.mjs';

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
  return { now: () => current, sleep: async (ms) => { current += ms; }, get: () => current };
}

async function setupEnv(t, { chunkSize = 1024 } = {}) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'legx-pause-'));
  const site = createSyntheticLegacySite(path.join(base, 'site'));
  const key = randomBytes(32);
  const env = {
    base, site, key, outDir: path.join(base, 'out'), tempRoot: path.join(base, 'tmp'),
    receiverRoot: path.join(base, 'quarantine'), batch: 'batch-pause-001', packageDir: null, bundle: null,
    async prepare(extra = {}) {
      const result = await runExport({
        sqlitePath: site.sqlitePath, worksRoot: site.worksRoot, outDir: env.outDir,
        tempRoot: env.tempRoot, batch: env.batch, key, chunkSize, ...extra,
      });
      env.packageDir = result.packageDir;
      env.bundle = result.bundle;
      env.exportResult = result;
      return result;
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
    rootDir: env.receiverRoot, token: 'test-token', key: env.key,
    allowInsecureLoopback: true, host: '127.0.0.1', port: 0, ...overrides,
  });
  t.after(async () => {
    await receiver.close();
  });
  return receiver;
}

test('限速默认 2 MiB/s；负载/内存/磁盘/错误率阈值判定与暂停恢复', async (t) => {
  // 限速器：256 KiB 每块在 2 MiB/s 下应等待 125ms。
  const clock = fakeClock();
  const sleeps = [];
  const limiter = new RateLimiter({
    rateBytesPerSec: DEFAULT_RATE_BYTES_PER_SEC,
    now: clock.now,
    sleep: async (ms) => {
      sleeps.push(ms);
      await clock.sleep(ms);
    },
  });
  await limiter.consume(256 * 1024);
  await limiter.consume(256 * 1024);
  await limiter.consume(512 * 1024);
  assert.deepEqual(sleeps, [125, 125, 250]);
  assert.equal(clock.get(), 500);
  assert.equal((MIB * 1000) / clock.get(), DEFAULT_RATE_BYTES_PER_SEC);
  assert.throws(() => new RateLimiter({ rateBytesPerSec: 0 }), /限速/);

  // 压力判定覆盖源/目标负载、内存、磁盘和错误率。
  const thresholds = { ...DEFAULT_PRESSURE_THRESHOLDS };
  const sourceLoad = evaluatePressure({
    source: { ...HEALTHY, load1: 4, cpuCount: 4 },
    target: HEALTHY,
    thresholds,
  });
  assert.deepEqual(sourceLoad.map((item) => [item.kind, item.scope]), [['load', 'source']]);
  const targetMem = evaluatePressure({
    source: HEALTHY,
    target: { ...HEALTHY, availableMemoryBytes: 128 * MIB, totalMemoryBytes: 16 * 1024 ** 3 },
    thresholds,
  });
  assert.equal(targetMem[0].kind, 'memory');
  const targetDisk = evaluatePressure({
    source: HEALTHY,
    target: { ...HEALTHY, diskFreeBytes: 512 * MIB, diskTotalBytes: 200 * 1024 ** 3 },
    thresholds,
  });
  assert.equal(targetDisk[0].kind, 'disk');
  const windowFailures = evaluatePressure({
    source: HEALTHY,
    target: HEALTHY,
    thresholds,
    errorState: { consecutiveErrors: 0, window: [...Array(18).fill(false), true, true] },
  });
  assert.equal(windowFailures[0].kind, 'error-rate');
  const consecutive = evaluatePressure({
    source: HEALTHY,
    target: HEALTHY,
    thresholds,
    errorState: { consecutiveErrors: 3, window: [true, true, true] },
  });
  assert.equal(consecutive[0].detail, 'consecutive-errors');
  assert.deepEqual(
    evaluatePressure({ source: HEALTHY, target: HEALTHY, errorState: { consecutiveErrors: 0, window: [] }, thresholds }),
    [],
  );

  const env = await setupEnv(t);
  await env.prepare();
  const receiver = await startTestReceiver(t, env);
  const pauseClock = fakeClock();
  const pauseSource = () => (pauseClock.get() < 1000 ? { ...HEALTHY, load1: 8, cpuCount: 4 } : healthy());
  const pausedThenResumed = await sendPackage({
    packageDir: env.packageDir,
    url: receiver.url,
    token: 'test-token',
    allowInsecureLoopback: true,
    rateBytesPerSec: 1024 ** 4,
    thresholds: { initialBackoffMs: 1000, maxBackoffMs: 4000, maxPauseMs: 10000 },
    probeSource: pauseSource,
    probeTarget: healthy,
    now: pauseClock.now,
    sleep: pauseClock.sleep,
  });
  assert.equal(pausedThenResumed.status, 'complete');
  assert.equal(pausedThenResumed.chunksSent, env.bundle.chunkCount);
  assert.equal(pausedThenResumed.pauses.length, 1);
  assert.deepEqual(pausedThenResumed.pauses[0].kinds, ['load']);
  assert.equal(pausedThenResumed.pauses[0].waitedMs, 1000);
  assert.equal(pausedThenResumed.pausedMs, 1000);

  // 持续异常超过最大暂停预算：以可续传状态退出，不丢已收分块，下次恢复后继续。
  const env2 = await setupEnv(t);
  await env2.prepare();
  const receiver2 = await startTestReceiver(t, env2);
  const blockClock = fakeClock();
  let blocked = true;
  const blockedSource = () => (blocked ? { ...HEALTHY, load1: 8, cpuCount: 4 } : healthy());
  const sendOpts = {
    packageDir: env2.packageDir,
    url: receiver2.url,
    token: 'test-token',
    allowInsecureLoopback: true,
    rateBytesPerSec: 1024 ** 4,
    thresholds: { initialBackoffMs: 4000, maxBackoffMs: 8000, maxPauseMs: 10000 },
    probeSource: blockedSource,
    probeTarget: healthy,
    now: blockClock.now,
    sleep: blockClock.sleep,
  };
  const paused = await sendPackage(sendOpts);
  assert.equal(paused.status, 'paused');
  assert.equal(paused.reason, 'max-pause-exceeded');
  assert.equal(paused.chunksSent, 0);
  assert.equal(paused.remainingChunks, env2.bundle.chunkCount);
  assert.equal(paused.pausedMs, 10000);
  assert.equal(paused.pauses[0].waitedMs, 10000);
  blocked = false;
  const resumed = await sendPackage(sendOpts);
  assert.equal(resumed.status, 'complete');
  assert.equal(resumed.chunksSent, env2.bundle.chunkCount);
});

test('错误率异常会暂停并退避重试，连续失败耗尽暂停预算后保留进度退出', async (t) => {
  const env = await setupEnv(t, { chunkSize: 4096 });
  await env.prepare();
  const receiver = await startTestReceiver(t, env);
  const clock = fakeClock();
  const opts = {
    packageDir: env.packageDir,
    url: receiver.url,
    token: 'test-token',
    allowInsecureLoopback: true,
    rateBytesPerSec: 1024 ** 4,
    thresholds: { initialBackoffMs: 100, maxBackoffMs: 200, maxPauseMs: 5000, maxConsecutiveErrors: 3 },
    probeSource: healthy,
    probeTarget: healthy,
    now: clock.now,
    sleep: clock.sleep,
  };
  let failures = 0;
  const recovered = await sendPackage({
    ...opts,
    hooks: {
      beforeChunk({ index, attempt }) {
        if (index === 0 && attempt < 3) {
          failures += 1;
          throw new Error('transient synthetic network error');
        }
      },
    },
  });
  assert.equal(recovered.status, 'complete');
  assert.equal(failures, 3);
  assert.equal(recovered.pauses.length, 1);
  assert.deepEqual(recovered.pauses[0].kinds, ['error-rate']);
  assert.equal(recovered.pauses[0].waitedMs, 100);
  assert.equal(recovered.chunksSent, env.bundle.chunkCount);

  // 持续错误：暂停三次（100 + 200 + 50）后到达 maxPauseMs=350，退出为 paused。
  const env2 = await setupEnv(t, { chunkSize: 4096 });
  await env2.prepare();
  const receiver2 = await startTestReceiver(t, env2);
  const clock2 = fakeClock();
  let down = true;
  const failed = await sendPackage({
    packageDir: env2.packageDir,
    url: receiver2.url,
    token: 'test-token',
    allowInsecureLoopback: true,
    rateBytesPerSec: 1024 ** 4,
    thresholds: { initialBackoffMs: 100, maxBackoffMs: 200, maxPauseMs: 350, maxConsecutiveErrors: 3 },
    probeSource: healthy,
    probeTarget: healthy,
    now: clock2.now,
    sleep: clock2.sleep,
    hooks: {
      beforeChunk() {
        if (down) throw new Error('persistent synthetic network error');
      },
    },
  });
  assert.equal(failed.status, 'paused');
  assert.equal(failed.chunksSent, 0);
  assert.equal(failed.pausedMs, 350);
  assert.equal(failed.pauses.length, 3);
  assert.deepEqual(failed.pauses.map((item) => item.kinds), [['error-rate'], ['error-rate'], ['error-rate']]);
  assert.equal(failed.remainingChunks, env2.bundle.chunkCount);
  down = false;
  const resumed = await sendPackage({
    packageDir: env2.packageDir,
    url: receiver2.url,
    token: 'test-token',
    allowInsecureLoopback: true,
    rateBytesPerSec: 1024 ** 4,
    thresholds: { initialBackoffMs: 100, maxBackoffMs: 200, maxPauseMs: 350, maxConsecutiveErrors: 3 },
    probeSource: healthy,
    probeTarget: healthy,
    now: clock2.now,
    sleep: clock2.sleep,
  });
  assert.equal(resumed.status, 'complete');
  assert.equal(resumed.chunksSent, env2.bundle.chunkCount);
  assert.equal(resumed.pauses.length, 0);
  assert.equal(resumed.plaintextSha256, env2.bundle.plaintextSha256);
});

test('F5：目标端压力暂停期间重查 /status，目标恢复后继续并完成', async (t) => {
  const env = await setupEnv(t);
  await env.prepare();
  const clock = fakeClock();
  const receiver = await startTestReceiver(t, env, {
    probePressure: () => (clock.get() < 500 ? { ...HEALTHY, load1: 8, cpuCount: 1 } : healthy()),
  });
  const sent = await sendPackage({
    packageDir: env.packageDir,
    url: receiver.url,
    token: 'test-token',
    allowInsecureLoopback: true,
    rateBytesPerSec: 1024 ** 4,
    thresholds: { initialBackoffMs: 250, maxBackoffMs: 1000, maxPauseMs: 5000 },
    probeSource: healthy,
    now: clock.now,
    sleep: clock.sleep,
  });
  assert.equal(sent.status, 'complete');
  assert.equal(sent.chunksSent, env.bundle.chunkCount);
  assert.equal(sent.pauses.length, 1);
  assert.deepEqual(sent.pauses[0].kinds, ['load']);
  assert.equal(sent.pauses[0].waitedMs, 750);
  assert.equal(sent.pausedMs, 750);
  const state = JSON.parse(
    await fs.readFile(path.join(env.receiverRoot, env.batch, 'state.json'), 'utf8'),
  );
  assert.equal(state.status, 'complete');
});

test('F2：分块落盘但响应丢失时，发送端重试同一分块收到 200 duplicate 并继续', async (t) => {
  const env = await setupEnv(t);
  await env.prepare();
  const receiver = await startTestReceiver(t, env);
  const clock = fakeClock();
  let chunk0Puts = 0;
  let duplicateStatus = null;
  const fetchImpl = async (url, init = {}) => {
    const response = await fetch(url, init);
    if (init.method === 'PUT' && String(url).endsWith('/chunks/0')) {
      chunk0Puts += 1;
      const text = await response.text();
      if (chunk0Puts === 1) {
        throw new Error('simulated lost response after chunk stored');
      }
      const json = JSON.parse(text);
      if (json.duplicate === true) duplicateStatus = response.status;
      return new Response(text, {
        status: response.status,
        headers: { 'content-type': 'application/json' },
      });
    }
    return response;
  };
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
    fetchImpl,
  });
  assert.equal(sent.status, 'complete');
  assert.equal(sent.chunksSent, env.bundle.chunkCount);
  assert.deepEqual(sent.pauses, []);
  assert.equal(chunk0Puts, 2);
  assert.equal(duplicateStatus, 200);
  const state = JSON.parse(
    await fs.readFile(path.join(env.receiverRoot, env.batch, 'state.json'), 'utf8'),
  );
  assert.equal(state.status, 'complete');
  assert.equal(state.received.length, env.bundle.chunkCount);
});

test('F3：全部分块已收但未解包完成时，重跑 send 触发 finalize 解包并完成', async (t) => {
  const env = await setupEnv(t);
  await env.prepare();
  const receiver = await startTestReceiver(t, env);
  const headers = { authorization: 'Bearer test-token' };
  const batchUrl = `${receiver.url}/v1/batches/${env.batch}`;
  const bundleBytes = await fs.readFile(path.join(env.packageDir, 'bundle.json'));
  assert.equal(
    (await fetch(`${batchUrl}/bundle`, { method: 'PUT', body: bundleBytes, headers })).status,
    200,
  );
  for (const chunk of env.bundle.chunks) {
    const body = await fs.readFile(
      path.join(env.packageDir, 'chunks', `${String(chunk.index).padStart(6, '0')}.bin`),
    );
    const response = await fetch(`${batchUrl}/chunks/${chunk.index}`, {
      method: 'PUT',
      body,
      headers,
    });
    assert.equal(response.status, 200);
  }
  // 模拟接收端写完最后一块 state 后、解包完成前退出：分块全齐但状态停在 receiving 且无 incoming。
  const batchDir = path.join(env.receiverRoot, env.batch);
  const stateFile = path.join(batchDir, 'state.json');
  const crashed = JSON.parse(await fs.readFile(stateFile, 'utf8'));
  crashed.status = 'receiving';
  crashed.extracted = null;
  crashed.lastError = 'simulated crash before extract';
  await fs.writeFile(stateFile, JSON.stringify(crashed));
  await fs.rm(path.join(batchDir, 'incoming'), { recursive: true, force: true });

  const clock = fakeClock();
  const resumed = await sendPackage({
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
  assert.equal(resumed.status, 'complete');
  assert.equal(resumed.chunksSent, 0);
  assert.equal(resumed.chunksSkipped, env.bundle.chunkCount);
  assert.equal(resumed.bytesSent, 0);
  assert.deepEqual(resumed.pauses, []);
  const finalState = JSON.parse(await fs.readFile(stateFile, 'utf8'));
  assert.equal(finalState.status, 'complete');
  assert.equal(finalState.extracted.dir, 'incoming');
  const incomingManifest = JSON.parse(
    await fs.readFile(path.join(batchDir, 'incoming', 'manifest.json'), 'utf8'),
  );
  assert.equal(incomingManifest.batch, env.batch);

  // F2：再次模拟全部分块已收但未解包；重复 PUT 最后一块应触发解包重试并返回 200 duplicate complete。
  const again = JSON.parse(await fs.readFile(stateFile, 'utf8'));
  again.status = 'receiving';
  again.extracted = null;
  again.lastError = 'simulated crash before extract 2';
  await fs.writeFile(stateFile, JSON.stringify(again));
  await fs.rm(path.join(batchDir, 'incoming'), { recursive: true, force: true });
  const lastChunk = env.bundle.chunks.at(-1);
  const lastBody = await fs.readFile(
    path.join(env.packageDir, 'chunks', `${String(lastChunk.index).padStart(6, '0')}.bin`),
  );
  const duplicateFinal = await fetch(`${batchUrl}/chunks/${lastChunk.index}`, {
    method: 'PUT',
    body: lastBody,
    headers,
  });
  assert.equal(duplicateFinal.status, 200);
  const duplicateFinalJson = await duplicateFinal.json();
  assert.equal(duplicateFinalJson.duplicate, true);
  assert.equal(duplicateFinalJson.complete, true);
  assert.equal(
    JSON.parse(await fs.readFile(path.join(batchDir, 'incoming', 'manifest.json'), 'utf8')).batch,
    env.batch,
  );
});

test('同批末块 PUT 与 finalize 并发交叠：串行、只解包一次、received 完整且完成状态稳定', async (t) => {
  const env = await setupEnv(t);
  await env.prepare();
  let releaseExtract;
  let notifyStarted;
  const started = new Promise((resolve) => { notifyStarted = resolve; });
  const gate = new Promise((resolve) => { releaseExtract = resolve; });
  let extractCalls = 0;
  const receiver = await startTestReceiver(t, env, {
    hooks: {
      async beforeExtract() {
        extractCalls += 1;
        if (extractCalls === 1) {
          notifyStarted();
          await gate;
        }
      },
    },
  });
  const headers = { authorization: 'Bearer test-token' };
  const batchUrl = `${receiver.url}/v1/batches/${env.batch}`;
  const bundleBytes = await fs.readFile(path.join(env.packageDir, 'bundle.json'));
  assert.equal((await fetch(`${batchUrl}/bundle`, { method: 'PUT', body: bundleBytes, headers })).status, 200);
  const chunkFile = (index) => path.join(env.packageDir, 'chunks', `${String(index).padStart(6, '0')}.bin`);
  for (const chunk of env.bundle.chunks.slice(0, -1)) {
    const body = await fs.readFile(chunkFile(chunk.index));
    assert.equal((await fetch(`${batchUrl}/chunks/${chunk.index}`, { method: 'PUT', body, headers })).status, 200);
  }
  const last = env.bundle.chunks.at(-1);
  const putPromise = fetch(`${batchUrl}/chunks/${last.index}`, {
    method: 'PUT', body: await fs.readFile(chunkFile(last.index)), headers,
  });
  await started;
  const finalizePromise = fetch(`${batchUrl}/finalize`, { method: 'POST', headers });
  await new Promise((resolve) => setImmediate(resolve));
  releaseExtract();
  const [putRes, finalizeRes] = await Promise.all([putPromise, finalizePromise]);
  assert.equal(putRes.status, 200);
  assert.equal(finalizeRes.status, 200);
  assert.equal(extractCalls, 1);
  assert.equal((await putRes.json()).complete, true);
  assert.equal((await finalizeRes.json()).complete, true);
  const state = JSON.parse(await fs.readFile(path.join(env.receiverRoot, env.batch, 'state.json'), 'utf8'));
  assert.equal(state.status, 'complete');
  assert.deepEqual(state.received.map((item) => item.index), env.bundle.chunks.map((chunk) => chunk.index));
  assert.equal(state.extracted.fileCount, env.exportResult.manifest.summary.files.count);
  const incomingManifest = JSON.parse(
    await fs.readFile(path.join(env.receiverRoot, env.batch, 'incoming', 'manifest.json'), 'utf8'),
  );
  assert.equal(incomingManifest.batch, env.batch);
});
