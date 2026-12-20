package migration

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"

	"github.com/jackc/pgx/v5"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

func slugFromRecordMetadata(metadata []byte) string {
	if len(metadata) == 0 {
		return ""
	}
	var meta map[string]any
	if err := json.Unmarshal(metadata, &meta); err != nil {
		return ""
	}
	if s, ok := meta["slug"].(string); ok {
		return s
	}
	return ""
}

// pendingChangeForResume 读取当前批次里该实体某动作的未完成变更（只读），用于中断后重跑识别「目标已写、
// 账本未落」的状态，避免把暂停/崩溃后的目标误判成人工修改冲突。
func pendingChangeForResume(ctx context.Context, q *store.Queries, batchID int64, entityType, oldID, action string) (*store.MigrationChange, error) {
	if batchID == 0 {
		return nil, nil
	}
	ch, err := q.GetMigrationChange(ctx, store.GetMigrationChangeParams{
		BatchID: batchID, EntityType: entityType, OldID: oldID, Action: action,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	if ch.Status == ChangePending || ch.Status == ChangeFailed {
		return &ch, nil
	}
	return nil, nil
}

// Plan 只读预演：不写目标业务数据、不写账本；输出新增/更新/冲突/撤回/删除/未变化/缺失与预计占用。
func (e *Engine) Plan(ctx context.Context, opts TargetOptions, pkg *Package) (*PlanResult, error) {
	opts = normalizeTargetOptions(opts)
	if opts.AdapterName == LegacyAdapterName {
		return e.legacyPlan(ctx, opts, pkg)
	}
	res := &PlanResult{
		Status:              StatusPlanned,
		Complete:            pkg.Complete,
		CompletenessReasons: append([]string(nil), pkg.CompletenessReasons...),
		Batch:               pkg.Manifest.Batch,
		Env:                 opts.Env,
		Source:              opts.Source,
		TargetID:            opts.TargetID,
		Items:               []PlanItem{},
		MissingFiles:        append([]ManifestMissing(nil), pkg.Manifest.MissingFiles...),
	}
	if res.MissingFiles == nil {
		res.MissingFiles = []ManifestMissing{}
	}
	res.Counts.Missing = len(res.MissingFiles)
	if !pkg.Complete {
		res.Status = StatusIncompleteExport
		return res, &IncompleteError{Reasons: pkg.CompletenessReasons}
	}
	adapter, err := e.adapterFor(FixtureEntityType)
	if err != nil {
		return res, fmt.Errorf("%w: %s 需要 --adapter fixture（真实实体处理器由 #843–#846 接入）", err, FixtureEntityType)
	}
	entities, err := BuildFixtureEntities(pkg, opts.Env, opts.Source)
	if err != nil {
		return res, err
	}
	res.Estimated = EstimateUsage(pkg, len(entities), normalizeMinFreeMiB(opts.MinFreeMiB))
	q := e.queries()
	preflight, _, err := CheckPreflight(ctx, q, opts, e.StorageRoot, res.Estimated)
	res.Preflight = preflight
	if err != nil {
		res.Status = StatusPreflightFailed
		return res, err
	}

	var batchID int64
	if batch, err := q.GetMigrationBatch(ctx, store.GetMigrationBatchParams{Env: opts.Env, Source: opts.Source, Batch: pkg.Manifest.Batch}); err == nil {
		batchID = batch.ID
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return res, fmt.Errorf("读取批次记录失败: %w", err)
	}
	records, err := q.ListMigrationRecords(ctx, store.ListMigrationRecordsParams{Env: opts.Env, Source: opts.Source, EntityType: FixtureEntityType})
	if err != nil {
		return res, fmt.Errorf("读取映射账本失败: %w", err)
	}
	recordByOld := map[string]store.MigrationRecord{}
	for _, r := range records {
		recordByOld[r.OldID] = r
	}
	entityByOld := map[string]SourceEntity{}
	items := make([]PlanItem, 0, len(entities)+len(records))

	for _, entity := range entities {
		entityByOld[entity.OldID] = entity
		item := PlanItem{
			EntityType:    entity.EntityType,
			OldID:         entity.OldID,
			NewID:         entity.NewID,
			Slug:          entity.Slug,
			ContentDigest: entity.ContentDigest,
			TargetDigest:  entity.DesiredDigest,
		}
		rec, hasRec := recordByOld[entity.OldID]
		switch {
		case hasRec && rec.State == RecordActive:
			item.NewID = rec.NewID
			item.Version = rec.Version
			target, readErr := adapter.Read(ctx, entity.EntityType, rec.NewID)
			if errors.Is(readErr, ErrTargetObjectNotFound) {
				item.Action = PlanConflict
				item.IntendedAction = PlanUpdate
				item.Reason = "target-missing"
				item.TargetDigest = ""
				break
			}
			if readErr != nil {
				return res, fmt.Errorf("读取目标对象 %s 失败: %w", rec.NewID, readErr)
			}
			item.TargetDigest = target.Digest
			if foundID, found, ferr := adapter.FindBySlug(ctx, entity.EntityType, entity.Slug); ferr != nil {
				return res, ferr
			} else if found && foundID != rec.NewID {
				item.Action = PlanConflict
				item.IntendedAction = PlanUpdate
				item.Reason = "target-slug-conflict:" + foundID
				break
			}
			if target.Digest != rec.TargetDigest {
				pending, perr := pendingChangeForResume(ctx, q, batchID, entity.EntityType, entity.OldID, ActionUpdate)
				if perr != nil {
					return res, perr
				}
				if pending != nil && target.Digest == entity.DesiredDigest {
					item.Action = PlanUpdate
					item.IntendedAction = PlanUpdate
					item.Reason = "resume-existing-target"
					item.Version = rec.Version + 1
				} else {
					item.Action = PlanConflict
					item.IntendedAction = PlanUpdate
					item.Reason = "manual-modification"
					item.ManualConflict = true
				}
			} else if entity.ContentDigest == rec.ContentDigest {
				item.Action = PlanUnchanged
				item.Reason = "same-content"
			} else {
				item.Action = PlanUpdate
				item.IntendedAction = PlanUpdate
				item.Reason = "source-changed"
				item.Version = rec.Version + 1
			}
		case hasRec && (rec.State == RecordWithdrawn || rec.State == RecordDeleted):
			item.NewID = rec.NewID
			if item.NewID == "" {
				item.NewID = entity.NewID
			}
			item.Action = PlanConflict
			item.IntendedAction = PlanUpdate
			item.Reason = "previously-withdrawn-requires-review"
			item.Version = rec.Version
			item.TargetDigest = rec.TargetDigest
		case hasRec && rec.State == RecordRolledBack:
			item.Version = rec.Version + 1
			target, readErr := adapter.Read(ctx, entity.EntityType, entity.NewID)
			if readErr == nil {
				if target.Digest == entity.DesiredDigest {
					item.Action = PlanCreate
					item.IntendedAction = PlanCreate
					item.Reason = "resume-existing-target"
				} else {
					item.Action = PlanConflict
					item.IntendedAction = PlanCreate
					item.Reason = "target-id-conflict"
					item.TargetDigest = target.Digest
				}
			} else if !errors.Is(readErr, ErrTargetObjectNotFound) {
				return res, readErr
			} else if foundID, found, ferr := adapter.FindBySlug(ctx, entity.EntityType, entity.Slug); ferr != nil {
				return res, ferr
			} else if found {
				item.Action = PlanConflict
				item.IntendedAction = PlanCreate
				item.Reason = "target-slug-conflict:" + foundID
			} else {
				item.Action = PlanCreate
				item.IntendedAction = PlanCreate
				item.Reason = "recreate-after-rollback"
			}
		default:
			item.Version = 1
			target, readErr := adapter.Read(ctx, entity.EntityType, entity.NewID)
			if readErr == nil {
				if target.Digest == entity.DesiredDigest {
					item.Action = PlanCreate
					item.IntendedAction = PlanCreate
					item.Reason = "resume-existing-target"
				} else {
					item.Action = PlanConflict
					item.IntendedAction = PlanCreate
					item.Reason = "target-id-conflict"
					item.TargetDigest = target.Digest
				}
			} else if !errors.Is(readErr, ErrTargetObjectNotFound) {
				return res, readErr
			} else if foundID, found, ferr := adapter.FindBySlug(ctx, entity.EntityType, entity.Slug); ferr != nil {
				return res, ferr
			} else if found {
				item.Action = PlanConflict
				item.IntendedAction = PlanCreate
				item.Reason = "target-slug-conflict:" + foundID
			} else {
				item.Action = PlanCreate
				item.IntendedAction = PlanCreate
				item.Reason = "new"
			}
		}
		items = append(items, item)
	}

	// 当前完整导出清单里不再出现的已映射对象：区分撤回/删除与不完整导出（不完整已在上方整批拒绝）。
	absent := make([]store.MigrationRecord, 0)
	for _, rec := range records {
		if rec.State != RecordActive {
			continue
		}
		if _, present := entityByOld[rec.OldID]; present {
			continue
		}
		absent = append(absent, rec)
	}
	sort.Slice(absent, func(i, j int) bool { return compareOldID(absent[i].OldID, absent[j].OldID) < 0 })
	for _, rec := range absent {
		item := PlanItem{
			EntityType:    rec.EntityType,
			OldID:         rec.OldID,
			NewID:         rec.NewID,
			Slug:          slugFromRecordMetadata(rec.Metadata),
			ContentDigest: rec.ContentDigest,
			TargetDigest:  rec.TargetDigest,
			Version:       rec.Version,
		}
		changeAction := PlanDelete
		reason := "source-deleted"
		rechecks := pkg.RecheckChanges(rec.OldID)
		deleted := false
		withdrawnReason := ""
		for _, ch := range rechecks {
			if ch.Change == "deleted" {
				deleted = true
				reason = "recheck:deleted:" + ch.Reason
				break
			}
			if ch.Action == "excluded" || ch.Change == "withdrawn" {
				if withdrawnReason == "" {
					withdrawnReason = fmt.Sprintf("recheck:%s:%s", ch.Change, ch.Reason)
				}
			}
		}
		switch {
		case deleted:
			changeAction = PlanDelete
		case withdrawnReason != "":
			changeAction = PlanWithdraw
			reason = withdrawnReason
		default:
			if exReason, ok := pkg.ExcludedReason(rec.OldID); ok {
				changeAction = PlanWithdraw
				reason = "excluded:" + exReason
			}
		}
		if target, readErr := adapter.Read(ctx, rec.EntityType, rec.NewID); readErr == nil {
			item.TargetDigest = target.Digest
			item.Slug = target.Slug
			if target.Digest != rec.TargetDigest {
				pendingAction := ActionWithdraw
				if changeAction == PlanDelete {
					pendingAction = ActionDelete
				}
				pending, perr := pendingChangeForResume(ctx, q, batchID, rec.EntityType, rec.OldID, pendingAction)
				if perr != nil {
					return res, perr
				}
				// 中断重跑时目标已被隐藏（withdrawn/deleted）且存在未完成变更，不误报人工修改。
				if pending == nil || target.Visible {
					item.ManualConflict = true
					reason += ":manual-modified"
				}
			}
		} else if errors.Is(readErr, ErrTargetObjectNotFound) {
			reason += ":target-missing"
		} else {
			return res, fmt.Errorf("读取目标对象 %s 失败: %w", rec.NewID, readErr)
		}
		item.Action = changeAction
		item.IntendedAction = changeAction
		item.Reason = reason
		items = append(items, item)
	}

	sort.SliceStable(items, func(i, j int) bool {
		if c := compareOldID(items[i].OldID, items[j].OldID); c != 0 {
			return c < 0
		}
		return items[i].Action < items[j].Action
	})
	res.Items = items
	countItems(&res.Counts, items)
	return res, nil
}

func countItems(counts *PlanCounts, items []PlanItem) {
	counts.Total = len(items)
	for _, item := range items {
		switch item.Action {
		case PlanCreate:
			counts.Add++
		case PlanUpdate:
			counts.Update++
		case PlanConflict:
			counts.Conflict++
		case PlanWithdraw:
			counts.Withdraw++
		case PlanDelete:
			counts.Delete++
		case PlanUnchanged:
			counts.Unchanged++
		}
	}
}

func legacyDecodeRows[T any](pkg *Package, table string) ([]T, error) {
	rows, err := pkg.ReadTableRows(table)
	if err != nil {
		return nil, fmt.Errorf("读取表 %s 失败: %w", table, err)
	}
	out := make([]T, 0, len(rows))
	for i, raw := range rows {
		var row T
		if err := json.Unmarshal(raw, &row); err != nil {
			return nil, fmt.Errorf("表 %s 第 %d 行解码失败: %w", table, i+1, err)
		}
		out = append(out, row)
	}
	return out, nil
}

// ExtractLegacyEntities 从已通过 LoadPackage 完整性校验的批次包抽取 #843 的多实体来源：
// 模型、模型别名、作品-模型声明、标签、作品-标签声明、题目、作品-题目声明与作品锚点。
// 批次包路径/摘要/行数校验完全复用 #842 的 LoadPackage 与 Package.ReadTableRows。

func ExtractLegacyEntities(pkg *Package) (*LegacySource, error) {
	if pkg == nil {
		return nil, fmt.Errorf("%w: 批次包为空", ErrInvalidPackage)
	}
	src := &LegacySource{}
	for _, d := range pkg.Demos() {
		src.Demos = append(src.Demos, LegacyDemoRef{
			ID: d.ID, Slug: d.Slug, Title: d.Title, Status: d.Status, Sites: d.Sites, ModelHint: d.ModelHint,
		})
	}
	var err error
	if src.Models, err = legacyDecodeRows[LegacyModelRow](pkg, "models"); err != nil {
		return nil, err
	}
	if src.ModelAliases, err = legacyDecodeRows[LegacyModelAliasRow](pkg, "model_aliases"); err != nil {
		return nil, err
	}
	if src.DemoModels, err = legacyDecodeRows[LegacyDemoModelRow](pkg, "demo_models"); err != nil {
		return nil, err
	}
	if src.Tags, err = legacyDecodeRows[LegacyTagRow](pkg, "tags"); err != nil {
		return nil, err
	}
	if src.DemoTags, err = legacyDecodeRows[LegacyDemoTagRow](pkg, "demo_tags"); err != nil {
		return nil, err
	}
	if src.Tasks, err = legacyDecodeRows[LegacyTaskRow](pkg, "tasks"); err != nil {
		return nil, err
	}
	if src.DemoTasks, err = legacyDecodeRows[LegacyDemoTaskRow](pkg, "demo_tasks"); err != nil {
		return nil, err
	}
	return src, nil
}

func newLegacyReport(opts TargetOptions, pkg *Package, dryRun bool) *LegacyReport {
	status := StatusCompleted
	if dryRun {
		status = StatusPlanned
	}
	report := &LegacyReport{
		Status: status, DryRun: dryRun, Env: opts.Env, Source: opts.Source,
		Counts:          LegacyCounts{SkippedTagKeys: map[string]int{}},
		Pending:         []LegacyPendingItem{},
		PendingByReason: map[string]int{},
	}
	if pkg != nil {
		report.Batch = pkg.Manifest.Batch
		report.AllowlistVersion = pkg.Manifest.AllowlistVersion
	}
	return report
}
