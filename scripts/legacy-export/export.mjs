// 批次导出编排：两轮只读快照 + 文件重核 + 清单 + 分块加密，最后清理私有临时区。
//
// 快照始终是只读打开；所有快照与暂存副本都放在 os.tmpdir()/--temp-dir 下的私有目录，
// 导出结束（成功或失败）都在 finally 里删除，并把清理结果写进脱敏报告。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { extractAllowedDataset, workFingerprints } from './allowlist.mjs';
import { ARCHIVE_MAGIC, DEFAULT_CHUNK_SIZE, PackageWriter, isValidBatchId } from './bundle.mjs';
import { DEFAULT_COPY_RETRIES, collectWorkState, listTopLevelSkipped, refreshWorkState } from './files.mjs';
import { buildArtifacts } from './manifest.mjs';
import { captureSnapshot } from './snapshot.mjs';

function idKey(value) {
  return value === null || value === undefined ? null : String(value);
}

function isSameOrInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function assertPrivateStaging({ outDir, worksRoot, sqlitePath, label }) {
  const resolved = path.resolve(outDir);
  if (isSameOrInside(worksRoot, resolved)) {
    throw new Error(`${label}不能位于旧站存储目录内（不得把导出写进旧站/公开目录）`);
  }
  const dbDir = path.dirname(path.resolve(sqlitePath));
  if (isSameOrInside(dbDir, resolved)) {
    throw new Error(`${label}不能位于旧站数据库目录内`);
  }
  const segments = resolved.toLowerCase().split(/[\\/]+/).filter(Boolean);
  const hasPublic = segments.some(
    (segment, index) =>
      segment === '.git' ||
      (index > 0 && segment === 'web' && (segments[index + 1] === 'public' || segments[index + 1] === 'dist')),
  );
  if (hasPublic) {
    throw new Error(`${label}不能位于仓库/公开静态目录（web/public、web/dist、.git 等）`);
  }
  return resolved;
}

async function exists(target) {
  try {
    await fs.lstat(target);
    return true;
  } catch (err) {
    if (err && err.code === 'ENOENT') return false;
    throw err;
  }
}

export async function runExport(options) {
  const {
    sqlitePath,
    worksRoot,
    outDir,
    batch,
    key,
    tempRoot,
    inventoryOnly = false,
    chunkSize = DEFAULT_CHUNK_SIZE,
    maxRetries = DEFAULT_COPY_RETRIES,
    createdAt = new Date().toISOString(),
    hooks,
  } = options;
  if (!isValidBatchId(batch)) throw new Error(`批次名非法：${batch}`);
  const resolvedSqlite = path.resolve(sqlitePath);
  const resolvedWorks = path.resolve(worksRoot);
  for (const [label, target] of [
    ['旧站数据库', resolvedSqlite],
    ['旧站存储目录', resolvedWorks],
  ]) {
    if (!(await exists(target))) throw new Error(`${label}不存在：${target}`);
  }
  const worksStat = await fs.stat(resolvedWorks);
  if (!worksStat.isDirectory()) throw new Error(`旧站存储目录不是目录：${resolvedWorks}`);

  let resolvedOut = null;
  if (!inventoryOnly) {
    if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('导出需要 32 字节密钥');
    if (!outDir) throw new Error('导出需要 --out 私有输出去向');
    resolvedOut = assertPrivateStaging({ outDir, worksRoot: resolvedWorks, sqlitePath: resolvedSqlite, label: '导出输出目录' });
  }
  const tempBase = path.resolve(tempRoot ?? os.tmpdir());
  if (isSameOrInside(resolvedWorks, tempBase) || isSameOrInside(path.dirname(resolvedSqlite), tempBase)) {
    throw new Error('临时工作区不能位于旧站目录内');
  }
  if (tempBase === path.parse(tempBase).root) throw new Error('临时工作区不能直接使用磁盘根目录');

  await fs.mkdir(tempBase, { recursive: true, mode: 0o700 });
  const workDir = await fs.mkdtemp(path.join(tempBase, 'legacy-export-'));
  const tempArtifacts = [];
  let cleanupResult = null;

  const cleanupTemp = async () => {
    if (cleanupResult) return cleanupResult;
    const result = {
      artifacts: [...tempArtifacts],
      removed: false,
      verifiedEmpty: false,
      errors: [],
    };
    try {
      await fs.rm(workDir, { recursive: true, force: true });
      const stillThere = await exists(workDir);
      result.removed = !stillThere;
      result.verifiedEmpty = !stillThere;
      if (stillThere) result.errors.push('临时工作区删除后仍然存在');
    } catch (err) {
      result.errors.push(String(err?.message ?? err));
    }
    cleanupResult = result;
    return result;
  };

  try {
    const snapshot1 = await captureSnapshot({
      sqlitePath: resolvedSqlite,
      destPath: path.join(workDir, 'snapshot-1.sqlite'),
      label: 'snapshot-1',
    });
    tempArtifacts.push('snapshot-1.sqlite');
    const datasetA = extractAllowedDataset(snapshot1.path);
    const topLevelSkipped = await listTopLevelSkipped(resolvedWorks);
    const stageDir = path.join(workDir, 'staged');
    await fs.mkdir(stageDir, { recursive: true, mode: 0o700 });
    tempArtifacts.push('staged/');

    const workStates = new Map();
    for (const demo of datasetA.publicDemos) {
      workStates.set(
        idKey(demo.id),
        await collectWorkState({
          worksRoot: resolvedWorks,
          demo,
          stageDir,
          hooks,
          maxRetries,
        }),
      );
    }
    if (hooks?.afterFirstPass) await hooks.afterFirstPass();

    if (inventoryOnly) {
      const artifacts = buildArtifacts({
        batch,
        createdAt,
        snapshots: { first: snapshot1, second: null },
        datasetA,
        datasetB: datasetA,
        workStates,
        recheck: null,
        topLevelSkipped,
        tempArtifacts,
      });
      const cleanup = await cleanupTemp();
      artifacts.report.cleanup = cleanup;
      return {
        status: 'inventory',
        batch,
        source: artifacts.manifest.source,
        manifest: artifacts.manifest,
        report: artifacts.report,
        cleanup,
      };
    }

    // 第二轮快照：识别导出窗口内的编辑、撤回、删除，并对受影响对象重核。
    const snapshot2 = await captureSnapshot({
      sqlitePath: resolvedSqlite,
      destPath: path.join(workDir, 'snapshot-2.sqlite'),
      label: 'snapshot-2',
    });
    tempArtifacts.push('snapshot-2.sqlite');
    const datasetB = extractAllowedDataset(snapshot2.path);
    const fpA = workFingerprints(datasetA);
    const fpB = workFingerprints(datasetB);
    const publicBById = new Map(datasetB.publicDemos.map((demo) => [idKey(demo.id), demo]));
    const aPublicIds = new Set(datasetA.publicDemos.map((demo) => idKey(demo.id)));
    const bKnownIds = new Set(
      [
        ...datasetB.publicDemos.map((demo) => idKey(demo.id)),
        ...datasetB.excludedDemos.map((demo) => idKey(demo.id)),
        ...datasetB.quarantinedCandidates.map((demo) => idKey(demo.workId)),
      ].filter((item) => item !== null),
    );
    const changes = [];
    const editedKeys = new Set();
    const stats = {
      edited: 0,
      withdrawn: 0,
      deleted: 0,
      filesChanged: 0,
      reExported: 0,
      excluded: 0,
      quarantinedUnstable: 0,
    };

    for (const demoA of datasetA.publicDemos) {
      const keyId = idKey(demoA.id);
      const demoB = publicBById.get(keyId);
      if (!demoB) {
        workStates.delete(keyId);
        stats.excluded += 1;
        if (!bKnownIds.has(keyId)) {
          stats.deleted += 1;
          changes.push({
            workId: demoA.id,
            slug: demoA.slug,
            change: 'deleted',
            action: 'excluded',
            reason: 'deleted-during-export',
          });
        } else {
          stats.withdrawn += 1;
          const excluded = datasetB.excludedDemos.find((item) => idKey(item.id) === keyId);
          const badSlug = datasetB.quarantinedCandidates.find((item) => idKey(item.workId) === keyId);
          changes.push({
            workId: demoA.id,
            slug: demoA.slug,
            change: 'withdrawn',
            action: 'excluded',
            reason: excluded ? `withdrawn-during-export:${excluded.reason}` : `withdrawn-during-export:${badSlug?.reason ?? 'non-public'}`,
          });
        }
        continue;
      }
      const before = fpA.get(keyId);
      const after = fpB.get(keyId);
      if (!before || !after || before.fingerprint !== after.fingerprint) {
        editedKeys.add(keyId);
        stats.edited += 1;
        const oldState = workStates.get(keyId);
        const newState = await collectWorkState({
          worksRoot: resolvedWorks,
          demo: demoB,
          stageDir,
          hooks,
          maxRetries,
        });
        workStates.set(keyId, newState);
        const action = newState.workQuarantine ? 'excluded' : 're-exported';
        if (action === 're-exported') stats.reExported += 1;
        else stats.excluded += 1;
        changes.push({
          workId: demoB.id,
          slug: demoB.slug,
          ...(oldState && oldState.slug !== demoB.slug ? { previousSlug: oldState.slug } : {}),
          change: 'edited',
          action,
          ...(newState.workQuarantine ? { reason: newState.workQuarantine.reason } : {}),
        });
      }
    }
    const appeared = [];
    for (const demoB of datasetB.publicDemos) {
      const keyId = idKey(demoB.id);
      if (!aPublicIds.has(keyId)) appeared.push({ workId: demoB.id, slug: demoB.slug });
    }

    for (const demoB of datasetB.publicDemos) {
      const keyId = idKey(demoB.id);
      if (!workStates.has(keyId) || editedKeys.has(keyId)) continue;
      const state = workStates.get(keyId);
      const refreshed = await refreshWorkState({
        worksRoot: resolvedWorks,
        demo: demoB,
        state,
        stageDir,
        hooks,
        maxRetries,
      });
      workStates.set(keyId, refreshed.state);
      if (refreshed.changes.length > 0) {
        stats.filesChanged += 1;
        const unstable = new Set(
          refreshed.state.quarantined
            .filter((item) => item.kind === 'changed-during-export')
            .map((item) => item.path),
        );
        for (const change of refreshed.changes) {
          if (change.retries > 0 || unstable.has(change.path)) stats.quarantinedUnstable += 1;
        }
        const action = refreshed.state.workQuarantine ? 'excluded' : 're-exported';
        if (action === 're-exported') stats.reExported += 1;
        else stats.excluded += 1;
        changes.push({
          workId: demoB.id,
          slug: demoB.slug,
          change: 'files-changed',
          action,
          fileChangeCount: refreshed.changes.length,
          fileChanges: refreshed.changes.slice(0, 20),
          ...(refreshed.state.workQuarantine
            ? { reason: refreshed.state.workQuarantine.reason }
            : {}),
        });
      }
    }

    const recheck = { changes, appeared, summary: stats };
    const artifacts = buildArtifacts({
      batch,
      createdAt,
      snapshots: { first: snapshot1, second: snapshot2 },
      datasetA,
      datasetB,
      workStates,
      recheck,
      topLevelSkipped,
      tempArtifacts,
    });

    const writer = new PackageWriter({
      outDir: resolvedOut,
      batch,
      key,
      chunkSize,
      createdAt,
    });
    try {
      await writer.start();
      await writer.write(ARCHIVE_MAGIC);
      for (const entry of artifacts.archiveEntries) {
        if (entry.content !== undefined) {
          await writer.writeEntry({
            archivePath: entry.archivePath,
            content: entry.content,
            sha256: entry.sha256,
          });
        } else {
          await writer.writeEntry({
            archivePath: entry.archivePath,
            filePath: entry.filePath,
            size: entry.size,
            sha256: entry.sha256,
          });
        }
      }
      const cleanup = await cleanupTemp();
      artifacts.report.cleanup = cleanup;
      const { packageDir, bundle } = await writer.finish({ report: artifacts.report });
      return {
        status: 'exported',
        batch,
        packageDir,
        bundle,
        manifest: artifacts.manifest,
        report: artifacts.report,
        cleanup,
      };
    } catch (err) {
      await writer.abort();
      throw err;
    }
  } finally {
    await cleanupTemp();
  }
}
