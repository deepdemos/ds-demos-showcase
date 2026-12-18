// 只读目录元数据扫描：只列目录项/lstat，不读文件内容，用于低负载收集与第二轮重核。
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  classifyTopLevelEntry,
  excludedDirReason,
  excludedFileReason,
  normalizeRelativePath,
} from './file-rules.mjs';

/** 归一化作品入口路径；兼容旧库把 demos/<slug>/files/ 前缀写进 entry_file 的情况。 */
export function normalizeEntryRel(demo, slug) {
  const raw = demo.entry_file;
  if (typeof raw !== 'string' || raw.length === 0) {
    return { error: 'missing-entry', detail: String(raw ?? '') };
  }
  const normalized = normalizeRelativePath(raw);
  if (!normalized) return { error: 'out-of-bounds-entry', detail: raw };
  const ownPrefix = `demos/${slug}/files/`;
  if (normalized.startsWith(ownPrefix)) return { rel: normalized.slice(ownPrefix.length) };
  if (normalized.startsWith('demos/') || normalized.startsWith('media/')) {
    return { error: 'out-of-bounds-entry', detail: raw };
  }
  return { rel: normalized };
}

export async function listSiblingSkipped(worksRoot, slug) {
  const workDir = path.join(worksRoot, 'demos', slug);
  const skipped = [];
  let entries;
  try {
    entries = await fs.readdir(workDir, { withFileTypes: true });
  } catch (err) {
    if (err && err.code === 'ENOENT') return skipped;
    throw err;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name === 'files') continue;
    skipped.push({
      path: `demos/${slug}/${entry.name}`,
      reason: excludedDirReason(entry.name) ?? 'unrelated',
      kind: entry.isDirectory() ? 'dir' : 'file',
    });
  }
  return skipped;
}

export async function walkWorkTree({ filesDir, slug }) {
  const regular = [];
  const symlinks = [];
  const skipped = [];
  const walk = async (absDir, relPrefix) => {
    const entries = await fs.readdir(absDir, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const abs = path.join(absDir, entry.name);
      const storageRel = `demos/${slug}/files/${rel}`;
      if (entry.isSymbolicLink()) {
        symlinks.push({ rel, abs, storageRel });
        continue;
      }
      if (entry.isDirectory()) {
        const reason = excludedDirReason(entry.name);
        if (reason) skipped.push({ path: storageRel, reason, kind: 'dir' });
        else await walk(abs, rel);
        continue;
      }
      if (entry.isFile()) {
        const reason = excludedFileReason(rel);
        if (reason) {
          skipped.push({ path: storageRel, reason, kind: 'file' });
          continue;
        }
        const st = await fs.lstat(abs);
        regular.push({
          rel,
          abs,
          storageRel,
          stat: { size: st.size, mtimeMs: st.mtimeMs, ino: st.ino },
        });
        continue;
      }
      skipped.push({ path: storageRel, reason: 'special-file', kind: 'file' });
    }
  };
  await walk(filesDir, '');
  return { regular, symlinks, skipped };
}

/** 仓库存储根下顶层目录的跳过清单：只列一级，不进入被排除目录，保证低负载。 */
export async function listTopLevelSkipped(worksRoot) {
  const skipped = [];
  let entries;
  try {
    entries = await fs.readdir(worksRoot, { withFileTypes: true });
  } catch (err) {
    if (err && err.code === 'ENOENT') return skipped;
    throw err;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name === 'demos' || entry.name === 'media') continue;
    skipped.push({
      path: entry.name,
      reason: classifyTopLevelEntry(entry.name),
      kind: entry.isDirectory() ? 'dir' : 'file',
    });
  }
  return skipped;
}
