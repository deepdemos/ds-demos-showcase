package migration

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// Engine 是迁移引擎：持有目标库连接、目标存储根、实体适配器与账本查询。
// 事务边界：每个 create/update/withdraw/delete 的账本落库在各自的事务里提交；
// 目标文件/对象写入在事务外先做，失败/中断后重跑通过确定性 new_id + 目标摘要识别已写状态。
type Engine struct {
	Pool                 *pgxpool.Pool
	Q                    *store.Queries
	StorageRoot          string
	Adapters             []Adapter
	ProtectedEntityTypes map[string]bool
	Hooks                Hooks
	Now                  func() time.Time
}

// NewEngine 装配迁移引擎。ProtectedEntityTypes 默认保护账号/身份类对象不被批次回滚删除。
func NewEngine(pool *pgxpool.Pool, storageRoot string, adapters []Adapter, hooks Hooks) *Engine {
	e := &Engine{
		Pool:        pool,
		StorageRoot: storageRoot,
		Adapters:    adapters,
		ProtectedEntityTypes: map[string]bool{
			"account":  true,
			"identity": true,
			"original": true,
		},
		Hooks: hooks,
		Now:   time.Now,
	}
	if pool != nil {
		e.Q = store.New(pool)
	}
	return e
}

func (e *Engine) queries() *store.Queries {
	if e.Q != nil {
		return e.Q
	}
	if e.Pool != nil {
		e.Q = store.New(e.Pool)
		return e.Q
	}
	return nil
}

func nonNullJSON(b []byte) []byte {
	if len(b) == 0 {
		return []byte("null")
	}
	return b
}

func metadataJSON(meta map[string]any) []byte {
	if len(meta) == 0 {
		return []byte("{}")
	}
	raw, err := json.Marshal(meta)
	if err != nil {
		return []byte("{}")
	}
	return raw
}

func (e *Engine) now() time.Time {
	if e.Now != nil {
		return e.Now()
	}
	return time.Now()
}

func (e *Engine) hookBefore(entityType, oldID, action string) error {
	if h := e.Hooks.BeforeApply; h != nil {
		return h(entityType, oldID, action)
	}
	return nil
}

func (e *Engine) hookAfterWrite(entityType, oldID, action string) error {
	if h := e.Hooks.AfterTargetWrite; h != nil {
		return h(entityType, oldID, action)
	}
	return nil
}

func (e *Engine) hookFailEntity(entityType, oldID, action string) error {
	if h := e.Hooks.FailEntity; h != nil {
		return h(entityType, oldID, action)
	}
	return nil
}

func (e *Engine) adapterFor(entityType string) (Adapter, error) {
	for _, adapter := range e.Adapters {
		if adapter != nil && adapter.Handles(entityType) {
			return adapter, nil
		}
	}
	return nil, fmt.Errorf("%w: %s", ErrUnsupportedEntity, entityType)
}

// recordConflictChange 把冲突报告写入独立的 action=conflict 行，绝不覆盖同批次同实体的
// create/update/withdraw/delete 行，从而保留已应用或待续跑行的 before-image 与状态。
func recordConflictChange(ctx context.Context, q *store.Queries, opts TargetOptions, batchID int64, entityType, oldID, newID, reason, targetDigest, contentDigest string, version int64) error {
	_, err := q.UpsertMigrationChange(ctx, store.UpsertMigrationChangeParams{
		BatchID: batchID, Env: opts.Env, Source: opts.Source, EntityType: entityType, OldID: oldID,
		NewID: newID, Action: ActionConflict, Status: ChangeConflict, Reason: reason,
		TargetDigestBefore: targetDigest, TargetDigestAfter: targetDigest,
		ContentDigestBefore: contentDigest, ContentDigestAfter: contentDigest,
		VersionBefore: version, VersionAfter: version,
		TargetBefore: []byte("null"), TargetAfter: []byte("null"),
	})
	return err
}

// reusableUpdateChange 只有真正处于 pending/failed 且带合法 before-image 的 update 行才可续跑；
// 冲突行或 before-image 被清空（null/空）的旧行必须按当前目标与账本值重建 before-image。
func reusableUpdateChange(ch store.MigrationChange) bool {
	if ch.Status != ChangePending && ch.Status != ChangeFailed {
		return false
	}
	trimmed := bytes.TrimSpace(ch.TargetBefore)
	return len(trimmed) > 0 && string(trimmed) != "null"
}

// failChange 统一把变更记为 failed 并更新返回值，避免每个分支重复写同一段错误处理。
func (e *Engine) failChange(ctx context.Context, q *store.Queries, res ChangeItem, p store.UpsertMigrationChangeParams, status, reason string, err error) (ChangeItem, error) {
	msg := ""
	if err != nil {
		msg = err.Error()
	}
	_ = markChangeStatus(ctx, q, p, status, reason, msg)
	res.Status, res.Reason, res.Error = status, reason, msg
	return res, err
}

func normalizeTargetOptions(opts TargetOptions) TargetOptions {
	if strings.TrimSpace(opts.Source) == "" {
		opts.Source = DefaultSource
	}
	opts.MinFreeMiB = normalizeMinFreeMiB(opts.MinFreeMiB)
	return opts
}

func (e *Engine) ensureBatch(ctx context.Context, q *store.Queries, opts TargetOptions, pkg *Package, preflight PreflightReport) (int64, error) {
	existing, err := q.GetMigrationBatch(ctx, store.GetMigrationBatchParams{
		Env: opts.Env, Source: opts.Source, Batch: pkg.Manifest.Batch,
	})
	if err == nil {
		if existing.ManifestSha256 != pkg.ManifestSHA256 {
			return 0, fmt.Errorf("%w: %s（已记录 %s，本次 %s）", ErrBatchConflict, pkg.Manifest.Batch, existing.ManifestSha256, pkg.ManifestSHA256)
		}
		return existing.ID, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return 0, fmt.Errorf("读取批次失败: %w", err)
	}
	captured := pgtype.Timestamptz{}
	if t, parseErr := time.Parse(time.RFC3339, pkg.Manifest.Source.CapturedAt); parseErr == nil {
		captured = pgtype.Timestamptz{Time: t.UTC(), Valid: true}
	}
	id, err := q.InsertMigrationBatch(ctx, store.InsertMigrationBatchParams{
		Env:                 opts.Env,
		Source:              opts.Source,
		Batch:               pkg.Manifest.Batch,
		ManifestSha256:      pkg.ManifestSHA256,
		AllowlistVersion:    pkg.Manifest.AllowlistVersion,
		SourceCapturedAt:    captured,
		RecoveryPointRef:    preflight.RecoveryPoint,
		RecoveryPointSha256: preflight.RecoverySHA,
		Status:              BatchImporting,
		Report:              []byte("{}"),
	})
	if err != nil {
		return 0, fmt.Errorf("创建批次记录失败: %w", err)
	}
	return id, nil
}

// Import 执行（或续跑）一个完整批次的手动增量导入。不完整导出在 Plan 阶段被整批拒绝，不产生任何写入。
func (e *Engine) Import(ctx context.Context, opts TargetOptions, pkg *Package) (*ImportResult, error) {
	opts = normalizeTargetOptions(opts)
	if opts.AdapterName == LegacyAdapterName {
		return e.legacyImport(ctx, opts, pkg)
	}
	plan, planErr := e.Plan(ctx, opts, pkg)
	res := &ImportResult{
		Status:              StatusCompleted,
		Complete:            pkg.Complete,
		CompletenessReasons: append([]string(nil), pkg.CompletenessReasons...),
		Batch:               pkg.Manifest.Batch,
		Env:                 opts.Env,
		Source:              opts.Source,
		TargetID:            opts.TargetID,
		Items:               []ChangeItem{},
		Preflight:           plan.Preflight,
		Estimated:           plan.Estimated,
	}
	if planErr != nil {
		res.Status = plan.Status
		return res, planErr
	}
	q := e.queries()
	if q == nil {
		return res, fmt.Errorf("%w: 未配置目标数据库", ErrPreflight)
	}
	batchID, err := e.ensureBatch(ctx, q, opts, pkg, plan.Preflight)
	if err != nil {
		return res, err
	}
	entities, err := BuildFixtureEntities(pkg, opts.Env, opts.Source)
	if err != nil {
		return res, err
	}
	entityByOld := map[string]SourceEntity{}
	for _, entity := range entities {
		entityByOld[entity.OldID] = entity
	}
	adapter, err := e.adapterFor(FixtureEntityType)
	if err != nil {
		return res, err
	}
	failed := false
	for _, item := range plan.Items {
		switch item.Action {
		case PlanUnchanged:
			res.Counts.Unchanged++
			res.Items = append(res.Items, ChangeItem{
				EntityType: item.EntityType, OldID: item.OldID, NewID: item.NewID, Slug: item.Slug,
				Action: PlanUnchanged, Status: ChangeSkipped, Reason: item.Reason, Version: item.Version,
			})
		case PlanConflict:
			intended := item.IntendedAction
			if intended == "" {
				intended = ActionCreate
			}
			if err := recordConflictChange(ctx, q, opts, batchID, item.EntityType, item.OldID, item.NewID,
				item.Reason, item.TargetDigest, item.ContentDigest, item.Version); err != nil {
				return res, fmt.Errorf("记录冲突失败: %w", err)
			}
			res.Counts.Conflicts++
			res.Items = append(res.Items, ChangeItem{
				EntityType: item.EntityType, OldID: item.OldID, NewID: item.NewID, Slug: item.Slug,
				Action: intended, Status: ChangeConflict, Reason: item.Reason, Version: item.Version, ManualConflict: item.ManualConflict,
			})
		case PlanCreate, PlanUpdate, PlanWithdraw, PlanDelete:
			entity := entityByOld[item.OldID]
			var ch ChangeItem
			var applyErr error
			switch item.Action {
			case PlanCreate:
				ch, applyErr = e.applyCreate(ctx, q, adapter, batchID, pkg.Manifest.Batch, opts, entity, item)
			case PlanUpdate:
				ch, applyErr = e.applyUpdate(ctx, q, adapter, batchID, pkg.Manifest.Batch, opts, entity, item)
			case PlanWithdraw, PlanDelete:
				ch, applyErr = e.applyWithdrawOrDelete(ctx, q, adapter, batchID, pkg.Manifest.Batch, opts, item, item.Action)
			}
			if ch.EntityType == "" {
				ch.EntityType, ch.OldID, ch.NewID, ch.Slug, ch.Action = item.EntityType, item.OldID, item.NewID, item.Slug, item.Action
			}
			if applyErr != nil && ch.Error == "" {
				ch.Error = applyErr.Error()
			}
			res.Items = append(res.Items, ch)
			switch ch.Status {
			case ChangeApplied:
				switch item.Action {
				case PlanCreate:
					res.Counts.Created++
				case PlanUpdate:
					res.Counts.Updated++
				case PlanWithdraw:
					res.Counts.Withdrawn++
				case PlanDelete:
					res.Counts.Deleted++
				}
				if ch.ManualConflict {
					res.Counts.Conflicts++
				}
			case ChangeConflict:
				res.Counts.Conflicts++
			case ChangeSkipped:
				res.Counts.Skipped++
			default:
				res.Counts.Failed++
				failed = true
			}
		}
	}
	status := BatchCompleted
	res.Status = StatusCompleted
	if failed || res.Counts.Failed > 0 {
		status = BatchPartial
		res.Status = StatusPartial
	}
	report, err := json.Marshal(map[string]any{
		"status":  res.Status,
		"counts":  res.Counts,
		"success": res.Counts.Created + res.Counts.Updated + res.Counts.Withdrawn + res.Counts.Deleted,
	})
	if err != nil {
		return res, err
	}
	if err := q.UpdateMigrationBatchStatus(ctx, store.UpdateMigrationBatchStatusParams{
		ID:         batchID,
		Status:     status,
		Report:     report,
		FinishedAt: pgtype.Timestamptz{Time: e.now().UTC(), Valid: true},
	}); err != nil {
		return res, fmt.Errorf("更新批次状态失败: %w", err)
	}
	return res, nil
}

// Verify 只读校验：批次包完整性、启动前检查、账本映射与目标对象/文件摘要一致性（不写目标或账本）。
func (e *Engine) Verify(ctx context.Context, opts TargetOptions, pkg *Package) (*VerifyResult, error) {
	opts = normalizeTargetOptions(opts)
	if opts.AdapterName == LegacyAdapterName {
		return e.legacyVerify(ctx, opts, pkg)
	}
	res := &VerifyResult{
		Status:              StatusVerified,
		Complete:            pkg.Complete,
		CompletenessReasons: append([]string(nil), pkg.CompletenessReasons...),
		Batch:               pkg.Manifest.Batch,
		Env:                 opts.Env,
		Source:              opts.Source,
		TargetID:            opts.TargetID,
		Checks:              []VerifyCheck{},
	}
	checks := &res.Checks
	addCheck := func(name string, ok bool, detail string) {
		*checks = append(*checks, VerifyCheck{Name: name, OK: ok, Detail: detail})
	}
	addCheck("manifest-complete", pkg.Complete, strings.Join(pkg.CompletenessReasons, "; "))
	if !pkg.Complete {
		res.OK = false
		res.Status = StatusVerifyFailed
		return res, &IncompleteError{Reasons: pkg.CompletenessReasons}
	}
	adapter, err := e.adapterFor(FixtureEntityType)
	if err != nil {
		return res, err
	}
	entities, err := BuildFixtureEntities(pkg, opts.Env, opts.Source)
	if err != nil {
		return res, err
	}
	estimate := EstimateUsage(pkg, len(entities), normalizeMinFreeMiB(opts.MinFreeMiB))
	q := e.queries()
	preflight, _, err := CheckPreflight(ctx, q, opts, e.StorageRoot, estimate)
	res.Preflight = preflight
	addCheck("preflight", preflight.OK, strings.Join(preflight.Reasons, "; "))
	if err != nil {
		res.OK = false
		res.Status = StatusVerifyFailed
		return res, err
	}
	entityByOld := map[string]SourceEntity{}
	for _, entity := range entities {
		entityByOld[entity.OldID] = entity
	}
	records, err := q.ListMigrationRecords(ctx, store.ListMigrationRecordsParams{Env: opts.Env, Source: opts.Source, EntityType: FixtureEntityType})
	if err != nil {
		return res, fmt.Errorf("读取映射账本失败: %w", err)
	}
	recordByOld := map[string]store.MigrationRecord{}
	for _, rec := range records {
		recordByOld[rec.OldID] = rec
		res.RecordsChecked++
		checkRecordIntegrity(ctx, q, adapter, rec, entityByOld, &res.FilesChecked, addCheck)
	}
	for _, entity := range entities {
		rec, ok := recordByOld[entity.OldID]
		if !ok {
			addCheck("record:"+entity.OldID, false, "批次包对象没有账本映射记录")
			continue
		}
		if rec.State == RecordActive && rec.ContentDigest != entity.ContentDigest {
			addCheck("content:"+entity.OldID, false, fmt.Sprintf("账本内容摘要 %s ≠ 当前包 %s", rec.ContentDigest, entity.ContentDigest))
		}
	}
	allOK := true
	for _, check := range res.Checks {
		if !check.OK {
			allOK = false
			break
		}
	}
	res.OK = allOK
	if allOK {
		res.Status = StatusVerified
	} else {
		res.Status = StatusVerifyFailed
	}
	return res, nil
}

func checkRecordIntegrity(ctx context.Context, q *store.Queries, adapter Adapter, rec store.MigrationRecord, entities map[string]SourceEntity, filesChecked *int, addCheck func(string, bool, string)) {
	prefix := rec.EntityType + ":" + rec.OldID + ":"
	if rec.State == RecordRolledBack {
		target, err := adapter.Read(ctx, rec.EntityType, rec.NewID)
		if err == nil {
			addCheck(prefix+"rolled-back-absent", false, "已回滚记录仍有目标对象 "+target.NewID)
		} else if !errors.Is(err, ErrTargetObjectNotFound) {
			addCheck(prefix+"rolled-back-absent", false, err.Error())
		} else {
			addCheck(prefix+"rolled-back-absent", true, "")
		}
		return
	}
	target, err := adapter.Read(ctx, rec.EntityType, rec.NewID)
	if err != nil {
		addCheck(prefix+"target-exists", false, err.Error())
		return
	}
	addCheck(prefix+"target-exists", true, "")
	switch rec.State {
	case RecordActive:
		if target.Digest != rec.TargetDigest {
			addCheck(prefix+"target-digest", false, fmt.Sprintf("目标摘要 %s ≠ 账本 %s（可能被人工修改）", target.Digest, rec.TargetDigest))
		} else {
			addCheck(prefix+"target-digest", true, "")
		}
		if !target.Visible {
			addCheck(prefix+"visible", false, "active 记录的目标对象不可见")
		} else {
			addCheck(prefix+"visible", true, "")
		}
		if entity, ok := entities[rec.OldID]; ok && entity.NewID != rec.NewID {
			addCheck(prefix+"new-id", false, fmt.Sprintf("账本 new_id=%s，当前包生成 %s", rec.NewID, entity.NewID))
		}
	case RecordWithdrawn, RecordDeleted:
		if target.Visible {
			addCheck(prefix+"hidden", false, "已撤回/删除记录仍处于展示状态")
		} else {
			addCheck(prefix+"hidden", true, "")
		}
	}
	refs, err := q.ListMigrationFileRefs(ctx, store.ListMigrationFileRefsParams{Env: rec.Env, Source: rec.Source, EntityType: rec.EntityType, OldID: rec.OldID})
	if err != nil {
		addCheck(prefix+"files", false, err.Error())
		return
	}
	if rec.State == RecordRolledBack && len(refs) > 0 {
		addCheck(prefix+"files-clean", false, "已回滚记录仍保留文件引用")
	}
	seen := map[string]bool{}
	for _, ref := range refs {
		seen[ref.StoragePath] = true
		*filesChecked = *filesChecked + 1
		if err := adapter.VerifyFile(ctx, ref.StoragePath, ref.Sha256, ref.Size); err != nil {
			addCheck(prefix+"file:"+ref.StoragePath, false, err.Error())
		}
	}
	for _, f := range target.Files {
		if !seen[f.StoragePath] {
			addCheck(prefix+"file-ref:"+f.StoragePath, false, "目标对象引用的文件没有账本引用")
		}
	}
}
