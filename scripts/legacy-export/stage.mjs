// 单个文件的稳定复制与静态/内容分类：复制前后比较 lstat，读取中变化最多重试 2 次。
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import {
  classifyByNameAndHeader,
  createOutOfBoundsScanner,
  isTextLike,
} from './file-rules.mjs';

export const DEFAULT_COPY_RETRIES = 2;

async function pathExists(target) {
  try {
    await fs.lstat(target);
    return true;
  } catch (err) {
    if (err && err.code === 'ENOENT') return false;
    throw err;
  }
}

async function moveFile(source, dest) {
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.rm(dest, { force: true });
  await fs.rename(source, dest);
}

export async function moveToBlob(stageDir, tempOrStagedPath, hash) {
  const blobPath = path.join(stageDir, 'quarantine', hash);
  await fs.mkdir(path.dirname(blobPath), { recursive: true });
  if (path.resolve(tempOrStagedPath) !== path.resolve(blobPath)) {
    if (await pathExists(blobPath)) {
      await fs.rm(tempOrStagedPath, { force: true });
    } else {
      await fs.rename(tempOrStagedPath, blobPath);
    }
  }
  return blobPath;
}

async function readAndCopyFile(absPath, tempPath, hooks, ctx) {
  const before = await fs.lstat(absPath);
  if (before.isSymbolicLink() || !before.isFile()) {
    return { special: before.isSymbolicLink() ? 'symlink' : 'not-file' };
  }
  const hash = createHash('sha256');
  const headChunks = [];
  let headLen = 0;
  let bytesRead = 0;
  const inHandle = await fs.open(absPath, 'r');
  const outHandle = await fs.open(tempPath, 'w');
  try {
    const buffer = Buffer.allocUnsafe(64 * 1024);
    for (;;) {
      const { bytesRead: n } = await inHandle.read(buffer, 0, buffer.length, null);
      if (n === 0) break;
      const chunk = buffer.subarray(0, n);
      bytesRead += n;
      hash.update(chunk);
      if (headLen < 8192) {
        const take = Math.min(8192 - headLen, n);
        headChunks.push(Buffer.from(chunk.subarray(0, take)));
        headLen += take;
      }
      await outHandle.write(chunk, 0, n);
    }
  } finally {
    await inHandle.close();
    await outHandle.close();
  }
  await hooks?.afterFileRead?.({ ...ctx, attempt: ctx.attempt });
  const after = await fs.lstat(absPath);
  const stable =
    after.isFile() &&
    !after.isSymbolicLink() &&
    after.size === before.size &&
    after.mtimeMs === before.mtimeMs &&
    after.ino === before.ino &&
    bytesRead === before.size;
  return {
    stable,
    sha256: hash.digest('hex'),
    head: Buffer.concat(headChunks),
    stat: { size: before.size, mtimeMs: before.mtimeMs, ino: before.ino },
  };
}

async function scanFileReferences(relWithinWork, filePath) {
  const scanner = createOutOfBoundsScanner(relWithinWork);
  const decoder = new StringDecoder('utf8');
  const handle = await fs.open(filePath, 'r');
  try {
    const buffer = Buffer.allocUnsafe(64 * 1024);
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      scanner.update(decoder.write(buffer.subarray(0, bytesRead)));
    }
    scanner.update(decoder.end());
  } finally {
    await handle.close();
  }
  return scanner.finish();
}

export async function processRegularFile({
  absPath,
  relWithinWork,
  storageRel,
  role,
  workId,
  slug,
  stageDir,
  hooks,
  maxRetries = DEFAULT_COPY_RETRIES,
  scanReferences = true,
}) {
  const tmpDir = path.join(stageDir, 'tmp');
  await fs.mkdir(tmpDir, { recursive: true });
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const tempPath = path.join(tmpDir, `${randomUUID()}.part`);
    let copied;
    try {
      copied = await readAndCopyFile(absPath, tempPath, hooks, {
        absPath,
        relPath: relWithinWork,
        storageRel,
        role,
        attempt,
      });
    } catch (err) {
      await fs.rm(tempPath, { force: true });
      if (err && err.code === 'ENOENT') {
        return {
          record: {
            storageRel,
            path: storageRel,
            role,
            relWithinWork,
            workId,
            slug,
            kind: 'missing',
            reason: 'vanished-during-export',
            size: null,
            sha256: null,
            stagedPath: null,
            retries: attempt,
            stat: null,
          },
          changed: true,
        };
      }
      throw err;
    }
    if (copied.special) {
      await fs.rm(tempPath, { force: true });
      return {
        record: {
          storageRel,
          path: storageRel,
          role,
          relWithinWork,
          workId,
          slug,
          kind: 'out-of-bounds',
          reason: copied.special === 'symlink' ? 'symlink' : 'not-regular-file',
          size: null,
          sha256: null,
          stagedPath: null,
          retries: 0,
          stat: null,
        },
        changed: true,
      };
    }
    if (!copied.stable) {
      await fs.rm(tempPath, { force: true });
      continue;
    }

    let suspicious = classifyByNameAndHeader(relWithinWork, copied.head);
    let refs = [];
    if (!suspicious && scanReferences && isTextLike(relWithinWork)) {
      // 流式读取暂存副本，超过 2 MiB 的 HTML/JS/CSS/JSON 与 .vue/.ts/.yaml 等同样完整扫描。
      refs = await scanFileReferences(relWithinWork, tempPath);
      if (refs.length > 0) suspicious = { kind: 'out-of-bounds', reason: 'out-of-bounds-reference' };
    }
    if (suspicious) {
      const blobPath = await moveToBlob(stageDir, tempPath, copied.sha256);
      return {
        record: {
          storageRel,
          path: storageRel,
          role,
          relWithinWork,
          workId,
          slug,
          kind: suspicious.kind,
          reason: suspicious.reason,
          detail: refs[0] ?? null,
          size: copied.stat.size,
          sha256: copied.sha256,
          stagedPath: blobPath,
          retries: attempt,
          stat: copied.stat,
        },
        changed: true,
      };
    }
    const stagedPath = path.join(stageDir, 'files', ...storageRel.split('/'));
    await moveFile(tempPath, stagedPath);
    return {
      record: {
        storageRel,
        path: storageRel,
        role,
        relWithinWork,
        workId,
        slug,
        size: copied.stat.size,
        sha256: copied.sha256,
        stagedPath,
        retries: attempt,
        stat: copied.stat,
      },
      changed: true,
    };
  }
  return {
    record: {
      storageRel,
      path: storageRel,
      role,
      relWithinWork,
      workId,
      slug,
      kind: 'changed-during-export',
      reason: 'changed-during-export',
      size: null,
      sha256: null,
      stagedPath: null,
      retries: maxRetries,
      stat: null,
    },
    changed: true,
  };
}
