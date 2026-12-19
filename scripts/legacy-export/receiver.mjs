// 新机隔离区接收端：HTTPS + Bearer 令牌，按分块原子落盘、状态可续传，收齐后在本机隔离区解开。
//
// 接收端只写自己的隔离根目录（<root>/<batch>/chunks、incoming），永远不会写公开站点目录。
// 每个分块先做密文 SHA-256、再用 32 字节密钥做 AES-256-GCM 认证，失败不落盘。
import { createHash, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import {
  decryptChunk,
  extractPackage,
  isValidBatchId,
  validateBundle,
} from './bundle.mjs';
import { assertPrivateLocation } from './file-rules.mjs';
import { probeLocalMetrics } from './pressure.mjs';

export const RECEIVER_STATE_FORMAT = 'legacy-export-receiver-state/v1';
const MAX_BUNDLE_BYTES = 4 * 1024 * 1024;

export function isLoopbackHost(host) {
  return ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host);
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function tokenMatches(header, expected) {
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  const provided = Buffer.from(header.slice('Bearer '.length), 'utf8');
  const target = Buffer.from(expected, 'utf8');
  if (provided.length !== target.length) return false;
  return timingSafeEqual(provided, target);
}

async function statOrNull(target) {
  try {
    return await fs.stat(target);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

async function writeJsonAtomic(file, value) {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  await fs.writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(tmp, file);
}

async function readBody(req, maxBytes) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      const err = new Error('请求体超过上限');
      err.status = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function jsonResponse(res, status, body) {
  const payload = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': payload.length,
    'cache-control': 'no-store',
  });
  res.end(payload);
}

function initialState(batch, bundleSha256, chunkCount) {
  return {
    format: RECEIVER_STATE_FORMAT,
    batch,
    bundleSha256,
    chunkCount,
    received: [],
    receivedBytes: 0,
    status: 'receiving',
    extracted: null,
    lastError: null,
    updatedAt: new Date().toISOString(),
  };
}

async function loadState(batchDir, batch, bundleSha256, chunkCount) {
  const file = path.join(batchDir, 'state.json');
  try {
    const state = JSON.parse(await fs.readFile(file, 'utf8'));
    if (state.format !== RECEIVER_STATE_FORMAT || state.batch !== batch) {
      throw new Error('接收端状态文件格式不匹配');
    }
    if (state.bundleSha256 !== bundleSha256) {
      const err = new Error('批次包 bundle.json 与已收状态不一致');
      err.status = 409;
      throw err;
    }
    return state;
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      const state = initialState(batch, bundleSha256, chunkCount);
      await writeJsonAtomic(file, state);
      return state;
    }
    throw err;
  }
}

async function readBundleFromBatch(batchDir, batch) {
  const bundlePath = path.join(batchDir, 'bundle.json');
  let text;
  try {
    text = await fs.readFile(bundlePath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
  const bundle = validateBundle(JSON.parse(text));
  if (bundle.batch !== batch) {
    const err = new Error('bundle 批次名与路径不一致');
    err.status = 409;
    throw err;
  }
  return { bundle, bundleBytes: Buffer.from(text, 'utf8') };
}

function chunkPath(batchDir, index) {
  return path.join(batchDir, 'chunks', `${String(index).padStart(6, '0')}.bin`);
}

function publicState(state, bundle) {
  return {
    ok: true,
    batch: state.batch,
    bundleSha256: state.bundleSha256,
    chunkSize: bundle.chunkSize,
    chunkCount: bundle.chunkCount,
    plaintextBytes: bundle.plaintextBytes,
    plaintextSha256: bundle.plaintextSha256,
    receivedChunks: state.received.map((item) => item.index).sort((a, b) => a - b),
    receivedBytes: state.receivedBytes,
    complete: state.status === 'complete',
    status: state.status,
    extracted: state.extracted,
    lastError: state.lastError,
  };
}

export function createBatchLock() {
  const locks = new Map();
  return (batch, fn) => {
    const previous = locks.get(batch) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(fn);
    const chained = next.finally(() => {
      // 仅当前请求仍是队尾时才清理，避免 A 完成删掉 B/C 的锁尾导致并发进入。
      if (locks.get(batch) === chained) locks.delete(batch);
    });
    chained.catch(() => {}); // 队列里的失败由当前请求自己处理，不再触发未处理拒绝
    locks.set(batch, chained);
    return next;
  };
}

async function tryExtract({ batchDir, batch, bundle, state, key, hooks }) {
  if (state.status === 'complete' && state.extracted) return true;
  const incomingDir = path.join(batchDir, 'incoming');
  try {
    await hooks?.beforeExtract?.({ batch, batchDir, state });
    const result = await extractPackage({ packageDir: batchDir, key, destDir: incomingDir, force: true });
    const stat = (prefix) =>
      result.entries
        .filter((entry) => entry.path.startsWith(prefix))
        .reduce((acc, entry) => ({ count: acc.count + 1, bytes: acc.bytes + entry.size }), {
          count: 0,
          bytes: 0,
        });
    const files = stat('files/');
    const quarantine = stat('quarantine/');
    const data = stat('data/');
    state.status = 'complete';
    state.lastError = null;
    state.extracted = {
      dir: 'incoming',
      entryCount: result.entries.length,
      fileCount: files.count,
      fileBytes: files.bytes,
      dataFileCount: data.count,
      quarantineBlobCount: quarantine.count,
      quarantineBlobBytes: quarantine.bytes,
      plaintextBytes: bundle.plaintextBytes,
      plaintextSha256: bundle.plaintextSha256,
      manifestSha256: result.manifestSha256,
    };
    state.updatedAt = new Date().toISOString();
    await writeJsonAtomic(path.join(batchDir, 'state.json'), state);
    return true;
  } catch (err) {
    state.status = 'extract_failed';
    state.lastError = String(err?.message ?? err);
    state.updatedAt = new Date().toISOString();
    await writeJsonAtomic(path.join(batchDir, 'state.json'), state);
    return false;
  }
}

export async function startReceiver({
  rootDir,
  token,
  key,
  tls,
  allowInsecureLoopback = false,
  host = '127.0.0.1',
  port = 0,
  probePressure,
  hooks,
}) {
  if (!token) throw new Error('接收端必须配置访问令牌（--token 或 LEGACY_EXPORT_TOKEN）');
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('接收端必须配置 32 字节密钥');
  if (!rootDir) throw new Error('接收端必须指定隔离区目录 --root');
  const root = await assertPrivateLocation({ target: rootDir, label: '接收端隔离区' });
  if (root === path.parse(root).root) throw new Error('隔离区不能是磁盘根目录');
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const readPressure = probePressure ?? (() => probeLocalMetrics(root));

  const useTls = Boolean(tls?.cert && tls?.key);
  if (!useTls && (!allowInsecureLoopback || !isLoopbackHost(host))) {
    throw new Error('接收端需要 TLS 证书与私钥；仅回环地址的本地合成演练可显式允许 --insecure-loopback');
  }

  const withBatchLock = createBatchLock();

  const handle = async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://receiver.local');
      const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
      if (req.method === 'GET' && parts.length === 2 && parts[0] === 'v1' && parts[1] === 'health') {
        jsonResponse(res, 200, { ok: true, service: 'legacy-export-receiver/v1' });
        return;
      }
      if (!tokenMatches(req.headers.authorization, token)) {
        jsonResponse(res, 401, { error: 'unauthorized' });
        return;
      }
      if (parts[0] !== 'v1' || parts[1] !== 'batches' || parts.length < 4) {
        jsonResponse(res, 404, { error: 'not-found' });
        return;
      }
      const batch = parts[2];
      if (!isValidBatchId(batch)) {
        jsonResponse(res, 400, { error: 'invalid-batch' });
        return;
      }
      const batchDir = path.join(root, batch);

      if (parts.length === 4 && parts[3] === 'bundle' && req.method === 'PUT') {
        const body = await readBody(req, MAX_BUNDLE_BYTES);
        let bundle;
        try {
          bundle = validateBundle(JSON.parse(body.toString('utf8')));
        } catch (err) {
          jsonResponse(res, 400, { error: 'invalid-bundle', message: String(err?.message ?? err) });
          return;
        }
        if (bundle.batch !== batch) {
          jsonResponse(res, 400, { error: 'batch-mismatch' });
          return;
        }
        const bundleSha256 = sha256(body);
        const result = await withBatchLock(batch, async () => {
          const existing = await readBundleFromBatch(batchDir, batch);
          if (existing) {
            if (sha256(existing.bundleBytes) !== bundleSha256) {
              const err = new Error('批次包 bundle 已存在且内容不同');
              err.status = 409;
              throw err;
            }
            const state = await loadState(batchDir, batch, bundleSha256, existing.bundle.chunkCount);
            return { duplicate: true, state };
          }
          await fs.mkdir(path.join(batchDir, 'chunks'), { recursive: true, mode: 0o700 });
          const tmp = path.join(batchDir, `.bundle.tmp-${process.pid}-${Date.now()}`);
          await fs.writeFile(tmp, body, { mode: 0o600 });
          await fs.rename(tmp, path.join(batchDir, 'bundle.json'));
          const state = initialState(batch, bundleSha256, bundle.chunkCount);
          await writeJsonAtomic(path.join(batchDir, 'state.json'), state);
          return { duplicate: false, state };
        });
        jsonResponse(res, 200, {
          ok: true,
          duplicate: result.duplicate,
          batch,
          bundleSha256,
          chunkCount: bundle.chunkCount,
          receivedChunks: result.state.received.map((item) => item.index),
        });
        return;
      }

      if (parts.length === 4 && parts[3] === 'status' && req.method === 'GET') {
        const loaded = await readBundleFromBatch(batchDir, batch);
        if (!loaded) {
          jsonResponse(res, 404, { error: 'not-found' });
          return;
        }
        const bundleSha256 = sha256(loaded.bundleBytes);
        const state = await loadState(batchDir, batch, bundleSha256, loaded.bundle.chunkCount);
        jsonResponse(res, 200, {
          ...publicState(state, loaded.bundle),
          pressure: readPressure(),
        });
        return;
      }

      if (parts.length === 4 && parts[3] === 'finalize' && req.method === 'POST') {
        const outcome = await withBatchLock(batch, async () => {
          const loaded = await readBundleFromBatch(batchDir, batch);
          if (!loaded) return { status: 404, body: { error: 'bundle-required' } };
          const { bundle, bundleBytes } = loaded;
          const state = await loadState(batchDir, batch, sha256(bundleBytes), bundle.chunkCount);
          if (state.status !== 'complete') {
            if (state.received.length !== bundle.chunkCount) {
              return {
                status: 409,
                body: {
                  error: 'incomplete',
                  receivedChunks: state.received.map((item) => item.index),
                  chunkCount: bundle.chunkCount,
                  pressure: readPressure(),
                },
              };
            }
            const ok = await tryExtract({ batchDir, batch, bundle, state, key, hooks });
            if (!ok) {
              return {
                status: 500,
                body: {
                  ...publicState(state, bundle),
                  error: 'extract-failed',
                  message: state.lastError,
                  pressure: readPressure(),
                },
              };
            }
          }
          return { status: 200, body: { ...publicState(state, bundle), pressure: readPressure() } };
        });
        jsonResponse(res, outcome.status, outcome.body);
        return;
      }

      if (parts.length === 5 && parts[3] === 'chunks' && req.method === 'PUT') {
        const index = Number(parts[4]);
        if (!Number.isInteger(index) || index < 0 || String(index) !== parts[4]) {
          jsonResponse(res, 400, { error: 'invalid-chunk-index' });
          return;
        }
        const outcome = await withBatchLock(batch, async () => {
          const loaded = await readBundleFromBatch(batchDir, batch);
          if (!loaded) return { status: 404, body: { error: 'bundle-required' } };
          const { bundle, bundleBytes } = loaded;
          const chunk = bundle.chunks[index];
          if (!chunk) return { status: 404, body: { error: 'chunk-out-of-range' } };
          const state = await loadState(batchDir, batch, sha256(bundleBytes), bundle.chunkCount);
          // 重复 PUT 也先读入并校验请求体长度/摘要，避免不消费请求体导致连接/重试异常。
          const raw = await readBody(req, chunk.ciphertextBytes);
          if (raw.length !== chunk.ciphertextBytes) {
            return { status: 400, body: { error: 'chunk-length-mismatch' } };
          }
          if (sha256(raw) !== chunk.ciphertextSha256) {
            return { status: 400, body: { error: 'chunk-digest-mismatch' } };
          }
          try {
            decryptChunk({
              key,
              batch,
              nonceSeed: bundle.nonceSeed,
              index,
              ciphertext: raw,
              plaintextBytes: chunk.plaintextBytes,
            });
          } catch (err) {
            return { status: 400, body: { error: 'chunk-auth-failed', message: String(err?.message ?? err) } };
          }
          const existing = state.received.find((item) => item.index === index);
          if (existing) {
            // 未收齐时重复分块是幂等成功；全部分块已收但尚未解包完成时触发解包重试。
            if (state.received.length === bundle.chunkCount && state.status !== 'complete') {
              const ok = await tryExtract({ batchDir, batch, bundle, state, key, hooks });
              if (!ok) {
                return {
                  status: 500,
                  body: {
                    ...publicState(state, bundle),
                    error: 'extract-failed',
                    message: state.lastError,
                    duplicate: true,
                    index,
                    pressure: readPressure(),
                  },
                };
              }
            }
            return {
              status: 200,
              body: {
                ...publicState(state, bundle),
                duplicate: true,
                index,
                pressure: readPressure(),
              },
            };
          }
          await fs.mkdir(path.join(batchDir, 'chunks'), { recursive: true, mode: 0o700 });
          const target = chunkPath(batchDir, index);
          const tmp = `${target}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
          await fs.writeFile(tmp, raw, { mode: 0o600 });
          await fs.rename(tmp, target);
          state.received.push({ index, bytes: raw.length, sha256: chunk.ciphertextSha256 });
          state.received.sort((a, b) => a.index - b.index);
          state.receivedBytes = state.received.reduce((sum, item) => sum + item.bytes, 0);
          state.status = 'receiving';
          state.updatedAt = new Date().toISOString();
          await writeJsonAtomic(path.join(batchDir, 'state.json'), state);
          if (state.received.length === bundle.chunkCount) {
            const ok = await tryExtract({ batchDir, batch, bundle, state, key, hooks });
            if (!ok) {
              return {
                status: 500,
                body: {
                  ...publicState(state, bundle),
                  error: 'extract-failed',
                  message: state.lastError,
                  duplicate: false,
                  index,
                  pressure: readPressure(),
                },
              };
            }
          }
          return {
            status: 200,
            body: {
              ...publicState(state, bundle),
              duplicate: false,
              index,
              pressure: readPressure(),
            },
          };
        });
        jsonResponse(res, outcome.status, outcome.body);
        return;
      }

      jsonResponse(res, 405, { error: 'method-not-allowed' });
    } catch (err) {
      const status = err?.status ?? 500;
      if (!res.headersSent) jsonResponse(res, status, { error: 'request-failed', message: String(err?.message ?? err) });
      else res.destroy();
    }
  };

  const server = useTls
    ? https.createServer({ cert: tls.cert, key: tls.key }, (req, res) => void handle(req, res))
    : http.createServer((req, res) => void handle(req, res));

  await new Promise((resolve, reject) => {
    const onError = (err) => reject(err);
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      resolve();
    });
  });
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  const protocol = useTls ? 'https' : 'http';
  const urlHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return {
    server,
    rootDir: root,
    protocol,
    host,
    port: actualPort,
    url: `${protocol}://${urlHost}:${actualPort}`,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
        server.closeAllConnections?.();
      }),
  };
}
