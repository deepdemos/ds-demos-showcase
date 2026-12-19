// 只读目录元数据扫描：只列目录项/lstat，不读文件内容，用于低负载收集与第二轮重核。
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  classifyTopLevelEntry,
  excludedDirReason,
  excludedFileReason,
  normalizeRelativePath,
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

/**
 * 从可信存储根开始逐层 lstat 路径组件：任何一层（作品目录、files/、media/ 等）
 * 是符号链接/junction 都立即返回 link，绝不跟随目标；不存在/非目录也显式返回。
 */
export async function inspectPathComponents(worksRoot, relPath) {
  const normalized = normalizeRelativePath(relPath);
  if (!normalized) return { invalid: true, rel: String(relPath ?? '') };
  const segments = normalized.split('/');
  let current = path.resolve(worksRoot);
  for (let index = 0; index < segments.length; index += 1) {
    current = path.join(current, segments[index]);
    const rel = segments.slice(0, index + 1).join('/');
    let stat;
    try {
      stat = await fs.lstat(current);
    } catch (err) {
      if (err && err.code === 'ENOENT') return { missing: true, rel, abs: current };
      throw err;
    }
    if (stat.isSymbolicLink()) return { link: true, rel, abs: current };
    if (index < segments.length - 1 && !stat.isDirectory()) {
      return { notDirectory: true, rel, abs: current };
    }
    if (index === segments.length - 1) {
      return { ok: true, rel, abs: current, stat };
    }
  }
  return { invalid: true, rel: String(relPath ?? '') };
}

export async function listSiblingSkipped(worksRoot, slug) {
  const workPath = await inspectPathComponents(worksRoot, `demos/${slug}`);
  if (!workPath.ok || !workPath.stat.isDirectory()) return [];
  const skipped = [];
  let entries;
  try {
    entries = await fs.readdir(workPath.abs, { withFileTypes: true });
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
      // 每一个条目都重新 lstat：Windows junction 在 dirent 上未必可靠标记为 symlink。
      const stat = await fs.lstat(abs);
      if (stat.isSymbolicLink()) {
        symlinks.push({ rel, abs, storageRel });
        continue;
      }
      if (stat.isDirectory()) {
        const reason = excludedDirReason(entry.name);
        if (reason) skipped.push({ path: storageRel, reason, kind: 'dir' });
        else await walk(abs, rel);
        continue;
      }
      if (stat.isFile()) {
        const reason = excludedFileReason(rel);
        if (reason) {
          skipped.push({ path: storageRel, reason, kind: 'file' });
          continue;
        }
        regular.push({
          rel,
          abs,
          storageRel,
          stat: { size: stat.size, mtimeMs: stat.mtimeMs, ino: stat.ino },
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
