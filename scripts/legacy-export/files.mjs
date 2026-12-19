// 只读收集要导出的文件：按规则排除/隔离，稳定复制进私有临时区并算摘要，第二轮按 stat 重核。
import { normalizeMediaReference } from './file-rules.mjs';
import {
  entryRequirement,
  inspectPathComponents,
  listSiblingSkipped,
  walkWorkTree,
} from './scan.mjs';
import { DEFAULT_COPY_RETRIES, moveToBlob, processRegularFile } from './stage.mjs';

export { DEFAULT_COPY_RETRIES };
export { listTopLevelSkipped } from './scan.mjs';

const MEDIA_FIELDS = [
  ['cover_url', 'cover', 'missing-cover'],
  ['cover_thumb_url', 'thumbnail', 'missing-thumbnail'],
];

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

function outOfBoundsEntry(role, raw, demo, reason = 'out-of-bounds-media') {
  return {
    storageRel: String(raw),
    path: String(raw),
    role,
    workId: demo.id,
    slug: demo.slug,
    kind: 'out-of-bounds',
    reason,
    detail: String(raw),
    size: null,
    sha256: null,
    stagedPath: null,
    stat: null,
  };
}

function symlinkEntry(role, storageRel, demo, relWithinWork = undefined, detail = undefined) {
  return {
    storageRel,
    path: storageRel,
    role,
    ...(relWithinWork !== undefined ? { relWithinWork } : {}),
    workId: demo.id,
    slug: demo.slug,
    kind: 'out-of-bounds',
    reason: 'symlink',
    detail: detail ?? storageRel,
    size: null,
    sha256: null,
    stagedPath: null,
    stat: null,
  };
}

function resolveMediaRef(raw) {
  const media = normalizeMediaReference(raw);
  if (!media) return { skip: true };
  if (media.external) return { missing: { path: media.raw, reason: 'external-media-not-fetched' } };
  if (media.invalid || !media.storageRel.startsWith('media/')) return { invalid: true };
  return { storageRel: media.storageRel };
}

function linkUrlValid(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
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

async function ensureEntryAllowed(state, demo, stageDir) {
  if (state.workQuarantine) return;
  const requirement = entryRequirement(demo);
  if (requirement.kind === 'none') return;
  const isAllowed = (file) =>
    file.role === 'work-file' &&
    (requirement.kind === 'any-file' || requirement.candidates.includes(file.relWithinWork));
  if (state.files.some(isAllowed)) return;
  const hit = state.quarantined.find(
    (item) =>
      item.role === 'work-file' &&
      (requirement.kind === 'any-file' || requirement.candidates.includes(item.relWithinWork)),
  );
  const detail =
    hit?.relWithinWork ??
    (requirement.kind === 'candidates' ? requirement.candidates[0] : 'work-file');
  await demoteWorkToQuarantine(state, stageDir, {
    kind: hit?.kind === 'out-of-bounds' ? 'out-of-bounds' : 'work-quarantined',
    reason: hit
      ? hit.kind === 'changed-during-export'
        ? 'entry-unstable'
        : 'entry-quarantined'
      : 'missing-entry',
    detail,
  });
}

async function collectMedia(state, demo, { worksRoot, stageDir, hooks, maxRetries }) {
  for (const [field, role, missingReason] of MEDIA_FIELDS) {
    const raw = demo[field];
    if (raw === null || raw === undefined || raw === '') continue;
    const ref = resolveMediaRef(raw);
    if (ref.skip) continue;
    if (ref.missing) {
      state.missing.push({ path: ref.missing.path, role, reason: ref.missing.reason });
      continue;
    }
    if (ref.invalid) {
      state.quarantined.push(outOfBoundsEntry(role, raw, demo));
      continue;
    }
    const check = await inspectPathComponents(worksRoot, ref.storageRel);
    if (check.link) {
      state.quarantined.push(symlinkEntry(role, ref.storageRel, demo, undefined, check.rel));
      continue;
    }
    if (check.invalid || check.notDirectory) {
      state.quarantined.push(outOfBoundsEntry(role, ref.storageRel, demo, 'invalid-media-file'));
      continue;
    }
    if (check.missing) {
      state.missing.push({ path: ref.storageRel, role, reason: missingReason });
      continue;
    }
    if (!check.stat.isFile()) {
      state.quarantined.push(outOfBoundsEntry(role, ref.storageRel, demo, 'invalid-media-file'));
      continue;
    }
    const { record } = await processRegularFile({
      absPath: check.abs,
      relWithinWork: ref.storageRel,
      storageRel: ref.storageRel,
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
        state.missing.push({ path: ref.storageRel, role, reason: missingReason });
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
  // 从可信存储根开始逐层核验：作品目录本身（或其上层 demos）是符号链接/junction 时整件隔离。
  const workPath = await inspectPathComponents(worksRoot, `demos/${demo.slug}`);
  if (workPath.link) {
    state.workQuarantine = { kind: 'out-of-bounds', reason: 'symlink', detail: workPath.rel };
    return state;
  }
  state.siblingSkipped = await listSiblingSkipped(worksRoot, demo.slug);
  state.skipped = [...state.siblingSkipped];
  if (demo.demo_type === 'link') {
    if (!linkUrlValid(demo.external_url)) {
      const raw = typeof demo.external_url === 'string' ? demo.external_url.trim() : '';
      state.workQuarantine = {
        kind: raw ? 'out-of-bounds' : 'missing',
        reason: raw ? 'invalid-external-url' : 'missing-external-url',
        detail: raw || null,
      };
      return state;
    }
    await collectMedia(state, demo, { worksRoot, stageDir, hooks, maxRetries });
    return state;
  }
  // 旧栈 image 图即作品，不创建 demos/<slug>/files/；只按封面/缩略图等媒体路径收集并记录缺失。
  if (demo.demo_type === 'image') {
    await collectMedia(state, demo, { worksRoot, stageDir, hooks, maxRetries });
    return state;
  }

  const filesPath = await inspectPathComponents(worksRoot, `demos/${demo.slug}/files`);
  if (filesPath.link) {
    state.workQuarantine = { kind: 'out-of-bounds', reason: 'symlink', detail: filesPath.rel };
    return state;
  }
  if (filesPath.invalid || filesPath.notDirectory) {
    state.workQuarantine = { kind: 'out-of-bounds', reason: 'invalid-files-dir', detail: null };
    return state;
  }
  if (filesPath.missing) {
    state.workQuarantine = { kind: 'missing', reason: 'missing-files-dir', detail: null };
    return state;
  }
  if (!filesPath.stat.isDirectory()) {
    state.workQuarantine = { kind: 'out-of-bounds', reason: 'invalid-files-dir', detail: null };
    return state;
  }

  const tree = await walkWorkTree({ filesDir: filesPath.abs, slug: demo.slug });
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
    state.quarantined.push(symlinkEntry('work-file', link.storageRel, demo, link.rel));
  }
  await collectMedia(state, demo, { worksRoot, stageDir, hooks, maxRetries });
  await ensureEntryAllowed(state, demo, stageDir);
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

async function refreshMedia(state, demo, { worksRoot, stageDir, hooks, maxRetries }, changes) {
  for (const [field, role, missingReason] of MEDIA_FIELDS) {
    const raw = demo[field];
    if (raw === null || raw === undefined || raw === '') continue;
    const ref = resolveMediaRef(raw);
    if (ref.skip || ref.missing || ref.invalid) continue;
    const normalized = ref.storageRel;
    const prev = [...state.files, ...state.quarantined].find(
      (item) => item.role === role && item.storageRel === normalized,
    );
    const check = await inspectPathComponents(worksRoot, normalized);
    const removeExisting = () => {
      state.files = state.files.filter(
        (item) => !(item.role === role && item.storageRel === normalized),
      );
      state.quarantined = state.quarantined.filter(
        (item) => !(item.role === role && item.storageRel === normalized),
      );
    };
    if (check.link) {
      removeExisting();
      state.quarantined.push(symlinkEntry(role, normalized, demo, undefined, check.rel));
      changes.push({ path: normalized, change: 'quarantined' });
      continue;
    }
    if (check.missing || check.invalid || check.notDirectory) {
      removeExisting();
      if (prev && !state.missing.some((item) => item.path === normalized && item.role === role)) {
        state.missing.push({ path: normalized, role, reason: missingReason });
        changes.push({ path: normalized, change: 'removed' });
      }
      continue;
    }
    const st = check.stat;
    if (
      st.isFile() &&
      prev &&
      !prev.kind &&
      statEquals(prev, { size: st.size, mtimeMs: st.mtimeMs, ino: st.ino })
    ) {
      continue;
    }
    removeExisting();
    state.missing = state.missing.filter(
      (item) => !(item.path === normalized && item.role === role),
    );
    if (!st.isFile()) continue;
    const { record } = await processRegularFile({
      absPath: check.abs,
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
}

/**
 * 第二轮快照后的文件重核：只做目录/stat 扫描，发现新增/改动/删除才重新复制该文件；
 * 数据行被编辑的作品由调用方整件重收集，这里用于未编辑作品与媒体文件。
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
  if (state.workQuarantine) return { state, changes };
  if (demo.demo_type === 'link' || demo.demo_type === 'image') {
    await refreshMedia(state, demo, { worksRoot, stageDir, hooks, maxRetries }, changes);
    return { state, changes };
  }

  const filesPath = await inspectPathComponents(worksRoot, `demos/${demo.slug}/files`);
  if (filesPath.link) {
    await demoteWorkToQuarantine(state, stageDir, {
      kind: 'out-of-bounds',
      reason: 'symlink',
      detail: filesPath.rel,
    });
    changes.push({ path: filesPath.rel, change: 'quarantined' });
    return { state, changes };
  }
  if (filesPath.invalid || filesPath.notDirectory || filesPath.missing) {
    await demoteWorkToQuarantine(state, stageDir, {
      kind: filesPath.missing ? 'missing' : 'out-of-bounds',
      reason: filesPath.missing ? 'missing-files-dir' : 'invalid-files-dir',
      detail: null,
    });
    changes.push({ path: `demos/${demo.slug}/files`, change: filesPath.missing ? 'removed' : 'quarantined' });
    return { state, changes };
  }
  if (!filesPath.stat.isDirectory()) {
    await demoteWorkToQuarantine(state, stageDir, {
      kind: 'out-of-bounds',
      reason: 'invalid-files-dir',
      detail: null,
    });
    changes.push({ path: `demos/${demo.slug}/files`, change: 'quarantined' });
    return { state, changes };
  }

  const tree = await walkWorkTree({ filesDir: filesPath.abs, slug: demo.slug });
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
    nextQuarantined.push(symlinkEntry('work-file', link.storageRel, demo, link.rel));
    changes.push({ path: link.storageRel, change: prev ? 'modified' : 'added' });
  }
  state.files = nextFiles;
  state.quarantined = nextQuarantined;

  await refreshMedia(state, demo, { worksRoot, stageDir, hooks, maxRetries }, changes);
  await ensureEntryAllowed(state, demo, stageDir);
  return { state, changes };
}
