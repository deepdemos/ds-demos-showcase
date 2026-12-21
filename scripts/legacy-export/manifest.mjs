// 汇总批次清单：允许字段行、公开作品文件、隔离项、跳过原因、重核变化和摘要。
//
// 完整 manifest.json 会进入加密载荷；bundle.json 里的 report 只保留脱敏计数/摘要/清理结果。
import { createHash } from 'node:crypto';
import {
  ALLOWLIST_VERSION,
  TABLE_SPECS,
  buildPublicTablesFromRaw,
  serializeTable,
} from './allowlist.mjs';
import { isValidArchivePath, MANIFEST_FORMAT } from './bundle.mjs';

export const REPORT_FORMAT = 'legacy-export-report/v1';

function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

function idKey(value) {
  return value === null || value === undefined ? null : String(value);
}

function snapshotMeta(snapshot) {
  if (!snapshot) return null;
  return {
    label: snapshot.label,
    capturedAt: snapshot.capturedAt,
    size: snapshot.size,
    sha256: snapshot.sha256,
    source: snapshot.source,
  };
}

export function buildArtifacts({
  batch,
  createdAt,
  snapshots: { first, second = null },
  datasetA,
  datasetB,
  workStates,
  recheck,
  topLevelSkipped,
  tempArtifacts,
}) {
  const states = workStates instanceof Map ? workStates : new Map(Object.entries(workStates));
  const exportedDemos = datasetB.publicDemos.filter((demo) => {
    const state = states.get(idKey(demo.id));
    return state && !state.workQuarantine;
  });
  const exportedKeys = new Set(exportedDemos.map((demo) => idKey(demo.id)));
  const quarantinedWorks = [...states.values()].filter((state) => state.workQuarantine);
  const { tables: finalTables } = buildPublicTablesFromRaw(exportedDemos, datasetB.tables);

  // 表数据：只把 exportedDemos 关联到的行序列化成确定性 JSONL。
  const manifestTables = [];
  const dataEntries = [];
  let totalRows = 0;
  for (const spec of TABLE_SPECS) {
    const rows = finalTables[spec.name] ?? [];
    const serialized = serializeTable(spec, rows);
    totalRows += serialized.rowCount;
    const archivePath = serialized.bytes > 0 ? `data/${spec.name}.jsonl` : null;
    manifestTables.push({
      name: spec.name,
      columns: spec.columns,
      rows: serialized.rowCount,
      bytes: serialized.bytes,
      sha256: serialized.sha256,
      archivePath,
    });
    if (archivePath) {
      dataEntries.push({
        archivePath,
        content: serialized.text,
        size: serialized.bytes,
        sha256: serialized.sha256,
        section: 'data',
      });
    }
  }

  // 公开作品文件：按存储相对路径去重；同一路径出现不同内容说明导出窗口不一致，直接失败。
  const fileByStorage = new Map();
  for (const demo of exportedDemos) {
    const state = states.get(idKey(demo.id));
    for (const file of state.files) {
      const existing = fileByStorage.get(file.storageRel);
      if (existing) {
        if (existing.sha256 !== file.sha256) {
          throw new Error(`同一路径出现不同内容，拒绝构建批次：${file.storageRel}`);
        }
        continue;
      }
      fileByStorage.set(file.storageRel, file);
    }
  }
  const files = [...fileByStorage.values()].sort((a, b) => a.storageRel.localeCompare(b.storageRel));
  const fileEntries = [];
  const fileArchiveEntries = [];
  const fileDigest = createHash('sha256');
  for (const file of files) {
    const archivePath = `files/${file.storageRel}`;
    if (!isValidArchivePath(archivePath)) throw new Error(`非法文件归档路径：${archivePath}`);
    const entry = {
      path: file.storageRel,
      role: file.role,
      size: file.size,
      sha256: file.sha256,
      workId: file.workId,
      slug: file.slug,
      archivePath,
    };
    if (file.retries > 0) entry.retries = file.retries;
    fileEntries.push(entry);
    fileArchiveEntries.push({
      archivePath,
      filePath: file.stagedPath,
      size: file.size,
      sha256: file.sha256,
      section: 'files',
    });
    fileDigest.update(`${file.storageRel}\t${file.size}\t${file.sha256}\n`);
  }

  // 隔离项：每个可疑文件/工作单独记录，blob 按 SHA-256 去重；没有稳定副本的只留记录。
  const quarantineEntries = [];
  const quarantineSeen = new Set();
  const blobs = new Map();
  const addQuarantine = (item, fallback = {}) => {
    const workId = item.workId ?? fallback.workId ?? null;
    const slug = item.slug ?? fallback.slug ?? null;
    const record = {
      path: item.path ?? item.storageRel ?? null,
      kind: item.kind,
      reason: item.reason,
      detail: item.detail ?? null,
      role: item.role ?? null,
      workId,
      slug,
      size: item.size ?? null,
      sha256: item.sha256 ?? null,
      blob: null,
    };
    if (item.stagedPath && item.sha256) {
      const blobArchivePath = `quarantine/blobs/${item.sha256}`;
      record.blob = blobArchivePath;
      if (!blobs.has(item.sha256)) {
        blobs.set(item.sha256, {
          archivePath: blobArchivePath,
          filePath: item.stagedPath,
          size: item.size ?? 0,
          sha256: item.sha256,
          section: 'quarantine',
        });
      }
    }
    const dedupeKey = [
      record.path,
      record.kind,
      record.reason,
      record.detail,
      record.sha256,
      record.workId,
      record.role,
    ].join('|');
    if (quarantineSeen.has(dedupeKey)) return;
    quarantineSeen.add(dedupeKey);
    quarantineEntries.push(record);
  };

  for (const state of states.values()) {
    const isExported = exportedKeys.has(idKey(state.workId));
    if (state.workQuarantine) {
      addQuarantine({
        path: `demos/${state.slug}`,
        kind: 'work',
        reason: state.workQuarantine.reason,
        detail: state.workQuarantine.detail ?? null,
        workId: state.workId,
        slug: state.slug,
      });
    }
    if (!isExported && !state.workQuarantine) continue; // 已撤回/删除的作品不导出也不转隔离
    for (const item of state.quarantined) {
      addQuarantine(item, { workId: state.workId, slug: state.slug });
    }
  }
  for (const candidate of datasetB.quarantinedCandidates ?? []) {
    const safeSlug = String(candidate.slug ?? 'invalid').replace(/[^A-Za-z0-9_-]/g, '_') || 'invalid';
    addQuarantine({
      path: `demos/${safeSlug}`,
      kind: 'work',
      reason: candidate.reason,
      detail: candidate.slug === null ? null : `raw-slug:${candidate.slug}`,
      workId: candidate.workId,
      slug: candidate.slug,
    });
  }
  quarantineEntries.sort((a, b) =>
    `${a.path}|${a.kind}|${a.reason}|${a.detail}|${a.workId}`.localeCompare(
      `${b.path}|${b.kind}|${b.reason}|${b.detail}|${b.workId}`,
    ),
  );
  const blobList = [...blobs.values()].sort((a, b) => a.archivePath.localeCompare(b.archivePath));
  const blobBytes = blobList.reduce((sum, item) => sum + item.size, 0);
  const quarantineDigest = createHash('sha256');
  for (const blob of blobList) quarantineDigest.update(`${blob.archivePath}\t${blob.size}\t${blob.sha256}\n`);

  // 缺失文件、跳过项与跳过原因聚合。
  const missingFiles = [];
  const missingSeen = new Set();
  for (const state of states.values()) {
    if (!exportedKeys.has(idKey(state.workId)) && !state.workQuarantine) continue;
    for (const item of state.missing) {
      const key = `${state.workId}|${item.role}|${item.path}|${item.reason}`;
      if (missingSeen.has(key)) continue;
      missingSeen.add(key);
      missingFiles.push({
        path: item.path,
        role: item.role,
        reason: item.reason,
        workId: state.workId,
        slug: state.slug,
      });
    }
  }
  missingFiles.sort((a, b) => `${a.slug}|${a.role}|${a.path}`.localeCompare(`${b.slug}|${b.role}|${b.path}`));

  const filesystemSkipped = [];
  const skippedSeen = new Set();
  for (const item of topLevelSkipped ?? []) {
    const key = `top|${item.path}|${item.reason}`;
    if (skippedSeen.has(key)) continue;
    skippedSeen.add(key);
    filesystemSkipped.push({ ...item, scope: 'top-level' });
  }
  for (const state of states.values()) {
    if (!exportedKeys.has(idKey(state.workId)) && !state.workQuarantine) continue;
    for (const item of state.skipped) {
      const key = `work|${item.path}|${item.reason}`;
      if (skippedSeen.has(key)) continue;
      skippedSeen.add(key);
      filesystemSkipped.push({ ...item, scope: 'work' });
    }
  }
  filesystemSkipped.sort((a, b) => `${a.path}|${a.reason}`.localeCompare(`${b.path}|${b.reason}`));

  const demoSkipped = datasetB.excludedDemos.map((item) => ({
    id: item.id,
    slug: item.slug,
    reason: item.reason,
    scope: 'demo',
  }));
  const tableSkipped = [
    ...datasetB.excludedTables.map((item) => ({ ...item, reason: item.reason, scope: 'table' })),
    ...datasetB.unknownTables.map((item) => ({ ...item, scope: 'table' })),
    ...datasetB.meta.missingTables.map((table) => ({ table, reason: 'missing-table', scope: 'table' })),
  ];
  const byReason = {};
  for (const item of [...filesystemSkipped, ...demoSkipped, ...tableSkipped]) {
    byReason[item.reason] = (byReason[item.reason] ?? 0) + 1;
  }
  const skippedItems = filesystemSkipped.length + demoSkipped.length + tableSkipped.length;

  const recheckInfo = recheck ?? {
    changes: [],
    appeared: [],
    summary: { edited: 0, withdrawn: 0, deleted: 0, filesChanged: 0, reExported: 0, excluded: 0, quarantinedUnstable: 0 },
  };

  const summary = {
    candidateWorks: datasetA.candidateDemos.length,
    exportedWorks: exportedDemos.length,
    quarantinedWorks:
      quarantinedWorks.length + (datasetB.quarantinedCandidates?.length ?? 0),
    excludedDemos: datasetB.excludedDemos.length,
    tables: {
      count: manifestTables.length,
      rows: totalRows,
      byTable: Object.fromEntries(manifestTables.map((table) => [table.name, table.rows])),
    },
    files: {
      count: fileEntries.length,
      bytes: fileEntries.reduce((sum, item) => sum + item.size, 0),
      digest: fileDigest.digest('hex'),
    },
    quarantine: {
      count: quarantineEntries.length,
      blobs: blobList.length,
      bytes: blobBytes,
      digest: quarantineDigest.digest('hex'),
    },
    skipped: {
      items: skippedItems,
      byReason,
      filesystem: filesystemSkipped.length,
      demos: demoSkipped.length,
      tables: tableSkipped.length,
    },
    missingFiles: missingFiles.length,
    recheck: recheckInfo.summary,
    tempArtifacts: [...(tempArtifacts ?? [])],
  };

  const manifest = {
    format: MANIFEST_FORMAT,
    batch,
    createdAt,
    allowlistVersion: ALLOWLIST_VERSION,
    source: {
      capturedAt: first.capturedAt,
      journalMode: first.source.journalMode,
      walPresent: first.source.walPresent,
      walSizeAtCapture: first.source.walSize,
      first: snapshotMeta(first),
      second: second ? snapshotMeta(second) : null,
    },
    allowlist: {
      version: ALLOWLIST_VERSION,
      tables: TABLE_SPECS.map((spec) => ({ name: spec.name, columns: spec.columns })),
      excludedTables: datasetB.excludedTables,
      unknownTables: datasetB.unknownTables,
      missingTables: datasetB.meta.missingTables,
      missingColumns: datasetB.meta.missingColumns,
    },
    tables: manifestTables,
    files: {
      count: fileEntries.length,
      bytes: summary.files.bytes,
      digest: summary.files.digest,
      entries: fileEntries,
    },
    quarantine: {
      count: quarantineEntries.length,
      blobCount: blobList.length,
      blobBytes,
      entries: quarantineEntries,
    },
    missingFiles,
    skipped: {
      items: skippedItems,
      byReason,
      filesystem: filesystemSkipped,
      demos: demoSkipped,
      tables: tableSkipped,
    },
    recheck: recheckInfo,
    excludedDemoReasons: datasetB.excludedDemoReasons,
    danglingRelations: [...(datasetA.danglingRelations ?? []), ...(datasetB.danglingRelations ?? [])],
    tempArtifacts: [...(tempArtifacts ?? [])],
    summary,
  };

  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  const manifestBytes = Buffer.from(manifestText, 'utf8');
  const manifestEntry = {
    archivePath: 'manifest.json',
    content: manifestText,
    size: manifestBytes.length,
    sha256: sha256(manifestBytes),
    section: 'meta',
  };

  const archiveEntries = [...dataEntries, ...fileArchiveEntries, ...blobList];
  const report = {
    format: REPORT_FORMAT,
    batch,
    createdAt,
    allowlistVersion: ALLOWLIST_VERSION,
    source: {
      capturedAt: first.capturedAt,
      journalMode: first.source.journalMode,
      walPresent: first.source.walPresent,
      walSizeAtCapture: first.source.walSize,
      snapshotSha256: first.sha256,
      secondSnapshotSha256: second?.sha256 ?? null,
    },
    summary,
    digests: {
      manifestSha256: manifestEntry.sha256,
      files: summary.files.digest,
      quarantine: summary.quarantine.digest,
      tables: Object.fromEntries(manifestTables.map((table) => [table.name, table.sha256])),
    },
    cleanup: null,
  };

  return {
    manifest,
    report,
    manifestEntry,
    fileEntries,
    dataEntries,
    blobEntries: blobList,
    archiveEntries: [manifestEntry, ...archiveEntries],
    exportedDemos,
  };
}
