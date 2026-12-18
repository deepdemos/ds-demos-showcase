// 只读目录元数据扫描：只列目录项/lstat，不读文件内容，用于低负载收集与第二轮重核。
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  classifyTopLevelEntry,
  excludedDirReason,
  excludedFileReason,
} from './file-rules.mjs';

/**
 * 旧栈 demos 没有 entry_file 列：按旧栈文档 Demo域类图与数据结构.md §4.2 推断入口要求。
 * 只有 web 要求 files/ 根下 index.html（single_file=svg 时优先 index.svg）；
 * zip 是任意 zip、不要求根 index（只要求至少一个可导出文件）；
 * link 与 image 不创建 files/ 目录（link 导出 external_url，image 按封面媒体收集）。
 */
export function entryRequirement(demo) {
  if (demo.demo_type === 'link' || demo.demo_type === 'image') return { kind: 'none' };
  if (demo.demo_type === 'zip') return { kind: 'any-file' };
  return {
    kind: 'candidates',
    candidates: demo.single_file === 'svg' ? ['index.svg', 'index.html'] : ['index.html', 'index.svg'],
  };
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
