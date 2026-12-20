// 发送端：加密批次包直传新机隔离区；支持断点续传、限速与压力/错误率暂停。
//
// 发送端不接触密钥（密钥只在加密导出与接收端解包/认证时使用），不访问 OSS。
// 每次启动先向接收端查询已收分块，只补传缺失分块；暂停超过上限时保留接收端进度并以
// status=paused 退出，下次运行继续。
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isValidBatchId, readBundle } from './bundle.mjs';
import {
  DEFAULT_PRESSURE_THRESHOLDS,
  DEFAULT_RATE_BYTES_PER_SEC,
  RateLimiter,
  evaluatePressure,
  mergeThresholds,
  probeLocalMetrics,
} from './pressure.mjs';

const HEALTHY_DEFAULT_TARGET = Object.freeze({
  load1: 0,
  cpuCount: 1,
  availableMemoryBytes: 1024 ** 4,
  totalMemoryBytes: 1024 ** 4,
  diskFreeBytes: 100 * 1024 ** 3,
  diskTotalBytes: 200 * 1024 ** 3,
});

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function chunkPath(packageDir, index) {
  return path.join(packageDir, 'chunks', `${String(index).padStart(6, '0')}.bin`);
}

function assertUrlSafe(rawUrl, allowInsecureLoopback) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error(`接收端地址非法：${rawUrl}`);
  }
  if (url.protocol === 'https:') return url;
  const loopback = ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(url.hostname);
  if (url.protocol === 'http:' && allowInsecureLoopback && loopback) return url;
  throw new Error('接收端必须使用 https://；只有回环地址的本地合成演练可显式使用 --insecure-loopback');
}

async function readJson(response) {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

function httpError(message, { status, fatal = false, retryable = false, body } = {}) {
  const err = new Error(message);
  err.status = status;
  err.fatal = fatal;
  err.retryable = retryable;
  err.body = body;
  return err;
}

export async function sendPackage(options) {
  const {
    packageDir,
    url,
    token,
    rateBytesPerSec = DEFAULT_RATE_BYTES_PER_SEC,
    thresholds: thresholdOverrides,
    allowInsecureLoopback = false,
    sourceDiskPath,
    probeSource,
    probeTarget,
    hooks,
    now = () => Date.now(),
    sleep,
    fetchImpl = globalThis.fetch,
    requestTimeoutMs = 30000,
  } = options;
  if (!token) throw new Error('发送端必须配置访问令牌（--token 或 LEGACY_EXPORT_TOKEN）');
  const baseUrl = assertUrlSafe(url, allowInsecureLoopback);
  const basePath = baseUrl.pathname.replace(/\/+$/, '');
  const thresholds = mergeThresholds(thresholdOverrides);
  const { bundle, bundleBytes } = await readBundle(packageDir);
  if (!isValidBatchId(bundle.batch)) throw new Error('批次包批次名非法');
  const bundleSha256 = sha256(bundleBytes);
  const batchPath = `${baseUrl.origin}${basePath}/v1/batches/${encodeURIComponent(bundle.batch)}`;
  const apiUrl = (suffix) => `${batchPath}${suffix}`;
  const startedAt = now();
  const limiter = new RateLimiter({ rateBytesPerSec, now, sleep });

  const request = async (method, targetUrl, { body, headers = {}, timeoutMs = requestTimeoutMs } = {}) => {
    const response = await fetchImpl(targetUrl, {
      method,
      body,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const json = await readJson(response);
    return { response, status: response.status, json };
  };

  const preflight = async (method, suffix, body) => {
    let lastErr;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await request(method, apiUrl(suffix), { body });
      } catch (err) {
        lastErr = err;
        if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    throw lastErr;
  };

  // 1) 查询接收端状态；没有 bundle 时先提交 bundle.json（幂等）。
  let status = await preflight('GET', '/status');
  if (status.status === 404) {
    const putBundle = await preflight('PUT', '/bundle', bundleBytes);
    if (!putBundle.response.ok) {
      throw httpError(`提交 bundle 失败：HTTP ${putBundle.status} ${JSON.stringify(putBundle.json)}`, {
        status: putBundle.status,
        fatal: true,
        body: putBundle.json,
      });
    }
    status = await preflight('GET', '/status');
  }
  if (!status.response.ok) {
    throw httpError(`查询接收端状态失败：HTTP ${status.status} ${JSON.stringify(status.json)}`, {
      status: status.status,
      fatal: true,
      body: status.json,
    });
  }
  if (status.json?.bundleSha256 && status.json.bundleSha256 !== bundleSha256) {
    throw httpError('接收端同批次已存在不同内容的 bundle，拒绝覆盖', { status: 409, fatal: true });
  }
  if (Number(status.json?.chunkCount) !== bundle.chunkCount) {
    throw httpError('接收端分块数量与本地批次包不一致', { status: 409, fatal: true });
  }

  const received = new Set(
    (status.json?.receivedChunks ?? []).filter(
      (index) => Number.isInteger(index) && index >= 0 && index < bundle.chunkCount,
    ),
  );
  let chunksSkipped = 0;
  let bytesSkipped = 0;
  for (const index of received) {
    chunksSkipped += 1;
    bytesSkipped += bundle.chunks[index].ciphertextBytes;
  }
  let chunksSent = 0;
  let bytesSent = 0;
  const pauses = [];
  let pausedTotalMs = 0;
  let receiverResult = status.json;
  let latestTargetPressure = status.json?.pressure ?? HEALTHY_DEFAULT_TARGET;
  const errorState = { consecutiveErrors: 0, window: [] };
  let errorBackoffLevel = 0;

  const currentSource = () =>
    probeSource ? probeSource() : probeLocalMetrics(sourceDiskPath ?? packageDir);
  const currentTarget = () =>
    probeTarget ? probeTarget() : latestTargetPressure ?? HEALTHY_DEFAULT_TARGET;
  // 暂停等待期间重新拉取接收端 /status，目标端恢复后能及时继续而不是用缓存旧指标退避到上限。
  const refreshTargetMetrics = async () => {
    if (probeTarget) return probeTarget();
    try {
      const refreshed = await request('GET', apiUrl('/status'));
      if (refreshed.response.ok && refreshed.json) {
        if (refreshed.json.pressure) latestTargetPressure = refreshed.json.pressure;
        receiverResult = refreshed.json;
      }
    } catch {
      // 暂停期间查状态失败时保留上次指标继续退避，不把瞬时网络错误当成恢复。
    }
    return latestTargetPressure ?? HEALTHY_DEFAULT_TARGET;
  };
  const evaluateResourceAfterRefresh = async () =>
    evaluatePressure({
      source: currentSource(),
      target: await refreshTargetMetrics(),
      errorState: null,
      thresholds,
    });

  const windowLimit = Math.max(1, thresholds.minErrorWindow);
  const recordFailure = (err) => {
    errorState.consecutiveErrors += 1;
    errorState.window.push(true);
    if (errorState.window.length > windowLimit) errorState.window.shift();
    return err;
  };
  const recordSuccess = () => {
    errorState.consecutiveErrors = 0;
    errorState.window.push(false);
    if (errorState.window.length > windowLimit) errorState.window.shift();
    errorBackoffLevel = 0;
  };

  // 返回 true 表示已因超过最大暂停预算而应退出为 paused 状态。
  const pauseIfNeeded = async (index) => {
    // 先处理资源压力：循环退避直到恢复或暂停预算耗尽。
    let resourceBackoff = thresholds.initialBackoffMs;
    for (;;) {
      const reasons = evaluatePressure({
        source: currentSource(),
        target: currentTarget(),
        errorState: null,
        thresholds,
      });
      if (reasons.length === 0) break;
      const pause = {
        atChunk: index,
        kinds: [...new Set(reasons.map((item) => item.kind))],
        reasons,
        waitedMs: 0,
      };
      pauses.push(pause);
      for (;;) {
        const remaining = thresholds.maxPauseMs - pausedTotalMs;
        if (remaining <= 0) return true;
        const wait = Math.min(resourceBackoff, remaining);
        await limiter.sleep(wait);
        pausedTotalMs += wait;
        pause.waitedMs += wait;
        resourceBackoff = Math.min(thresholds.maxBackoffMs, resourceBackoff * 2);
        const still = await evaluateResourceAfterRefresh();
        if (still.length === 0 || pausedTotalMs >= thresholds.maxPauseMs) break;
        pause.reasons = still;
      }
      if (pausedTotalMs >= thresholds.maxPauseMs) {
        const still = await evaluateResourceAfterRefresh();
        if (still.length > 0) return true;
      }
    }
    // 再处理错误率：暂停一次退避后允许重试；连续失败会再次进入并累积预算。
    const errorReasons = evaluatePressure({
      source: null,
      target: null,
      errorState,
      thresholds,
    });
    if (errorReasons.length > 0) {
      const remaining = thresholds.maxPauseMs - pausedTotalMs;
      if (remaining <= 0) return true;
      const backoff = Math.min(
        thresholds.maxBackoffMs,
        thresholds.initialBackoffMs * 2 ** errorBackoffLevel,
      );
      const wait = Math.min(backoff, remaining);
      errorBackoffLevel += 1;
      const pause = {
        atChunk: index,
        kinds: ['error-rate'],
        reasons: errorReasons,
        waitedMs: wait,
      };
      pauses.push(pause);
      await limiter.sleep(wait);
      pausedTotalMs += wait;
      if (pausedTotalMs >= thresholds.maxPauseMs) {
        // 预算刚好用完：只有错误状态仍存在时按暂停退出。
        const still = evaluatePressure({ source: null, target: null, errorState, thresholds });
        if (still.length > 0) return true;
      }
    }
    return false;
  };

  const buildResult = (statusValue, extra = {}) => ({
    status: statusValue,
    batch: bundle.batch,
    bundleSha256,
    chunkCount: bundle.chunkCount,
    plaintextBytes: bundle.plaintextBytes,
    plaintextSha256: bundle.plaintextSha256,
    chunksSent,
    chunksSkipped,
    bytesSent,
    bytesSkipped,
    rateBytesPerSec,
    elapsedMs: Math.max(0, now() - startedAt),
    pausedMs: pausedTotalMs,
    pauses,
    ...extra,
  });

  if (status.json?.complete) {
    return buildResult('complete', {
      receiver: { extracted: status.json.extracted, status: status.json.status },
    });
  }

  // 全部分块已在接收端但未 complete（写完 state 后崩溃或上次解包失败）：调用 finalize 触发解包重试。
  if (received.size === bundle.chunkCount) {
    const finalized = await preflight('POST', '/finalize');
    if (!finalized.response.ok) {
      throw httpError(
        `接收端全部分块已收但解包收尾失败：HTTP ${finalized.status} ${JSON.stringify(finalized.json)}`,
        { status: finalized.status, fatal: true, body: finalized.json },
      );
    }
    receiverResult = finalized.json;
    if (finalized.json?.pressure) latestTargetPressure = finalized.json.pressure;
    if (finalized.json?.complete) {
      return buildResult('complete', {
        receiver: { extracted: finalized.json.extracted, status: finalized.json.status },
      });
    }
  }

  for (const chunk of bundle.chunks) {
    const index = chunk.index;
    if (received.has(index)) continue;
    const localPath = chunkPath(packageDir, index);
    let body;
    for (let attempt = 0; ; attempt += 1) {
      if (await pauseIfNeeded(index)) {
        const remaining = bundle.chunks.filter((item) => !received.has(item.index)).length;
        return buildResult('paused', {
          remainingChunks: remaining,
          reason: 'max-pause-exceeded',
        });
      }
      try {
        await hooks?.beforeChunk?.({ index, attempt });
        body = await fs.readFile(localPath);
        if (body.length !== chunk.ciphertextBytes || sha256(body) !== chunk.ciphertextSha256) {
          throw httpError(`本地分块 ${index} 密文摘要不匹配`, { fatal: true });
        }
        await limiter.consume(body.length);
        const result = await request('PUT', apiUrl(`/chunks/${index}`), {
          body,
          headers: { 'content-type': 'application/octet-stream' },
        });
        if (!result.response.ok) {
          if (result.status >= 500 || result.status === 429 || result.status === 408) {
            throw httpError(`分块 ${index} 上传失败：HTTP ${result.status}`, {
              status: result.status,
              retryable: true,
              body: result.json,
            });
          }
          throw httpError(`分块 ${index} 被拒绝：HTTP ${result.status} ${JSON.stringify(result.json)}`, {
            status: result.status,
            fatal: true,
            body: result.json,
          });
        }
        received.add(index);
        chunksSent += 1;
        bytesSent += body.length;
        recordSuccess();
        latestTargetPressure = result.json?.pressure ?? latestTargetPressure;
        receiverResult = result.json;
        if (result.json?.complete) break;
        break;
      } catch (err) {
        if (err?.fatal) throw err;
        recordFailure(err);
        // 可重试错误：回到循环顶部，由压力/错误率判断暂停或继续重试当前分块。
      }
    }
    if (receiverResult?.complete) break;
  }

  // 收尾确认一次状态；若全部分块已收但仍未解包完成，再触发一次 finalize。
  let finalStatus = receiverResult;
  if (!finalStatus?.complete) {
    const check = await preflight('GET', '/status');
    if (!check.response.ok) {
      throw httpError(`查询最终状态失败：HTTP ${check.status}`, { status: check.status, fatal: true });
    }
    finalStatus = check.json;
    if (!finalStatus?.complete && finalStatus?.receivedChunks?.length === bundle.chunkCount) {
      const finalized = await preflight('POST', '/finalize');
      if (!finalized.response.ok) {
        throw httpError(
          `接收端全部分块已收但解包收尾失败：HTTP ${finalized.status} ${JSON.stringify(finalized.json)}`,
          { status: finalized.status, fatal: true, body: finalized.json },
        );
      }
      finalStatus = finalized.json;
    }
  }
  if (!finalStatus?.complete) {
    throw new Error('分块已发送完但接收端尚未完成解包');
  }
  return buildResult('complete', {
    receiver: { extracted: finalStatus.extracted, status: finalStatus.status },
  });
}
