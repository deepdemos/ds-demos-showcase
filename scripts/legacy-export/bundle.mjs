// 加密批次包：明文归档 → 256 KiB 分块 AES-256-GCM；外层 bundle.json 只放传输所需元数据。
//
// 外层 bundle.json 不包含文件名、标题、跳过路径等业务内容；完整清单 manifest.json
// 在加密载荷里，只有持有 32 字节密钥的接收端才能解开。
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

export const BUNDLE_FORMAT = 'legacy-export-bundle/v1';
export const MANIFEST_FORMAT = 'legacy-export-manifest/v1';
export const DEFAULT_CHUNK_SIZE = 256 * 1024;
export const KEY_BYTES = 32;
export const GCM_TAG_BYTES = 16;
export const ARCHIVE_MAGIC = Buffer.from('LEGX1\n', 'utf8');

const SAFE_BATCH = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const ARCHIVE_PATH_PATTERNS = [
  /^manifest\.json$/,
  /^data\/[A-Za-z0-9_-]+\.jsonl$/,
  /^files\/(?!.*(?:^|\/)\.\.(?:\/|$))[^\0]+$/,
  /^quarantine\/blobs\/[0-9a-f]{64}$/,
];

export function isValidBatchId(batch) {
  return typeof batch === 'string' && SAFE_BATCH.test(batch);
}

export function isValidArchivePath(value) {
  if (typeof value !== 'string' || !value || value.includes('\\') || value.includes('\0')) return false;
  if (value.startsWith('/') || value.split('/').some((part) => part === '..' || part === '.' || part === '')) {
    return false;
  }
  if (value.length > 1024) return false;
  return ARCHIVE_PATH_PATTERNS.some((pattern) => pattern.test(value));
}

/** 支持原始 32 字节密钥文件，或 64 位十六进制文本；环境变量按文本解析。 */
export function parseKeyMaterial(material, sourceLabel = '密钥') {
  const raw = Buffer.isBuffer(material) ? material : Buffer.from(String(material), 'utf8');
  const trimmed = raw.toString('utf8').trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) return Buffer.from(trimmed, 'hex');
  if (raw.length === KEY_BYTES) return Buffer.from(raw);
  throw new Error(`${sourceLabel}必须是 32 字节原始密钥或 64 位十六进制字符串`);
}

export async function loadKey({ keyFile, envKey } = {}) {
  if (keyFile) {
    return parseKeyMaterial(await fs.readFile(keyFile), '密钥文件');
  }
  if (envKey) return parseKeyMaterial(envKey, '环境变量密钥');
  throw new Error('缺少密钥：请提供 --key-file 或设置环境变量 LEGACY_EXPORT_KEY');
}

export function keyIdOf(key) {
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

function deriveNonce(key, nonceSeed, index) {
  const seed = Buffer.isBuffer(nonceSeed) ? nonceSeed : Buffer.from(nonceSeed, 'base64');
  const counter = Buffer.alloc(4);
  counter.writeUInt32BE(index, 0);
  return createHmac('sha256', key)
    .update(seed)
    .update(counter)
    .update('legx-nonce-v1')
    .digest()
    .subarray(0, 12);
}

function chunkAad(batch, index, plaintextBytes) {
  return Buffer.from(`${BUNDLE_FORMAT}|${batch}|${index}|${plaintextBytes}`, 'utf8');
}

export function encryptChunk({ key, batch, nonceSeed, index, plaintext }) {
  const nonce = deriveNonce(key, nonceSeed, index);
  const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: GCM_TAG_BYTES });
  cipher.setAAD(chunkAad(batch, index, plaintext.length));
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([encrypted, cipher.getAuthTag()]);
}

export function decryptChunk({ key, batch, nonceSeed, index, ciphertext, plaintextBytes }) {
  if (!Buffer.isBuffer(ciphertext) || ciphertext.length !== plaintextBytes + GCM_TAG_BYTES) {
    throw new Error(`分块 ${index} 长度不符`);
  }
  const nonce = deriveNonce(key, nonceSeed, index);
  const data = ciphertext.subarray(0, ciphertext.length - GCM_TAG_BYTES);
  const tag = ciphertext.subarray(ciphertext.length - GCM_TAG_BYTES);
  const decipher = createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: GCM_TAG_BYTES });
  decipher.setAAD(chunkAad(batch, index, plaintextBytes));
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(data), decipher.final()]);
  } catch {
    throw new Error(`分块 ${index} 认证失败（密钥、序号或内容被篡改）`);
  }
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function chunkFileName(index) {
  return `${String(index).padStart(6, '0')}.bin`;
}

function bundledChunkPath(index) {
  return `chunks/${chunkFileName(index)}`;
}

function serializeEntryHeader(header) {
  const bytes = Buffer.from(JSON.stringify(header), 'utf8');
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32BE(bytes.length, 0);
  return { bytes, framed: Buffer.concat([prefix, bytes]) };
}

/** 流式把归档条目写成分块密文；缓冲区最多持有 chunkSize 的明文。 */
export class PackageWriter {
  constructor({ outDir, batch, key, chunkSize = DEFAULT_CHUNK_SIZE, nonceSeed, createdAt }) {
    if (!isValidBatchId(batch)) throw new Error(`非法批次名：${batch}`);
    if (!Buffer.isBuffer(key) || key.length !== KEY_BYTES) throw new Error('AES-256-GCM 密钥必须 32 字节');
    this.outDir = path.resolve(outDir);
    this.batch = batch;
    this.key = Buffer.from(key);
    this.chunkSize = chunkSize;
    this.createdAt = createdAt ?? new Date().toISOString();
    this.nonceSeed = nonceSeed ?? randomBytes(16);
    this.stagingDir = path.join(this.outDir, `.${batch}.tmp-${randomUUID()}`);
    this.finalDir = path.join(this.outDir, batch);
    this.buffers = [];
    this.bufferedLen = 0;
    this.chunkIndex = 0;
    this.chunks = [];
    this.plaintextBytes = 0;
    this.plaintextHash = createHash('sha256');
    this.started = false;
    this.finished = false;
  }

  async start() {
    if (this.started) return this;
    const exists = await fs.access(this.finalDir).then(() => true, () => false);
    if (exists) throw new Error(`批次包已存在，拒绝覆盖：${this.finalDir}`);
    await fs.mkdir(path.join(this.stagingDir, 'chunks'), { recursive: true, mode: 0o700 });
    this.started = true;
    return this;
  }

  async write(buffer) {
    if (!this.started) await this.start();
    if (this.finished) throw new Error('PackageWriter 已结束');
    if (!buffer || buffer.length === 0) return;
    const copy = Buffer.from(buffer);
    this.plaintextHash.update(copy);
    this.plaintextBytes += copy.length;
    this.buffers.push(copy);
    this.bufferedLen += copy.length;
    while (this.bufferedLen >= this.chunkSize) await this.#emitChunk(this.chunkSize);
  }

  async #takePrefix(length) {
    const out = Buffer.allocUnsafe(length);
    let offset = 0;
    while (offset < length) {
      const head = this.buffers[0];
      const need = length - offset;
      if (head.length <= need) {
        head.copy(out, offset);
        offset += head.length;
        this.buffers.shift();
      } else {
        head.copy(out, offset, 0, need);
        this.buffers[0] = head.subarray(need);
        offset += need;
      }
    }
    this.bufferedLen -= length;
    return out;
  }

  async #emitChunk(length) {
    const plaintext = await this.#takePrefix(length);
    const index = this.chunkIndex;
    const ciphertext = encryptChunk({
      key: this.key,
      batch: this.batch,
      nonceSeed: this.nonceSeed,
      index,
      plaintext,
    });
    const dest = path.join(this.stagingDir, 'chunks', chunkFileName(index));
    await fs.writeFile(dest, ciphertext, { mode: 0o600 });
    this.chunks.push({
      index,
      plaintextBytes: plaintext.length,
      ciphertextBytes: ciphertext.length,
      ciphertextSha256: sha256(ciphertext),
    });
    this.chunkIndex += 1;
  }

  async writeEntry({ archivePath, content, filePath, sha256: expectedSha, size: expectedSize }) {
    if (!isValidArchivePath(archivePath)) throw new Error(`非法归档路径：${archivePath}`);
    if (content !== undefined) {
      const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
      const header = serializeEntryHeader({
        path: archivePath,
        size: buf.length,
        sha256: expectedSha ?? sha256(buf),
      });
      await this.write(header.framed);
      await this.write(buf);
      return;
    }
    if (!filePath) throw new Error('writeEntry 需要 content 或 filePath');
    const fileStat = await fs.stat(filePath);
    if (fileStat.size !== expectedSize) throw new Error(`暂存文件大小变化：${archivePath}`);
    const header = serializeEntryHeader({
      path: archivePath,
      size: expectedSize,
      sha256: expectedSha,
    });
    await this.write(header.framed);
    const hash = createHash('sha256');
    let written = 0;
    for await (const chunk of createReadStream(filePath)) {
      hash.update(chunk);
      written += chunk.length;
      await this.write(chunk);
    }
    if (written !== expectedSize || hash.digest('hex') !== expectedSha) {
      throw new Error(`暂存文件摘要变化：${archivePath}`);
    }
  }

  async finish({ report } = {}) {
    if (!this.started) await this.start();
    if (this.finished) throw new Error('PackageWriter 已结束');
    if (this.bufferedLen > 0) await this.#emitChunk(this.bufferedLen);
    const bundle = {
      format: BUNDLE_FORMAT,
      batch: this.batch,
      createdAt: this.createdAt,
      keyId: keyIdOf(this.key),
      chunkSize: this.chunkSize,
      chunkCount: this.chunks.length,
      plaintextBytes: this.plaintextBytes,
      plaintextSha256: this.plaintextHash.digest('hex'),
      ciphertextBytes: this.chunks.reduce((sum, item) => sum + item.ciphertextBytes, 0),
      nonceSeed: this.nonceSeed.toString('base64'),
      chunks: this.chunks,
      report: report ?? null,
    };
    await fs.writeFile(
      path.join(this.stagingDir, 'bundle.json'),
      `${JSON.stringify(bundle, null, 2)}\n`,
      { mode: 0o600 },
    );
    await fs.rename(this.stagingDir, this.finalDir);
    this.finished = true;
    return { packageDir: this.finalDir, bundle };
  }

  async abort() {
    if (this.started && !this.finished) await fs.rm(this.stagingDir, { recursive: true, force: true });
  }
}

export async function readBundle(packageDir) {
  const dir = path.resolve(packageDir);
  const bundlePath = path.join(dir, 'bundle.json');
  const text = await fs.readFile(bundlePath, 'utf8');
  const bundle = JSON.parse(text);
  validateBundle(bundle);
  return { bundle, bundlePath, bundleBytes: Buffer.from(text, 'utf8') };
}

export function validateBundle(bundle) {
  if (!bundle || bundle.format !== BUNDLE_FORMAT) throw new Error('不支持的批次包格式');
  if (!isValidBatchId(bundle.batch)) throw new Error('批次包批次名非法');
  if (!/^[0-9a-f]{16}$/.test(bundle.keyId ?? '')) throw new Error('批次包密钥指纹非法');
  if (!Number.isInteger(bundle.chunkSize) || bundle.chunkSize <= 0 || bundle.chunkSize > 16 * 1024 * 1024) {
    throw new Error('批次包分块大小非法');
  }
  if (!Array.isArray(bundle.chunks) || bundle.chunks.length === 0) throw new Error('批次包没有分块');
  if (bundle.chunkCount !== bundle.chunks.length) throw new Error('批次包分块数量不一致');
  if (typeof bundle.nonceSeed !== 'string' || Buffer.from(bundle.nonceSeed, 'base64').length !== 16) {
    throw new Error('批次包 nonceSeed 非法');
  }
  if (!/^[0-9a-f]{64}$/.test(bundle.plaintextSha256 ?? '')) throw new Error('批次包明文摘要非法');
  let totalPlain = 0;
  let totalCipher = 0;
  for (let i = 0; i < bundle.chunks.length; i += 1) {
    const chunk = bundle.chunks[i];
    if (!chunk || chunk.index !== i) throw new Error('批次包分块序号不连续');
    if (!Number.isInteger(chunk.plaintextBytes) || chunk.plaintextBytes <= 0 || chunk.plaintextBytes > bundle.chunkSize) {
      throw new Error('批次包分块明文长度非法');
    }
    if (chunk.ciphertextBytes !== chunk.plaintextBytes + GCM_TAG_BYTES) throw new Error('批次包分块密文长度非法');
    if (!/^[0-9a-f]{64}$/.test(chunk.ciphertextSha256 ?? '')) throw new Error('批次包分块摘要非法');
    totalPlain += chunk.plaintextBytes;
    totalCipher += chunk.ciphertextBytes;
  }
  if (totalPlain !== bundle.plaintextBytes) throw new Error('批次包明文总字节不一致');
  if (totalCipher !== bundle.ciphertextBytes) throw new Error('批次包密文总字节不一致');
  return bundle;
}

/** 顺序读取密文分块、校验摘要与 GCM 认证，产出明文分块。 */
export async function* decryptBundleChunks({ packageDir, bundle, key, verifyCiphertext = true }) {
  if (keyIdOf(key) !== bundle.keyId) throw new Error('密钥与批次包 keyId 不匹配');
  const plainHash = createHash('sha256');
  let total = 0;
  for (const chunk of bundle.chunks) {
    const file = path.join(packageDir, bundledChunkPath(chunk.index));
    const fileStat = await fs.stat(file);
    if (fileStat.size !== chunk.ciphertextBytes) {
      throw new Error(`分块 ${chunk.index} 密文长度不匹配`);
    }
    const ciphertext = await fs.readFile(file);
    if (verifyCiphertext && sha256(ciphertext) !== chunk.ciphertextSha256) {
      throw new Error(`分块 ${chunk.index} 密文摘要不匹配`);
    }
    const plaintext = decryptChunk({
      key,
      batch: bundle.batch,
      nonceSeed: bundle.nonceSeed,
      index: chunk.index,
      ciphertext,
      plaintextBytes: chunk.plaintextBytes,
    });
    plainHash.update(plaintext);
    total += plaintext.length;
    yield plaintext;
  }
  if (total !== bundle.plaintextBytes || plainHash.digest('hex') !== bundle.plaintextSha256) {
    throw new Error('批次包明文总摘要不匹配');
  }
}

class ByteStream {
  constructor(iterator) {
    this.iterator = iterator;
    this.chunks = [];
    this.length = 0;
    this.done = false;
  }

  async #pull() {
    if (this.done) return false;
    const next = await this.iterator.next();
    if (next.done) {
      this.done = true;
      return false;
    }
    if (next.value.length > 0) {
      this.chunks.push(next.value);
      this.length += next.value.length;
    }
    return true;
  }

  async ensure(n) {
    while (this.length < n && !this.done) await this.#pull();
    return this.length >= n;
  }

  async readExact(n) {
    if (!(await this.ensure(n))) throw new Error('归档流提前结束');
    const out = Buffer.allocUnsafe(n);
    let offset = 0;
    while (offset < n) {
      const head = this.chunks[0];
      const need = n - offset;
      if (head.length <= need) {
        head.copy(out, offset);
        offset += head.length;
        this.chunks.shift();
      } else {
        head.copy(out, offset, 0, need);
        this.chunks[0] = head.subarray(need);
        offset += need;
      }
    }
    this.length -= n;
    return out;
  }

  async *streamExact(n, onChunk) {
    let remaining = n;
    while (remaining > 0) {
      if (this.length === 0 && !(await this.#pull())) throw new Error('归档流提前结束');
      const head = this.chunks[0];
      const take = Math.min(head.length, remaining);
      const piece = head.subarray(0, take);
      if (take === head.length) this.chunks.shift();
      else this.chunks[0] = head.subarray(take);
      this.length -= take;
      remaining -= take;
      if (onChunk) await onChunk(piece);
      yield piece;
    }
  }

  async assertAtEnd() {
    while (await this.#pull()) {
      // 继续拉到流末尾
    }
    if (this.length !== 0) throw new Error('归档流末尾有多余字节');
  }
}

/**
 * 在目标隔离目录里解开批次包。先写临时目录，完整校验通过后再原子改名；
 * 条目路径只允许清单/数据/文件/隔离 blob 四类，防止路径穿越写出去。
 */
export async function extractPackage({ packageDir, key, destDir, force = false }) {
  const { bundle } = await readBundle(packageDir);
  if (!key || key.length !== KEY_BYTES) throw new Error('解包需要 32 字节密钥');
  const finalDir = path.resolve(destDir);
  if (!force) {
    const exists = await fs.access(finalDir).then(() => true, () => false);
    if (exists) throw new Error(`解包目标已存在：${finalDir}`);
  }
  const tempDir = path.join(path.dirname(finalDir), `.${path.basename(finalDir)}.tmp-${randomUUID()}`);
  await fs.mkdir(tempDir, { recursive: true });
  try {
    const iterator = decryptBundleChunks({ packageDir, bundle, key })[Symbol.asyncIterator]();
    const stream = new ByteStream(iterator);
    const magic = await stream.readExact(ARCHIVE_MAGIC.length);
    if (!magic.equals(ARCHIVE_MAGIC)) throw new Error('归档魔数不匹配');
    const seen = new Set();
    const entries = [];
    let manifest = null;
    let manifestSha256 = null;
    for (;;) {
      if (stream.length === 0 && stream.done) break;
      if (!(await stream.ensure(1))) break;
      const lengthBuf = await stream.readExact(4);
      const headerLen = lengthBuf.readUInt32BE(0);
      if (headerLen <= 0 || headerLen > 64 * 1024) throw new Error('归档条目头长度非法');
      const header = JSON.parse((await stream.readExact(headerLen)).toString('utf8'));
      if (!header || typeof header.path !== 'string' || !isValidArchivePath(header.path)) {
        throw new Error('归档条目路径非法');
      }
      if (seen.has(header.path)) throw new Error(`归档条目重复：${header.path}`);
      seen.add(header.path);
      if (!Number.isInteger(header.size) || header.size < 0 || header.size > bundle.plaintextBytes) {
        throw new Error(`归档条目大小非法：${header.path}`);
      }
      if (!/^[0-9a-f]{64}$/.test(header.sha256 ?? '')) throw new Error(`归档条目摘要非法：${header.path}`);
      const target = path.join(tempDir, ...header.path.split('/'));
      if (!path.resolve(target).startsWith(path.resolve(tempDir) + path.sep)) {
        throw new Error('归档条目越界');
      }
      await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      const handle = await fs.open(target, 'wx', 0o600);
      const hash = createHash('sha256');
      let written = 0;
      try {
        for await (const piece of stream.streamExact(header.size)) {
          hash.update(piece);
          written += piece.length;
          await handle.write(piece, 0, piece.length);
        }
      } finally {
        await handle.close();
      }
      if (written !== header.size || hash.digest('hex') !== header.sha256) {
        throw new Error(`归档条目摘要不匹配：${header.path}`);
      }
      entries.push({ path: header.path, size: header.size, sha256: header.sha256 });
      if (header.path === 'manifest.json') {
        manifestSha256 = header.sha256;
        manifest = JSON.parse(await fs.readFile(target, 'utf8'));
        if (manifest?.format !== MANIFEST_FORMAT) throw new Error('清单格式不匹配');
        if (manifest?.batch !== bundle.batch) throw new Error('清单批次与批次包不一致');
      }
    }
    await stream.assertAtEnd();
    if (!manifest) throw new Error('批次包缺少 manifest.json');
    if (force) await fs.rm(finalDir, { recursive: true, force: true });
    await fs.rename(tempDir, finalDir);
    return {
      bundle,
      manifest,
      manifestSha256,
      entries,
      extractedDir: finalDir,
    };
  } catch (err) {
    await fs.rm(tempDir, { recursive: true, force: true });
    throw err;
  }
}
