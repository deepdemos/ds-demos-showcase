package migration

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

func rollbackEstimate(minFreeMiB int64) EstimatedUsage {
	margin := normalizeMinFreeMiB(minFreeMiB) * Mebibyte
	return EstimatedUsage{
		MinFreeMiB:    normalizeMinFreeMiB(minFreeMiB),
		MarginBytes:   margin,
		RequiredBytes: margin,
	}
}

func upsertRollbackChange(ctx context.Context, q *store.Queries, batchID int64, opts TargetOptions, change store.MigrationChange, status, reason, errMsg string) error {
	_, err := q.UpsertMigrationChange(ctx, store.UpsertMigrationChangeParams{
		BatchID: batchID, Env: opts.Env, Source: opts.Source,
		EntityType: change.EntityType, OldID: change.OldID, NewID: change.NewID,
		Action: ActionRollback, Status: status, Reason: reason, Error: errMsg,
		TargetDigestBefore: change.TargetDigestBefore, TargetDigestAfter: change.TargetDigestAfter,
		ContentDigestBefore: change.ContentDigestBefore, ContentDigestAfter: change.ContentDigestAfter,
		VersionBefore: change.VersionBefore, VersionAfter: change.VersionAfter, BatchBefore: change.BatchBefore,
		TargetBefore: []byte("null"), TargetAfter: []byte("null"),
	})
	return err
}

// legacyBatchReport 识别 #843 legacy 映射批次（report 含 legacy 键）。
func legacyBatchReport(report []byte) bool {
	if len(report) == 0 {
		return false
	}
	var parsed map[string]json.RawMessage
	if json.Unmarshal(report, &parsed) != nil {
		return false
	}
	_, ok := parsed["legacy"]
	return ok
}

func cleanupUnreferencedFiles(ctx context.Context, q *store.Queries, adapter Adapter, env, source string, refs []store.MigrationFileRef, keep map[string]bool) (deleted int, keptShared int, err error) {
	// 仍可回滚的更新前快照所需的文件必须保留，否则后续回滚更新项时无法恢复原文件与引用。
	beforeImageRows, err := q.ListRollbackBeforeImageFiles(ctx, store.ListRollbackBeforeImageFilesParams{Env: env, Source: source})
	if err != nil {
		return 0, 0, err
	}
	neededByBeforeImage := make(map[string]bool, len(beforeImageRows))
	for _, row := range beforeImageRows {
		neededByBeforeImage[row.StoragePath+"\x00"+row.Sha256] = true
	}
	for _, ref := range refs {
		if keep[ref.StoragePath] {
			continue
		}
		if neededByBeforeImage[ref.StoragePath+"\x00"+ref.Sha256] {
			keptShared++
			continue
		}
		count, err := q.CountMigrationFileRefsByPath(ctx, store.CountMigrationFileRefsByPathParams{
			Env: env, StoragePath: ref.StoragePath, Sha256: ref.Sha256,
		})
		if err != nil {
			return deleted, keptShared, err
		}
		if count > 0 {
			keptShared++
			continue
		}
		if err := adapter.DeleteFile(ctx, ref.StoragePath, ref.Sha256); err != nil {
			return deleted, keptShared, err
		}
		deleted++
	}
	return deleted, keptShared, nil
}

// Rollback 回滚指定批次的新建项和更新项：
//   - 只处理该批次 status=applied 的 create/update；
//   - 新建项仅在仍归该批次、未被人工修改、未被其他批次修改/引用、非受保护原有对象时删除；
//   - 更新项仅在目标摘要仍等于该批次写入后的摘要、且无后续变更/撤回时恢复 before-image；
//   - 共享文件按 migration_file_refs 全局引用计数与仍可回滚的更新前快照保护，仅删无引用者；
//   - withdrawn/deleted 墓碑永远保持隐藏，不因回滚重新公开。
func (e *Engine) Rollback(ctx context.Context, opts TargetOptions) (*RollbackResult, error) {
	opts = normalizeTargetOptions(opts)
	res := &RollbackResult{
		Status:   StatusRolledBack,
		Batch:    opts.Batch,
		Env:      opts.Env,
		Source:   opts.Source,
		TargetID: opts.TargetID,
		Items:    []ChangeItem{},
	}
	if strings.TrimSpace(opts.Batch) == "" {
		return res, fmt.Errorf("%w: rollback 需要 --batch", ErrPreflight)
	}
	q := e.queries()
	if q == nil {
		return res, fmt.Errorf("%w: 未配置目标数据库", ErrPreflight)
	}
	estimate := rollbackEstimate(opts.MinFreeMiB)
	preflight, _, err := CheckPreflight(ctx, q, opts, e.StorageRoot, estimate)
	res.Preflight = preflight
	if err != nil {
		res.Status = StatusPreflightFailed
		return res, err
	}
	batch, err := q.GetMigrationBatch(ctx, store.GetMigrationBatchParams{Env: opts.Env, Source: opts.Source, Batch: opts.Batch})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return res, fmt.Errorf("%w: %s", ErrBatchNotFound, opts.Batch)
		}
		return res, fmt.Errorf("读取批次失败: %w", err)
	}
	// #843 legacy 映射批次不写 migration_changes，不能按 #842 业务回滚执行：在启动前校验通过后显式拒绝，
	// 不改写 batch.status/report（保留 report.legacy），也不触碰业务表实体/关系。
	if opts.AdapterName == LegacyAdapterName || legacyBatchReport(batch.Report) {
		res.Status = StatusRollbackPartial
		res.Counts.Skipped = 1
		res.Items = append(res.Items, ChangeItem{
			EntityType: "legacy_entities", OldID: opts.Batch, Action: ActionRollback,
			Status: ChangeSkipped, Reason: "legacy-rollback-unsupported: #843 映射批次不写 migration_changes，拒绝回滚并保留批次报告",
		})
		return res, nil
	}
	changes, err := q.ListMigrationChangesForRollback(ctx, batch.ID)
	if err != nil {
		return res, fmt.Errorf("读取批次变更失败: %w", err)
	}
	sort.SliceStable(changes, func(i, j int) bool {
		if c := compareOldID(changes[i].OldID, changes[j].OldID); c != 0 {
			return c < 0
		}
		return changes[i].Action < changes[j].Action
	})
	failed := false
	partial := false
	for _, change := range changes {
		item := ChangeItem{
			EntityType: change.EntityType, OldID: change.OldID, NewID: change.NewID,
			Action: ActionRollback, Status: ChangeRolledBack,
		}
		rec, recErr := q.GetMigrationRecord(ctx, store.GetMigrationRecordParams{
			Env: opts.Env, Source: opts.Source, EntityType: change.EntityType, OldID: change.OldID,
		})
		if recErr != nil {
			if errors.Is(recErr, pgx.ErrNoRows) {
				item.Status, item.Reason = ChangeSkipped, "record-missing"
				res.Counts.Skipped++
				res.Items = append(res.Items, item)
				continue
			}
			item.Status, item.Error = ChangeFailed, recErr.Error()
			res.Counts.Failed++
			failed = true
			res.Items = append(res.Items, item)
			continue
		}
		item.NewID = rec.NewID
		item.Version = rec.Version
		// 保护原有对象/账号与墓碑。
		if e.ProtectedEntityTypes[rec.EntityType] || rec.Protected {
			item.Status, item.Reason = ChangeSkipped, "protected-original"
			res.Counts.Protected++
			_ = upsertRollbackChange(ctx, q, batch.ID, opts, change, ChangeSkipped, item.Reason, "")
			res.Items = append(res.Items, item)
			continue
		}
		if rec.State == RecordWithdrawn || rec.State == RecordDeleted {
			item.Status, item.Reason = ChangeSkipped, rec.State+"-tombstone-protected"
			res.Counts.Protected++
			res.Counts.TombstonesHidden++
			_ = upsertRollbackChange(ctx, q, batch.ID, opts, change, ChangeSkipped, item.Reason, "")
			res.Items = append(res.Items, item)
			continue
		}
		if rec.State == RecordRolledBack {
			item.Status, item.Reason = ChangeSkipped, "already-rolled-back"
			res.Counts.Skipped++
			res.Items = append(res.Items, item)
			continue
		}
		if change.Action == ActionCreate && rec.CreatedByBatch != opts.Batch {
			item.Status, item.Reason = ChangeSkipped, "not-created-by-batch"
			res.Counts.Protected++
			_ = upsertRollbackChange(ctx, q, batch.ID, opts, change, ChangeSkipped, item.Reason, "")
			res.Items = append(res.Items, item)
			continue
		}
		if rec.Batch != opts.Batch {
			item.Status, item.Reason = ChangeSkipped, "other-batch-modification"
			res.Counts.Protected++
			_ = upsertRollbackChange(ctx, q, batch.ID, opts, change, ChangeSkipped, item.Reason, "")
			res.Items = append(res.Items, item)
			continue
		}
		adapter, aerr := e.adapterFor(rec.EntityType)
		if aerr != nil {
			item.Status, item.Error = ChangeFailed, aerr.Error()
			res.Counts.Failed++
			failed = true
			_ = upsertRollbackChange(ctx, q, batch.ID, opts, change, ChangeFailed, "", aerr.Error())
			res.Items = append(res.Items, item)
			continue
		}
		oldRefs, refErr := q.ListMigrationFileRefs(ctx, store.ListMigrationFileRefsParams{
			Env: opts.Env, Source: opts.Source, EntityType: change.EntityType, OldID: change.OldID,
		})
		if refErr != nil {
			item.Status, item.Error = ChangeFailed, refErr.Error()
			res.Counts.Failed++
			failed = true
			res.Items = append(res.Items, item)
			continue
		}
		if change.Action == ActionCreate {
			done, rerr := e.rollbackCreate(ctx, q, adapter, batch.ID, opts, batch, change, rec, oldRefs)
			if rerr != nil {
				if errors.Is(rerr, ErrTargetModified) {
					item.Status, item.Reason = ChangeConflict, "manual-modification"
					res.Counts.Conflicts++
					partial = true
					_ = upsertRollbackChange(ctx, q, batch.ID, opts, change, ChangeConflict, item.Reason, "")
				} else {
					item.Status, item.Error = ChangeFailed, rerr.Error()
					res.Counts.Failed++
					failed = true
					_ = upsertRollbackChange(ctx, q, batch.ID, opts, change, ChangeFailed, "", rerr.Error())
				}
				res.Items = append(res.Items, item)
				continue
			}
			item.Status, item.Reason = ChangeRolledBack, "created-item-removed"
			res.Counts.Deleted++
			res.Counts.FilesDeleted += done.filesDeleted
			res.Counts.FilesKeptShared += done.filesKeptShared
			res.Items = append(res.Items, item)
			continue
		}
		// ActionUpdate
		done, rerr := e.rollbackUpdate(ctx, q, adapter, batch.ID, opts, batch, change, rec, oldRefs)
		if rerr != nil {
			if errors.Is(rerr, ErrTargetModified) {
				item.Status, item.Reason = ChangeConflict, "manual-modification"
				res.Counts.Conflicts++
				partial = true
				_ = upsertRollbackChange(ctx, q, batch.ID, opts, change, ChangeConflict, item.Reason, "")
			} else {
				item.Status, item.Error = ChangeFailed, rerr.Error()
				res.Counts.Failed++
				failed = true
				_ = upsertRollbackChange(ctx, q, batch.ID, opts, change, ChangeFailed, "", rerr.Error())
			}
			res.Items = append(res.Items, item)
			continue
		}
		item.Status, item.Reason = ChangeRolledBack, "updated-item-restored"
		res.Counts.Restored++
		res.Counts.FilesDeleted += done.filesDeleted
		res.Counts.FilesKeptShared += done.filesKeptShared
		res.Items = append(res.Items, item)
	}
	status := BatchRolledBack
	res.Status = StatusRolledBack
	// 任何跳过（受保护原有对象、墓碑、已被其他批次修改/已回滚/记录缺失等）都算部分完成：
	// 与文档 §2/§7 及 CLI 退出码 2 对齐，只有没有任何跳过的完整回滚才返回 rolled_back / 退出 0。
	hadSkip := res.Counts.Protected > 0 || res.Counts.Skipped > 0 || res.Counts.TombstonesHidden > 0
	if failed || partial || hadSkip || res.Counts.Failed > 0 || res.Counts.Conflicts > 0 {
		status = BatchRollbackPartial
		res.Status = StatusRollbackPartial
	}
	report, err := json.Marshal(map[string]any{"status": res.Status, "counts": res.Counts})
	if err != nil {
		return res, err
	}
	if err := q.UpdateMigrationBatchStatus(ctx, store.UpdateMigrationBatchStatusParams{
		ID: batch.ID, Status: status, Report: report,
		FinishedAt: pgtype.Timestamptz{Time: e.now().UTC(), Valid: true},
	}); err != nil {
		return res, fmt.Errorf("更新回滚批次状态失败: %w", err)
	}
	return res, nil
}

type rollbackFilesResult struct {
	filesDeleted    int
	filesKeptShared int
}

func (e *Engine) rollbackCreate(ctx context.Context, q *store.Queries, adapter Adapter, batchID int64, opts TargetOptions, batch store.MigrationBatch, change store.MigrationChange, rec store.MigrationRecord, oldRefs []store.MigrationFileRef) (rollbackFilesResult, error) {
	var out rollbackFilesResult
	current, readErr := adapter.Read(ctx, rec.EntityType, rec.NewID)
	if readErr == nil {
		if current.Digest != rec.TargetDigest {
			return out, ErrTargetModified
		}
		if err := adapter.Remove(ctx, rec.EntityType, rec.NewID); err != nil {
			return out, err
		}
	} else if !errors.Is(readErr, ErrTargetObjectNotFound) {
		return out, readErr
	}
	tx, err := e.Pool.Begin(ctx)
	if err != nil {
		return out, err
	}
	defer tx.Rollback(context.Background())
	tq := q.WithTx(tx)
	if _, err := tq.UpsertMigrationRecord(ctx, store.UpsertMigrationRecordParams{
		Env: opts.Env, Source: opts.Source, EntityType: rec.EntityType, OldID: rec.OldID,
		NewID: rec.NewID, Version: rec.Version, ContentDigest: rec.ContentDigest,
		TargetDigest: "", Batch: rec.Batch, CreatedByBatch: rec.CreatedByBatch,
		State: RecordRolledBack, Protected: rec.Protected, Metadata: rec.Metadata,
	}); err != nil {
		return out, err
	}
	if err := tq.DeleteMigrationFileRefs(ctx, store.DeleteMigrationFileRefsParams{
		Env: opts.Env, Source: opts.Source, EntityType: rec.EntityType, OldID: rec.OldID,
	}); err != nil {
		return out, err
	}
	if err := upsertRollbackChange(ctx, tq, batchID, opts, change, ChangeRolledBack, "created-item-removed", ""); err != nil {
		return out, err
	}
	if err := tx.Commit(ctx); err != nil {
		return out, err
	}
	deleted, kept, err := cleanupUnreferencedFiles(ctx, q, adapter, opts.Env, opts.Source, oldRefs, nil)
	if err != nil {
		return out, err
	}
	out.filesDeleted, out.filesKeptShared = deleted, kept
	return out, nil
}

func (e *Engine) rollbackUpdate(ctx context.Context, q *store.Queries, adapter Adapter, batchID int64, opts TargetOptions, batch store.MigrationBatch, change store.MigrationChange, rec store.MigrationRecord, oldRefs []store.MigrationFileRef) (rollbackFilesResult, error) {
	var out rollbackFilesResult
	if len(change.TargetBefore) == 0 || string(change.TargetBefore) == "null" {
		return out, fmt.Errorf("更新变更缺少 before-image，无法回滚")
	}
	current, readErr := adapter.Read(ctx, rec.EntityType, rec.NewID)
	if errors.Is(readErr, ErrTargetObjectNotFound) {
		return out, ErrTargetModified
	}
	if readErr != nil {
		return out, readErr
	}
	restored := TargetObject{}
	if current.Digest == change.TargetDigestBefore {
		// 中断重跑：目标已经被恢复到 before-image，只需补账本与文件引用。
		restored = current
	} else {
		if current.Digest != rec.TargetDigest {
			return out, ErrTargetModified
		}
		var rerr error
		restored, rerr = adapter.Restore(ctx, TargetRestore{
			EntityType: rec.EntityType, OldID: rec.OldID, NewID: rec.NewID,
			Before: change.TargetBefore, ExpectedDigest: change.TargetDigestBefore,
		})
		if rerr != nil {
			return out, rerr
		}
	}
	batchBefore := change.BatchBefore
	if batchBefore == "" {
		batchBefore = rec.CreatedByBatch
	}
	keepSet := map[string]bool{}
	for _, f := range restored.Files {
		keepSet[f.StoragePath] = true
	}
	tx, err := e.Pool.Begin(ctx)
	if err != nil {
		return out, err
	}
	defer tx.Rollback(context.Background())
	tq := q.WithTx(tx)
	if _, err := tq.UpsertMigrationRecord(ctx, store.UpsertMigrationRecordParams{
		Env: opts.Env, Source: opts.Source, EntityType: rec.EntityType, OldID: rec.OldID,
		NewID: rec.NewID, Version: change.VersionBefore, ContentDigest: change.ContentDigestBefore,
		TargetDigest: change.TargetDigestBefore, Batch: batchBefore, CreatedByBatch: rec.CreatedByBatch,
		State: RecordActive, Protected: rec.Protected, Metadata: rec.Metadata,
	}); err != nil {
		return out, err
	}
	if err := replaceFileRefs(ctx, tq, opts.Env, opts.Source, rec.EntityType, rec.OldID, batchBefore, restored.Files); err != nil {
		return out, err
	}
	if err := upsertRollbackChange(ctx, tq, batchID, opts, change, ChangeRolledBack, "updated-item-restored", ""); err != nil {
		return out, err
	}
	if err := tx.Commit(ctx); err != nil {
		return out, err
	}
	deleted, kept, err := cleanupUnreferencedFiles(ctx, q, adapter, opts.Env, opts.Source, oldRefs, keepSet)
	if err != nil {
		return out, err
	}
	out.filesDeleted, out.filesKeptShared = deleted, kept
	return out, nil
}
