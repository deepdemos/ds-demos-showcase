// 只读收集要导出的文件：按规则排除/隔离，稳定复制进私有临时区并算摘要，第二轮按 stat 重核。
import fs from 'node:fs/promises';
import path from 'node:path';
import { normalizeRelativePath } from './file-rules.mjs';
import {
  listSiblingSkipped,
  normalizeEntryRel,
  walkWorkTree,
} from './scan.mjs';
import {
  DEFAULT_COPY_RETRIES,
  moveToBlob,
  processRegularFile,
} from './stage.mjs';

export { DEFAULT_COPY_RETRIES };
export { listTopLevelSkipped } from './scan.mjs';

function createEmptyState(demo) {
  return {
    workId: demo.id,
    slug: demo.slug,
    siblingSkipped: [],
    skipped: [],
    missing: [],
    files: [],
    quarantined: [],
    workQuarantine: null,
  };
}

async function demoteWorkToQuarantine(state, stageDir, workQuarantine) {
  if (state.workQuarantine) return;
  state.workQuarantine = workQuarantine;
  const demoted = [];
  for (const file of state.files) {
    let stagedPath = file.stagedPath;
    if (stagedPath && file.sha256) {
      stagedPath = await moveToBlob(stageDir, stagedPath, file.sha256);
    }
    demoted.push({
      ...file,
      kind: 'work-quarantined',
      reason: workQuarantine.reason,
      detail: workQuarantine.detail ?? null,
      stagedPath,
    });
  }
  state.files = [];
  if (demoted.length > 0) state.quarantined.push(...demoted);
}

async function finalizeEntry(state, entryRel, stageDir) {
  if (state.workQuarantine || !entryRel) return;
  if (state.files.some((file) => file.role === 'work-file' && file.relWithinWork === entryRel)) return;
  const hit = state.quarantined.find(
    (item) => item.role === 'work-file' && item.relWithinWork === entryRel,
  );
  const reason = hit
    ? hit.kind === 'changed-during-export'
      ? 'entry-unstable'
      : 'entry-quarantined'
    : 'missing-entry';
  await demoteWorkToQuarantine(state, stageDir, {
    kind: hit?.kind === 'out-of-bounds' ? 'out-of-bounds' : 'work-quarantined',
    reason,
    detail: entryRel,
  });
}

async function collectMedia(state, demo, { worksRoot, stageDir, hooks, maxRetries }) {
  const fields = [
    ['cover_path', 'cover', 'missing-cover'],
    ['thumbnail_path', 'thumbnail', 'missing-thumbnail'],
  ];
  for (const [field, role, missingReason] of fields) {
    const raw = demo[field];
    if (raw === null || raw === undefined || raw === '') continue;
    const normalized = normalizeRelativePath(raw);
    if (!normalized || normalized.startsWith('demos/')) {
      state.quarantined.push({
        storageRel: String(raw),
        path: String(raw),
        role,
        workId: demo.id,
        slug: demo.slug,
        kind: 'out-of-bounds',
        reason: 'out-of-bounds-media',
        detail: String(raw),
        size: null,
        sha256: null,
        stagedPath: null,
        stat: null,
      });
      continue;
    }
    const abs = path.join(worksRoot, ...normalized.split('/'));
    let st;
    try {
      st = await fs.lstat(abs);
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        state.missing.push({ path: normalized, role, reason: missingReason });
        continue;
      }
      throw err;
    }
    if (st.isSymbolicLink()) {
      state.quarantined.push({
        storageRel: normalized,
        path: normalized,
        role,
        workId: demo.id,
        slug: demo.slug,
        kind: 'out-of-bounds',
        reason: 'symlink',
        size: null,
        sha256: null,
        stagedPath: null,
        stat: null,
      });
      continue;
    }
    if (!st.isFile()) {
      state.quarantined.push({
        storageRel: normalized,
        path: normalized,
        role,
        workId: demo.id,
        slug: demo.slug,
        kind: 'out-of-bounds',
        reason: 'invalid-media-file',
        size: null,
        sha256: null,
        stagedPath: null,
        stat: null,
      });
      continue;
    }
    const { record } = await processRegularFile({
      absPath: abs,
      relWithinWork: normalized,
      storageRel: normalized,
      role,
      workId: demo.id,
      slug: demo.slug,
      stageDir,
      hooks,
      maxRetries,
      scanReferences: false,
    });
    if (record.kind) {
      state.quarantined.push(record);
      if (record.kind === 'missing' && record.reason === 'vanished-during-export') {
        state.missing.push({ path: normalized, role, reason: missingReason });
      }
    } else {
      state.files.push(record);
    }
  }
}

export async function collectWorkState({
  worksRoot,
  demo,
  stageDir,
  hooks,
  maxRetries = DEFAULT_COPY_RETRIES,
}) {
  const state = createEmptyState(demo);
  state.siblingSkipped = await listSiblingSkipped(worksRoot, demo.slug);
  state.skipped = [...state.siblingSkipped];
  if (demo.demo_type === 'link') return state;

  const entry = normalizeEntryRel(demo, demo.slug);
  if (entry.error) {
    state.workQuarantine = {
      kind: entry.error === 'out-of-bounds-entry' ? 'out-of-bounds' : 'missing',
      reason: entry.error,
      detail: entry.detail ?? null,
    };
    return state;
  }
  const filesDir = path.join(worksRoot, 'demos', demo.slug, 'files');
  let dirStat;
  try {
    dirStat = await fs.lstat(filesDir);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      state.workQuarantine = { kind: 'missing', reason: 'missing-files-dir', detail: null };
      return state;
    }
    throw err;
  }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    state.workQuarantine = { kind: 'out-of-bounds', reason: 'invalid-files-dir', detail: null };
    return state;
  }

  const tree = await walkWorkTree({ filesDir, slug: demo.slug });
  state.skipped.push(...tree.skipped);
  for (const file of tree.regular) {
    const { record } = await processRegularFile({
      absPath: file.abs,
      relWithinWork: file.rel,
      storageRel: file.storageRel,
      role: 'work-file',
      workId: demo.id,
      slug: demo.slug,
      stageDir,
      hooks,
      maxRetries,
    });
    if (record.kind) state.quarantined.push(record);
    else state.files.push(record);
  }
  for (const link of tree.symlinks) {
    state.quarantined.push({
      storageRel: link.storageRel,
      path: link.storageRel,
      role: 'work-file',
      relWithinWork: link.rel,
      workId: demo.id,
      slug: demo.slug,
      kind: 'out-of-bounds',
      reason: 'symlink',
      size: null,
      sha256: null,
      stagedPath: null,
      stat: null,
    });
  }
  await collectMedia(state, demo, { worksRoot, stageDir, hooks, maxRetries });
  await finalizeEntry(state, entry.rel, stageDir);
  return state;
}

function statEquals(record, stat) {
  return Boolean(
    record?.stat &&
      record.stat.size === stat.size &&
      record.stat.mtimeMs === stat.mtimeMs &&
      record.stat.ino === stat.ino,
  );
}

/**
 * 第二轮快照后的文件重核：只做目录/stat 扫描，发现新增/改动/删除才重新复制该文件；
 * 数据行被编辑的作品由调用方整件重收集，这里用于未编辑作品与共享媒体文件。
 */
export async function refreshWorkState({
  worksRoot,
  demo,
  state,
  stageDir,
  hooks,
  maxRetries = DEFAULT_COPY_RETRIES,
}) {
  const changes = [];
  if (state.workQuarantine || demo.demo_type === 'link') return { state, changes };

  const filesDir = path.join(worksRoot, 'demos', demo.slug, 'files');
  let dirStat;
  try {
    dirStat = await fs.lstat(filesDir);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      await demoteWorkToQuarantine(state, stageDir, {
        kind: 'missing',
        reason: 'missing-files-dir',
        detail: null,
      });
      changes.push({ path: `demos/${demo.slug}/files`, change: 'removed' });
      return { state, changes };
    }
    throw err;
  }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    await demoteWorkToQuarantine(state, stageDir, {
      kind: 'out-of-bounds',
      reason: 'invalid-files-dir',
      detail: null,
    });
    changes.push({ path: `demos/${demo.slug}/files`, change: 'quarantined' });
    return { state, changes };
  }

  const tree = await walkWorkTree({ filesDir, slug: demo.slug });
  state.skipped = [...state.siblingSkipped, ...tree.skipped];
  const prevByRel = new Map();
  for (const record of [...state.files, ...state.quarantined]) {
    if (record.role === 'work-file' && record.relWithinWork) prevByRel.set(record.relWithinWork, record);
  }
  const currentByRel = new Map(tree.regular.map((file) => [file.rel, file]));
  const nextFiles = state.files.filter((record) => record.role !== 'work-file');
  const nextQuarantined = state.quarantined.filter((record) => record.role !== 'work-file');

  for (const file of tree.regular) {
    const prev = prevByRel.get(file.rel);
    if (prev && !prev.kind && statEquals(prev, file.stat)) {
      nextFiles.push(prev);
      continue;
    }
    if (prev && prev.kind && prev.kind !== 'changed-during-export' && statEquals(prev, file.stat)) {
      nextQuarantined.push(prev);
      continue;
    }
    const { record } = await processRegularFile({
      absPath: file.abs,
      relWithinWork: file.rel,
      storageRel: file.storageRel,
      role: 'work-file',
      workId: demo.id,
      slug: demo.slug,
      stageDir,
      hooks,
      maxRetries,
    });
    if (record.kind) nextQuarantined.push(record);
    else nextFiles.push(record);
    changes.push({
      path: file.storageRel,
      change: prev ? 'modified' : 'added',
      retries: record.retries ?? 0,
    });
  }
  for (const [rel, prev] of prevByRel) {
    if (!currentByRel.has(rel)) changes.push({ path: prev.storageRel, change: 'removed' });
  }
  for (const link of tree.symlinks) {
    const prev = prevByRel.get(link.rel);
    if (prev && prev.reason === 'symlink') {
      nextQuarantined.push(prev);
      continue;
    }
    nextQuarantined.push({
      storageRel: link.storageRel,
      path: link.storageRel,
      role: 'work-file',
      relWithinWork: link.rel,
      workId: demo.id,
      slug: demo.slug,
      kind: 'out-of-bounds',
      reason: 'symlink',
      size: null,
      sha256: null,
      stagedPath: null,
      stat: null,
    });
    changes.push({ path: link.storageRel, change: prev ? 'modified' : 'added' });
  }
  state.files = nextFiles;
  state.quarantined = nextQuarantined;

  // 媒体文件：路径来自快照行，只需核对当前文件是否变化。
  for (const [field, role, missingReason] of [
    ['cover_path', 'cover', 'missing-cover'],
    ['thumbnail_path', 'thumbnail', 'missing-thumbnail'],
  ]) {
    const raw = demo[field];
    if (raw === null || raw === undefined || raw === '') continue;
    const normalized = normalizeRelativePath(raw);
    if (!normalized || normalized.startsWith('demos/')) continue;
    const prev = [...state.files, ...state.quarantined].find(
      (item) => item.role === role && item.storageRel === normalized,
    );
    const abs = path.join(worksRoot, ...normalized.split('/'));
    let st = null;
    try {
      st = await fs.lstat(abs);
    } catch (err) {
      if (!(err && err.code === 'ENOENT')) throw err;
    }
    if (!st) {
      state.files = state.files.filter(
        (item) => !(item.role === role && item.storageRel === normalized),
      );
      state.quarantined = state.quarantined.filter(
        (item) => !(item.role === role && item.storageRel === normalized),
      );
      if (prev && !state.missing.some((item) => item.path === normalized && item.role === role)) {
        state.missing.push({ path: normalized, role, reason: missingReason });
        changes.push({ path: normalized, change: 'removed' });
      }
      continue;
    }
    if (
      st.isFile() &&
      !st.isSymbolicLink() &&
      prev &&
      !prev.kind &&
      statEquals(prev, { size: st.size, mtimeMs: st.mtimeMs, ino: st.ino })
    ) {
      continue;
    }
    state.files = state.files.filter(
      (item) => !(item.role === role && item.storageRel === normalized),
    );
    state.quarantined = state.quarantined.filter(
      (item) => !(item.role === role && item.storageRel === normalized),
    );
    state.missing = state.missing.filter(
      (item) => !(item.path === normalized && item.role === role),
    );
    if (st.isSymbolicLink()) {
      state.quarantined.push({
        storageRel: normalized,
        path: normalized,
        role,
        workId: demo.id,
        slug: demo.slug,
        kind: 'out-of-bounds',
        reason: 'symlink',
        size: null,
        sha256: null,
        stagedPath: null,
        stat: null,
      });
      changes.push({ path: normalized, change: 'modified' });
      continue;
    }
    if (!st.isFile()) continue;
    const { record } = await processRegularFile({
      absPath: abs,
      relWithinWork: normalized,
      storageRel: normalized,
      role,
      workId: demo.id,
      slug: demo.slug,
      stageDir,
      hooks,
      maxRetries,
      scanReferences: false,
    });
    if (record.kind) state.quarantined.push(record);
    else state.files.push(record);
    changes.push({
      path: normalized,
      change: prev ? 'modified' : 'added',
      retries: record.retries ?? 0,
    });
  }

  // 入口文件若在重核中消失/被隔离，整件作品退出主载荷并转入隔离。
  const entry = normalizeEntryRel(demo, demo.slug);
  if (!entry.error) {
    const entryStillAllowed = state.files.some(
      (file) => file.role === 'work-file' && file.relWithinWork === entry.rel,
    );
    if (!entryStillAllowed) {
      const hit = state.quarantined.find(
        (item) => item.role === 'work-file' && item.relWithinWork === entry.rel,
      );
      await demoteWorkToQuarantine(state, stageDir, {
        kind: hit?.kind === 'out-of-bounds' ? 'out-of-bounds' : 'work-quarantined',
        reason: hit
          ? hit.kind === 'changed-during-export'
            ? 'entry-unstable'
            : 'entry-quarantined'
          : 'missing-entry',
        detail: entry.rel,
      });
    }
  }
  return { state, changes };
}
