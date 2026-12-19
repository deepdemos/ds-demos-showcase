package migration

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

func replaceFileRefs(ctx context.Context, q *store.Queries, env, source, entityType, oldID, batch string, files []TargetFile) error {
	if err := q.DeleteMigrationFileRefs(ctx, store.DeleteMigrationFileRefsParams{
		Env: env, Source: source, EntityType: entityType, OldID: oldID,
	}); err != nil {
		return err
	}
	for _, f := range files {
		if err := q.InsertMigrationFileRef(ctx, store.InsertMigrationFileRefParams{
			Env: env, Source: source, EntityType: entityType, OldID: oldID, Batch: batch,
			Sha256: f.SHA256, StoragePath: f.StoragePath, Size: f.Size, Role: f.Role,
		}); err != nil {
			return err
		}
	}
	return nil
}

func markChangeStatus(ctx context.Context, q *store.Queries, p store.UpsertMigrationChangeParams, status, reason, errMsg string) error {
	p.Status = status
	p.Reason = reason
	p.Error = errMsg
	p.TargetBefore = nonNullJSON(p.TargetBefore)
	p.TargetAfter = nonNullJSON(p.TargetAfter)
	_, err := q.UpsertMigrationChange(ctx, p)
	return err
}

func (e *Engine) applyCreate(ctx context.Context, q *store.Queries, adapter Adapter, batchID int64, batchName string, opts TargetOptions, entity SourceEntity, item PlanItem) (ChangeItem, error) {
	res := ChangeItem{EntityType: entity.EntityType, OldID: entity.OldID, NewID: entity.NewID, Slug: entity.Slug, Action: ActionCreate, Version: item.Version}
	var rec store.MigrationRecord
	hasRec := false
	if r, err := q.GetMigrationRecord(ctx, store.GetMigrationRecordParams{Env: opts.Env, Source: opts.Source, EntityType: entity.EntityType, OldID: entity.OldID}); err == nil {
		rec, hasRec = r, true
	} else if !errors.Is(err, pgx.ErrNoRows) {
		res.Status, res.Error = ChangeFailed, err.Error()
		return res, err
	}
	versionBefore, batchBefore := int64(0), ""
	if hasRec {
		versionBefore, batchBefore = rec.Version, rec.Batch
	}
	versionAfter := versionBefore + 1
	if item.Version > 0 {
		versionAfter = item.Version
	}
	var existing store.MigrationChange
	hasChange := false
	if ch, err := q.GetMigrationChange(ctx, store.GetMigrationChangeParams{BatchID: batchID, EntityType: entity.EntityType, OldID: entity.OldID, Action: ActionCreate}); err == nil {
		existing, hasChange = ch, true
	} else if !errors.Is(err, pgx.ErrNoRows) {
		res.Status, res.Error = ChangeFailed, err.Error()
		return res, err
	}
	if hasChange && existing.Status == ChangeApplied {
		if hasRec && rec.State == RecordActive && rec.CreatedByBatch == batchName {
			res.Status, res.Reason, res.Version = ChangeApplied, existing.Reason, existing.VersionAfter
			return res, nil
		}
		// 批次回滚后再次导入同一批次：旧的 applied 变更不再代表目标存在，按新一次 create 重放。
		hasChange, existing = false, store.MigrationChange{}
	}
	if hasChange && existing.VersionAfter > 0 {
		versionAfter = existing.VersionAfter
	}
	params := store.UpsertMigrationChangeParams{
		BatchID: batchID, Env: opts.Env, Source: opts.Source, EntityType: entity.EntityType, OldID: entity.OldID,
		NewID: entity.NewID, Action: ActionCreate, Status: ChangePending, Reason: item.Reason,
		TargetDigestAfter: entity.DesiredDigest, ContentDigestAfter: entity.ContentDigest,
		VersionBefore: versionBefore, VersionAfter: versionAfter, BatchBefore: batchBefore,
		TargetBefore: []byte("null"), TargetAfter: entity.Desired,
	}
	if hasChange {
		params.TargetBefore, params.TargetAfter = existing.TargetBefore, existing.TargetAfter
		params.TargetDigestAfter = existing.TargetDigestAfter
	}
	if !hasChange || existing.Status != ChangePending {
		if err := markChangeStatus(ctx, q, params, ChangePending, item.Reason, ""); err != nil {
			return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, err)
		}
	}
	res.Version = versionAfter
	if err := e.hookBefore(entity.EntityType, entity.OldID, ActionCreate); err != nil {
		return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, err)
	}
	alreadyWritten := false
	target, readErr := adapter.Read(ctx, entity.EntityType, entity.NewID)
	switch {
	case readErr == nil:
		if target.Digest != entity.DesiredDigest {
			res.Reason = "target-id-conflict"
			if cerr := recordConflictChange(ctx, q, opts, batchID, entity.EntityType, entity.OldID, entity.NewID,
				res.Reason, target.Digest, entity.ContentDigest, versionAfter); cerr != nil {
				return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, cerr)
			}
			res.Status = ChangeConflict
			return res, ErrTargetModified
		}
		alreadyWritten = true
	case errors.Is(readErr, ErrTargetObjectNotFound):
		if foundID, found, ferr := adapter.FindBySlug(ctx, entity.EntityType, entity.Slug); ferr != nil {
			return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, ferr)
		} else if found && foundID != entity.NewID {
			res.Reason = "target-slug-conflict:" + foundID
			if cerr := recordConflictChange(ctx, q, opts, batchID, entity.EntityType, entity.OldID, entity.NewID,
				res.Reason, entity.DesiredDigest, entity.ContentDigest, versionAfter); cerr != nil {
				return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, cerr)
			}
			res.Status = ChangeConflict
			return res, ErrTargetModified
		}
	default:
		return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, readErr)
	}
	if !alreadyWritten {
		written, err := adapter.Write(ctx, TargetWrite{
			EntityType: entity.EntityType, OldID: entity.OldID, NewID: entity.NewID, Slug: entity.Slug,
			Desired: entity.Desired, DesiredDigest: entity.DesiredDigest, Files: entity.Files,
		})
		if err != nil {
			return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, err)
		}
		if written.Digest != entity.DesiredDigest {
			err = fmt.Errorf("目标写入后摘要不一致: %s != %s", written.Digest, entity.DesiredDigest)
			return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, err)
		}
	}
	if err := e.hookAfterWrite(entity.EntityType, entity.OldID, ActionCreate); err != nil {
		return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, err)
	}
	if err := e.hookFailEntity(entity.EntityType, entity.OldID, ActionCreate); err != nil {
		return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, err)
	}
	tx, err := e.Pool.Begin(ctx)
	if err != nil {
		return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, err)
	}
	defer tx.Rollback(context.Background())
	tq := q.WithTx(tx)
	if _, err := tq.UpsertMigrationRecord(ctx, store.UpsertMigrationRecordParams{
		Env: opts.Env, Source: opts.Source, EntityType: entity.EntityType, OldID: entity.OldID,
		NewID: entity.NewID, Version: versionAfter, ContentDigest: entity.ContentDigest,
		TargetDigest: entity.DesiredDigest, Batch: batchName, CreatedByBatch: batchName,
		State: RecordActive, Protected: false, Metadata: metadataJSON(entity.Metadata),
	}); err != nil {
		return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, err)
	}
	if err := replaceFileRefs(ctx, tq, opts.Env, opts.Source, entity.EntityType, entity.OldID, batchName, entity.TargetFiles); err != nil {
		return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, err)
	}
	params.TargetAfter, params.TargetDigestAfter = entity.Desired, entity.DesiredDigest
	if err := markChangeStatus(ctx, tq, params, ChangeApplied, item.Reason, ""); err != nil {
		return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, err)
	}
	if err := tx.Commit(ctx); err != nil {
		res.Status, res.Error = ChangeFailed, err.Error()
		return res, err
	}
	res.Status, res.Reason = ChangeApplied, item.Reason
	return res, nil
}

func (e *Engine) applyUpdate(ctx context.Context, q *store.Queries, adapter Adapter, batchID int64, batchName string, opts TargetOptions, entity SourceEntity, item PlanItem) (ChangeItem, error) {
	res := ChangeItem{EntityType: entity.EntityType, OldID: entity.OldID, NewID: entity.NewID, Slug: entity.Slug, Action: ActionUpdate, Version: item.Version}
	rec, err := q.GetMigrationRecord(ctx, store.GetMigrationRecordParams{Env: opts.Env, Source: opts.Source, EntityType: entity.EntityType, OldID: entity.OldID})
	if err != nil {
		res.Status, res.Error = ChangeFailed, err.Error()
		return res, err
	}
	newID := rec.NewID
	if newID == "" {
		newID = entity.NewID
	}
	res.NewID = newID
	var existing store.MigrationChange
	hasChange := false
	if ch, err := q.GetMigrationChange(ctx, store.GetMigrationChangeParams{BatchID: batchID, EntityType: entity.EntityType, OldID: entity.OldID, Action: ActionUpdate}); err == nil {
		existing, hasChange = ch, true
	} else if !errors.Is(err, pgx.ErrNoRows) {
		res.Status, res.Error = ChangeFailed, err.Error()
		return res, err
	}
	if hasChange && existing.Status == ChangeApplied {
		if rec.State == RecordActive && rec.Batch == batchName && rec.TargetDigest == existing.TargetDigestAfter {
			res.Status, res.Reason, res.Version = ChangeApplied, existing.Reason, existing.VersionAfter
			return res, nil
		}
		// 该更新批次已被回滚（记录已恢复为旧批次/旧摘要），再次导入时按新一次 update 重放。
		hasChange, existing = false, store.MigrationChange{}
	}
	if hasChange && !reusableUpdateChange(existing) {
		// 冲突行或 before-image 被清空的旧 update 行不可复用：按当前目标与账本值重建 before-image。
		hasChange, existing = false, store.MigrationChange{}
	}
	var params store.UpsertMigrationChangeParams
	if hasChange {
		params = store.UpsertMigrationChangeParams{
			BatchID: batchID, Env: opts.Env, Source: opts.Source, EntityType: entity.EntityType, OldID: entity.OldID,
			NewID: newID, Action: ActionUpdate, Status: ChangePending, Reason: item.Reason,
			TargetDigestBefore: existing.TargetDigestBefore, TargetDigestAfter: entity.DesiredDigest,
			ContentDigestBefore: existing.ContentDigestBefore, ContentDigestAfter: entity.ContentDigest,
			VersionBefore: existing.VersionBefore, VersionAfter: existing.VersionAfter, BatchBefore: existing.BatchBefore,
			TargetBefore: existing.TargetBefore, TargetAfter: entity.Desired,
		}
		if params.VersionAfter <= params.VersionBefore {
			params.VersionAfter = rec.Version + 1
		}
	} else {
		current, readErr := adapter.Read(ctx, entity.EntityType, newID)
		if readErr != nil {
			res.Status, res.Error = ChangeFailed, readErr.Error()
			return res, readErr
		}
		if current.Digest != rec.TargetDigest {
			reason := "manual-modification"
			if current.Digest == entity.DesiredDigest {
				reason = "resume-without-change-row"
			}
			if cerr := recordConflictChange(ctx, q, opts, batchID, entity.EntityType, entity.OldID, newID,
				reason, current.Digest, rec.ContentDigest, rec.Version); cerr != nil {
				return e.failChange(ctx, q, res, store.UpsertMigrationChangeParams{
					BatchID: batchID, Env: opts.Env, Source: opts.Source, EntityType: entity.EntityType, OldID: entity.OldID,
					NewID: newID, Action: ActionUpdate, TargetBefore: current.Raw, TargetAfter: entity.Desired,
				}, ChangeFailed, item.Reason, cerr)
			}
			res.ManualConflict = reason == "manual-modification"
			res.Status, res.Reason, res.Error = ChangeConflict, reason, ""
			return res, ErrTargetModified
		}
		params = store.UpsertMigrationChangeParams{
			BatchID: batchID, Env: opts.Env, Source: opts.Source, EntityType: entity.EntityType, OldID: entity.OldID,
			NewID: newID, Action: ActionUpdate, Status: ChangePending, Reason: item.Reason,
			TargetDigestBefore: current.Digest, TargetDigestAfter: entity.DesiredDigest,
			ContentDigestBefore: rec.ContentDigest, ContentDigestAfter: entity.ContentDigest,
			VersionBefore: rec.Version, VersionAfter: rec.Version + 1, BatchBefore: rec.Batch,
			TargetBefore: current.Raw, TargetAfter: entity.Desired,
		}
		if err := markChangeStatus(ctx, q, params, ChangePending, item.Reason, ""); err != nil {
			return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, err)
		}
	}
	res.Version = params.VersionAfter
	if err := e.hookBefore(entity.EntityType, entity.OldID, ActionUpdate); err != nil {
		return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, err)
	}
	current, readErr := adapter.Read(ctx, entity.EntityType, newID)
	if readErr != nil {
		return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, readErr)
	}
	if foundID, found, ferr := adapter.FindBySlug(ctx, entity.EntityType, entity.Slug); ferr != nil {
		return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, ferr)
	} else if found && foundID != newID {
		reason := "target-slug-conflict:" + foundID
		if cerr := recordConflictChange(ctx, q, opts, batchID, entity.EntityType, entity.OldID, newID,
			reason, current.Digest, rec.ContentDigest, rec.Version); cerr != nil {
			return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, cerr)
		}
		res.ManualConflict = false
		res.Status, res.Reason, res.Error = ChangeConflict, reason, ""
		return res, ErrTargetModified
	}
	alreadyWritten := false
	switch current.Digest {
	case entity.DesiredDigest:
		alreadyWritten = true
	case params.TargetDigestBefore:
		// 尚未写目标
	default:
		if cerr := recordConflictChange(ctx, q, opts, batchID, entity.EntityType, entity.OldID, newID,
			"manual-modification", current.Digest, rec.ContentDigest, rec.Version); cerr != nil {
			return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, cerr)
		}
		res.ManualConflict = true
		res.Status, res.Reason, res.Error = ChangeConflict, "manual-modification", ""
		return res, ErrTargetModified
	}
	if !alreadyWritten {
		written, err := adapter.Write(ctx, TargetWrite{
			EntityType: entity.EntityType, OldID: entity.OldID, NewID: newID, Slug: entity.Slug,
			Desired: entity.Desired, DesiredDigest: entity.DesiredDigest, Files: entity.Files,
		})
		if err != nil {
			return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, err)
		}
		if written.Digest != entity.DesiredDigest {
			err = fmt.Errorf("目标写入后摘要不一致: %s != %s", written.Digest, entity.DesiredDigest)
			return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, err)
		}
	}
	if err := e.hookAfterWrite(entity.EntityType, entity.OldID, ActionUpdate); err != nil {
		return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, err)
	}
	if err := e.hookFailEntity(entity.EntityType, entity.OldID, ActionUpdate); err != nil {
		return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, err)
	}
	tx, err := e.Pool.Begin(ctx)
	if err != nil {
		return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, err)
	}
	defer tx.Rollback(context.Background())
	tq := q.WithTx(tx)
	if _, err := tq.UpsertMigrationRecord(ctx, store.UpsertMigrationRecordParams{
		Env: opts.Env, Source: opts.Source, EntityType: entity.EntityType, OldID: entity.OldID,
		NewID: newID, Version: params.VersionAfter, ContentDigest: entity.ContentDigest,
		TargetDigest: entity.DesiredDigest, Batch: batchName, CreatedByBatch: rec.CreatedByBatch,
		State: RecordActive, Protected: rec.Protected, Metadata: metadataJSON(entity.Metadata),
	}); err != nil {
		return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, err)
	}
	if err := replaceFileRefs(ctx, tq, opts.Env, opts.Source, entity.EntityType, entity.OldID, batchName, entity.TargetFiles); err != nil {
		return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, err)
	}
	params.TargetAfter, params.TargetDigestAfter = entity.Desired, entity.DesiredDigest
	if err := markChangeStatus(ctx, tq, params, ChangeApplied, item.Reason, ""); err != nil {
		return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, err)
	}
	if err := tx.Commit(ctx); err != nil {
		res.Status, res.Error = ChangeFailed, err.Error()
		return res, err
	}
	res.Status, res.Reason = ChangeApplied, item.Reason
	return res, nil
}

func (e *Engine) applyWithdrawOrDelete(ctx context.Context, q *store.Queries, adapter Adapter, batchID int64, batchName string, opts TargetOptions, item PlanItem, action string) (ChangeItem, error) {
	res := ChangeItem{EntityType: item.EntityType, OldID: item.OldID, NewID: item.NewID, Slug: item.Slug, Action: action, Version: item.Version}
	rec, err := q.GetMigrationRecord(ctx, store.GetMigrationRecordParams{Env: opts.Env, Source: opts.Source, EntityType: item.EntityType, OldID: item.OldID})
	if err != nil {
		res.Status, res.Error = ChangeFailed, err.Error()
		return res, err
	}
	if rec.State == RecordWithdrawn || rec.State == RecordDeleted {
		res.Status, res.Reason = ChangeSkipped, "already-"+rec.State
		return res, nil
	}
	if rec.State != RecordActive {
		res.Status, res.Reason = ChangeSkipped, "state-"+rec.State
		return res, nil
	}
	newID := rec.NewID
	res.NewID = newID
	var existing store.MigrationChange
	hasChange := false
	if ch, err := q.GetMigrationChange(ctx, store.GetMigrationChangeParams{BatchID: batchID, EntityType: item.EntityType, OldID: item.OldID, Action: action}); err == nil {
		existing, hasChange = ch, true
	} else if !errors.Is(err, pgx.ErrNoRows) {
		res.Status, res.Error = ChangeFailed, err.Error()
		return res, err
	}
	if hasChange && existing.Status == ChangeApplied {
		res.Status, res.Reason, res.Version = ChangeApplied, existing.Reason, existing.VersionAfter
		return res, nil
	}
	manual := item.ManualConflict
	params := store.UpsertMigrationChangeParams{
		BatchID: batchID, Env: opts.Env, Source: opts.Source, EntityType: item.EntityType, OldID: item.OldID,
		NewID: newID, Action: action, Status: ChangePending, Reason: item.Reason,
		TargetDigestBefore: rec.TargetDigest, ContentDigestBefore: rec.ContentDigest, ContentDigestAfter: rec.ContentDigest,
		VersionBefore: rec.Version, VersionAfter: rec.Version, BatchBefore: rec.Batch,
		TargetBefore: []byte("null"), TargetAfter: []byte("null"),
	}
	if hasChange {
		params.TargetDigestBefore, params.TargetBefore = existing.TargetDigestBefore, existing.TargetBefore
		if existing.Status != ChangePending {
			if err := markChangeStatus(ctx, q, params, ChangePending, item.Reason, ""); err != nil {
				return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, err)
			}
		}
	} else {
		target, readErr := adapter.Read(ctx, item.EntityType, newID)
		if errors.Is(readErr, ErrTargetObjectNotFound) {
			if err := e.finalizeTombstoneMissing(ctx, q, batchID, batchName, opts, rec, params, item, action); err != nil {
				res.Status, res.Error = ChangeFailed, err.Error()
				return res, err
			}
			res.Status, res.Reason = ChangeApplied, item.Reason+":target-missing"
			return res, nil
		}
		if readErr != nil {
			res.Status, res.Error = ChangeFailed, readErr.Error()
			return res, readErr
		}
		params.TargetDigestBefore, params.TargetBefore = target.Digest, target.Raw
		if target.Digest != rec.TargetDigest {
			manual = true
		}
		if err := markChangeStatus(ctx, q, params, ChangePending, item.Reason, ""); err != nil {
			return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, err)
		}
	}
	if err := e.hookBefore(item.EntityType, item.OldID, action); err != nil {
		return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, err)
	}
	current, readErr := adapter.Read(ctx, item.EntityType, newID)
	var hidden TargetObject
	if errors.Is(readErr, ErrTargetObjectNotFound) {
		if err := e.finalizeTombstoneMissing(ctx, q, batchID, batchName, opts, rec, params, item, action); err != nil {
			res.Status, res.Error = ChangeFailed, err.Error()
			return res, err
		}
		res.Status, res.Reason, res.ManualConflict = ChangeApplied, item.Reason+":target-missing", manual
		return res, nil
	}
	if readErr != nil {
		return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, readErr)
	}
	if !current.Visible {
		hidden = current
	} else {
		hidden, readErr = adapter.Withdraw(ctx, TargetWithdraw{EntityType: item.EntityType, OldID: item.OldID, NewID: newID, Reason: item.Reason})
		if readErr != nil {
			return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, readErr)
		}
	}
	if hidden.Visible {
		err = fmt.Errorf("撤回后目标对象仍可见")
		return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, err)
	}
	if err := e.hookAfterWrite(item.EntityType, item.OldID, action); err != nil {
		return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, err)
	}
	if err := e.hookFailEntity(item.EntityType, item.OldID, action); err != nil {
		return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, err)
	}
	state := RecordWithdrawn
	if action == ActionDelete {
		state = RecordDeleted
	}
	tx, err := e.Pool.Begin(ctx)
	if err != nil {
		return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, err)
	}
	defer tx.Rollback(context.Background())
	tq := q.WithTx(tx)
	if _, err := tq.UpsertMigrationRecord(ctx, store.UpsertMigrationRecordParams{
		Env: opts.Env, Source: opts.Source, EntityType: rec.EntityType, OldID: rec.OldID,
		NewID: newID, Version: rec.Version, ContentDigest: rec.ContentDigest,
		TargetDigest: hidden.Digest, Batch: batchName, CreatedByBatch: rec.CreatedByBatch,
		State: state, Protected: rec.Protected, Metadata: rec.Metadata,
	}); err != nil {
		return e.failChange(ctx, q, res, params, ChangeFailed, item.Reason, err)
	}
	reason := item.Reason
	if manual {
		reason += ":manual-modified"
	}
	params.TargetDigestAfter, params.TargetAfter = hidden.Digest, hidden.Raw
	if err := markChangeStatus(ctx, tq, params, ChangeApplied, reason, ""); err != nil {
		res.Status, res.Error = ChangeFailed, err.Error()
		return res, err
	}
	if err := tx.Commit(ctx); err != nil {
		res.Status, res.Error = ChangeFailed, err.Error()
		return res, err
	}
	res.Status, res.Reason, res.ManualConflict = ChangeApplied, reason, manual
	return res, nil
}

func (e *Engine) finalizeTombstoneMissing(ctx context.Context, q *store.Queries, batchID int64, batchName string, opts TargetOptions, rec store.MigrationRecord, params store.UpsertMigrationChangeParams, item PlanItem, action string) error {
	state := RecordWithdrawn
	if action == ActionDelete {
		state = RecordDeleted
	}
	tx, err := e.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(context.Background())
	tq := q.WithTx(tx)
	if _, err := tq.UpsertMigrationRecord(ctx, store.UpsertMigrationRecordParams{
		Env: opts.Env, Source: opts.Source, EntityType: rec.EntityType, OldID: rec.OldID,
		NewID: rec.NewID, Version: rec.Version, ContentDigest: rec.ContentDigest,
		TargetDigest: "", Batch: batchName, CreatedByBatch: rec.CreatedByBatch,
		State: state, Protected: rec.Protected, Metadata: rec.Metadata,
	}); err != nil {
		return err
	}
	params.TargetDigestAfter, params.TargetAfter = "", []byte("null")
	if err := markChangeStatus(ctx, tq, params, ChangeApplied, item.Reason+":target-missing", ""); err != nil {
		return err
	}
	return tx.Commit(ctx)
}
