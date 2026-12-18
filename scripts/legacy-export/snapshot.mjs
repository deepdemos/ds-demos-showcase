// 旧站 SQLite 只读快照：只打开源库做 VACUUM INTO，绝不在源目录写任何文件。
//
// 为什么用 VACUUM INTO 而不是直接复制 .sqlite：旧站使用 WAL。直接复制主库文件会漏掉
// 尚未 checkpoint 的已提交记录；VACUUM INTO 在同一个读事务里取出包括 WAL 在内的
// 一致性视图，并生成一份不依赖 -wal/-shm 的独立快照文件。
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** 把单引号转义成 SQLite 字符串字面量；路径只来自调用方参数，不是网络输入。 */
function sqlQuote(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

async function statOrNull(file) {
  try {
    const st = await fs.stat(file);
    return {
      present: true,
      size: st.size,
      mtimeMs: Math.round(st.mtimeMs),
    };
  } catch (err) {
    if (err && err.code === 'ENOENT') return { present: false, size: 0, mtimeMs: null };
    throw err;
  }
}

export async function sha256File(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

/**
 * 采集一份独立快照并记录源时间/源库状态。
 * 返回值里的 path 只给本次进程内的临时工作区用，不进入对外报告。
 */
export async function captureSnapshot({ sqlitePath, destPath, label = 'snapshot' }) {
  const resolvedSource = path.resolve(sqlitePath);
  const resolvedDest = path.resolve(destPath);
  const sourceStat = await statOrNull(resolvedSource);
  if (!sourceStat.present) {
    throw new Error(`旧站数据库不存在：${resolvedSource}`);
  }
  if (!sourceStat.size) {
    throw new Error(`旧站数据库是空文件：${resolvedSource}`);
  }
  // 快照只能写进私有临时区，不能落在源库旁边覆盖源文件。
  if (resolvedDest === resolvedSource) {
    throw new Error('快照目标不能与源数据库相同');
  }
  await fs.mkdir(path.dirname(resolvedDest), { recursive: true });
  await fs.rm(resolvedDest, { force: true });

  const walPath = `${resolvedSource}-wal`;
  const shmPath = `${resolvedSource}-shm`;
  const walBefore = await statOrNull(walPath);
  const shmBefore = await statOrNull(shmPath);

  const capturedAt = new Date().toISOString();
  const ro = new DatabaseSync(resolvedSource, { readOnly: true });
  let journalMode = 'unknown';
  try {
    // busy_timeout 只改连接内设置，不写源库；源站写入期间尽量等待而不是立刻报错。
    try {
      ro.exec('PRAGMA busy_timeout = 5000');
    } catch {
      // 个别 SQLite 构建不允许在只读连接设置 busy_timeout，不影响主流程。
    }
    try {
      journalMode = ro.prepare('PRAGMA journal_mode').get()?.journal_mode ?? 'unknown';
    } catch {
      journalMode = 'unknown';
    }
    ro.exec(`VACUUM INTO ${sqlQuote(resolvedDest)}`);
  } finally {
    ro.close();
  }

  const walAfter = await statOrNull(walPath);
  const destStat = await fs.stat(resolvedDest);
  const sha256 = await sha256File(resolvedDest);

  return {
    label,
    path: resolvedDest,
    capturedAt,
    size: destStat.size,
    sha256,
    source: {
      dbSize: sourceStat.size,
      dbMtimeMs: sourceStat.mtimeMs,
      journalMode,
      walPresent: walBefore.present || walAfter.present,
      walSize: Math.max(walBefore.size, walAfter.size),
      walMtimeMs: walAfter.mtimeMs ?? walBefore.mtimeMs,
      walChangedDuringCapture: walBefore.size !== walAfter.size,
      shmPresent: shmBefore.present,
    },
  };
}
