package migration

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

type legacyRunOutput struct {
	report    *LegacyReport
	estimated EstimatedUsage
	preflight PreflightReport
}

func (e *Engine) legacyBaseAdapter() (*LegacyAdapter, error) {
	for _, adapter := range e.Adapters {
		if la, ok := adapter.(*LegacyAdapter); ok && la.Name() == LegacyAdapterName {
			return la, nil
		}
	}
	return nil, fmt.Errorf("%w: %s 需要 --adapter %s", ErrUnsupportedEntity, LegacyEntityModel, LegacyAdapterName)
}

// runLegacy 在同一套启动前校验与账本事务里执行 #843 映射：dryRun 时在事务中完整演练后回滚，
// 不落目标/账本；正式导入提交目标写入、migration_records 与批次报告。
func (e *Engine) runLegacy(ctx context.Context, opts TargetOptions, pkg *Package, dryRun bool) (*legacyRunOutput, error) {
	out := &legacyRunOutput{report: newLegacyReport(opts, pkg, dryRun)}
	if pkg == nil {
		return out, fmt.Errorf("%w: 批次包为空", ErrInvalidPackage)
	}
	if !pkg.Complete {
		out.report.Status = StatusIncompleteExport
		return out, &IncompleteError{Reasons: pkg.CompletenessReasons}
	}
	source, err := ExtractLegacyEntities(pkg)
	if err != nil {
		return out, err
	}
	out.estimated = EstimateUsage(pkg, source.EntityCount(), normalizeMinFreeMiB(opts.MinFreeMiB))
	qbase := e.queries()
	if e.Pool == nil || qbase == nil {
		return out, fmt.Errorf("%w: 未配置目标数据库", ErrPreflight)
	}
	preflight, _, err := CheckPreflight(ctx, qbase, opts, e.StorageRoot, out.estimated)
	out.preflight = preflight
	if err != nil {
		return out, err
	}
	adapter, err := e.legacyBaseAdapter()
	if err != nil {
		return out, err
	}
	tx, err := e.Pool.Begin(ctx)
	if err != nil {
		return out, fmt.Errorf("开启目标库事务失败: %w", err)
	}
	defer tx.Rollback(context.Background())
	qtx := qbase.WithTx(tx)
	var batchID int64
	if !dryRun {
		batchID, err = e.ensureBatch(ctx, qtx, opts, pkg, preflight)
		if err != nil {
			return out, err
		}
	}
	ledger, err := loadLegacyLedger(ctx, qtx, opts.Env, opts.Source, pkg.Manifest.Batch)
	if err != nil {
		return out, err
	}
	imp := newLegacyImporter(ctx, adapter.withDB(tx), ledger, pkg, source, out.report)
	if err := imp.runAll(); err != nil {
		return out, err
	}
	imp.finishReport()
	if dryRun {
		return out, nil
	}
	out.report.Status = StatusCompleted
	reportBody, err := json.Marshal(map[string]any{"status": StatusCompleted, "legacy": out.report})
	if err != nil {
		return out, err
	}
	if err := qtx.UpdateMigrationBatchStatus(ctx, store.UpdateMigrationBatchStatusParams{
		ID:         batchID,
		Status:     BatchCompleted,
		Report:     reportBody,
		FinishedAt: pgtype.Timestamptz{Time: e.now().UTC(), Valid: true},
	}); err != nil {
		return out, fmt.Errorf("更新批次状态失败: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return out, fmt.Errorf("提交目标库事务失败: %w", err)
	}
	return out, nil
}

func (e *Engine) legacyPlan(ctx context.Context, opts TargetOptions, pkg *Package) (*PlanResult, error) {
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
	out, err := e.runLegacy(ctx, opts, pkg, true)
	res.Preflight = out.preflight
	res.Estimated = out.estimated
	res.Legacy = out.report
	if err != nil {
		if errors.Is(err, ErrPreflight) {
			res.Status = StatusPreflightFailed
		}
		return res, err
	}
	return res, nil
}

func (e *Engine) legacyImport(ctx context.Context, opts TargetOptions, pkg *Package) (*ImportResult, error) {
	res := &ImportResult{
		Status:              StatusCompleted,
		Complete:            pkg.Complete,
		CompletenessReasons: append([]string(nil), pkg.CompletenessReasons...),
		Batch:               pkg.Manifest.Batch,
		Env:                 opts.Env,
		Source:              opts.Source,
		TargetID:            opts.TargetID,
		Items:               []ChangeItem{},
	}
	if !pkg.Complete {
		res.Status = StatusIncompleteExport
		return res, &IncompleteError{Reasons: pkg.CompletenessReasons}
	}
	out, err := e.runLegacy(ctx, opts, pkg, false)
	res.Preflight = out.preflight
	res.Estimated = out.estimated
	res.Legacy = out.report
	if err != nil {
		if errors.Is(err, ErrPreflight) {
			res.Status = StatusPreflightFailed
		}
		return res, err
	}
	res.Status = StatusCompleted
	return res, nil
}

func legacyCoverageLabel(primary, fallback string) string {
	if primary != "" {
		return primary
	}
	return fallback
}

func legacyCoverageAddCheck(addCheck func(string, bool, string), name string, total int, missing []string) {
	if len(missing) == 0 {
		addCheck("legacy:coverage:"+name, true, fmt.Sprintf("%d 项均已映射或进入待核", total))
		return
	}
	shown := missing
	if len(shown) > 5 {
		shown = shown[:5]
	}
	addCheck("legacy:coverage:"+name, false, fmt.Sprintf("%d/%d 项未覆盖（无 mapped 记录或 pending_claim 记录，含已处置）: %s",
		len(missing), total, strings.Join(shown, ",")))
}

// verifyLegacySourceCoverage 校验当前批次包抽出的每个来源实体/声明/标签/题目/model_hint 至少有一条
// mapped 记录（目标存在性由 mapping 循环校验）或账本中存在对应的 pending_claim 记录（含人工 resolved/
// dismissed 或 state=withdrawn 等已处置项，均视为已交代）；空 oldID 的来源项按 rawValue 精确匹配。
func verifyLegacySourceCoverage(ledger *legacyLedger, source *LegacySource, pending *legacyPendingIndex, addCheck func(string, bool, string)) {
	oldTagByID := make(map[string]LegacyTagRow, len(source.Tags))
	for _, t := range source.Tags {
		oldTagByID[t.ID.String()] = t
	}
	var missing []string
	for _, row := range source.Models {
		oldID := row.ID.String()
		ok := ledger.mapped(LegacyEntityModel, oldID) || pending.has("model", LegacyEntityModel, oldID, "")
		if oldID == "" {
			ok = pending.hasExact("model", LegacyEntityModel, "", "", row.Slug)
		}
		if !ok {
			missing = append(missing, legacyCoverageLabel(oldID, row.Slug))
		}
	}
	legacyCoverageAddCheck(addCheck, "models", len(source.Models), missing)
	missing = nil
	for _, row := range source.ModelAliases {
		alias, oldModelID := strings.TrimSpace(row.Alias), row.ModelID.String()
		ok := ledger.mapped(LegacyEntityModelAlias, alias) ||
			pending.hasExact("model_alias", LegacyEntityModelAlias, alias, "", oldModelID)
		if !ok {
			missing = append(missing, legacyCoverageLabel(alias, oldModelID))
		}
	}
	legacyCoverageAddCheck(addCheck, "model-aliases", len(source.ModelAliases), missing)
	missing = nil
	for _, row := range source.DemoModels {
		demoOldID, modelOldID := row.DemoID.String(), row.ModelID.String()
		key := legacyRelationKey("model_claim", LegacyEntityModel, modelOldID, demoOldID, "migration")
		ok := ledger.mapped(LegacyEntityModelClaim, key) ||
			pending.hasExact("model_claim", LegacyEntityModel, modelOldID, demoOldID, modelOldID)
		if !ok {
			missing = append(missing, legacyCoverageLabel(modelOldID, demoOldID))
		}
	}
	legacyCoverageAddCheck(addCheck, "model-claims", len(source.DemoModels), missing)
	missing = nil
	for _, row := range source.Tags {
		oldID, key, value := row.ID.String(), legacyNormalize(row.Key), strings.TrimSpace(row.Value)
		var ok bool
		switch {
		case key == "":
			ok = pending.hasExact("tag", LegacyEntityTag, oldID, "", row.Value)
		case key == "model":
			ok = ledger.mapped(LegacyEntityModelTag, oldID) ||
				pending.hasExact("model_tag", LegacyEntityModelTag, oldID, "", value)
		default:
			if _, _, isClass := legacyClassificationSpec(key); isClass {
				ok = ledger.mapped(LegacyEntityClassification, oldID) ||
					pending.hasExact("classification", LegacyEntityClassification, oldID, "", value)
			} else {
				ok = pending.hasExact("tag", LegacyEntityTag, oldID, "", row.Value)
			}
		}
		if !ok {
			missing = append(missing, legacyCoverageLabel(oldID, row.Key+":"+row.Value))
		}
	}
	legacyCoverageAddCheck(addCheck, "tags", len(source.Tags), missing)
	missing = nil
	for _, row := range source.DemoTags {
		demoOldID, tagOldID := row.DemoID.String(), row.TagID.String()
		tagRow, okTag := oldTagByID[tagOldID]
		var ok bool
		if !okTag {
			ok = pending.hasExact("tag_claim", "tag", tagOldID, demoOldID, tagOldID)
		} else {
			switch key := legacyNormalize(tagRow.Key); {
			case key == "model":
				relKey := legacyRelationKey("model_claim", LegacyEntityModelTag, tagOldID, demoOldID, "legacy_tag")
				ok = ledger.mapped(LegacyEntityModelClaim, relKey) ||
					pending.hasExact("model_claim", LegacyEntityModelTag, tagOldID, demoOldID, tagRow.Value)
			case legacyTagIsClassificationKey(key):
				relKey := legacyRelationKey("classification_claim", LegacyEntityClassification, tagOldID, demoOldID)
				ok = ledger.mapped(LegacyEntityClassificationClaim, relKey) ||
					pending.hasExact("classification_claim", LegacyEntityClassification, tagOldID, demoOldID, tagRow.Value)
			default:
				ok = pending.hasExact("tag", LegacyEntityTag, tagOldID, "", tagRow.Value)
			}
		}
		if !ok {
			missing = append(missing, legacyCoverageLabel(tagOldID, demoOldID))
		}
	}
	legacyCoverageAddCheck(addCheck, "demo-tags", len(source.DemoTags), missing)
	missing = nil
	for _, row := range source.Tasks {
		oldID := row.ID.String()
		ok := ledger.mapped(LegacyEntityTask, oldID) || pending.has("task", LegacyEntityTask, oldID, "")
		if oldID == "" {
			ok = pending.hasExact("task", LegacyEntityTask, "", "", row.Slug)
		}
		if !ok {
			missing = append(missing, legacyCoverageLabel(oldID, row.Slug))
		}
	}
	legacyCoverageAddCheck(addCheck, "tasks", len(source.Tasks), missing)
	missing = nil
	for _, row := range source.DemoTasks {
		demoOldID, taskOldID := row.DemoID.String(), row.TaskID.String()
		key := legacyRelationKey("task_claim", LegacyEntityTask, taskOldID, demoOldID)
		ok := ledger.mapped(LegacyEntityTaskClaim, key) ||
			pending.hasExact("task_claim", LegacyEntityTask, taskOldID, demoOldID, taskOldID)
		if !ok {
			missing = append(missing, legacyCoverageLabel(taskOldID, demoOldID))
		}
	}
	legacyCoverageAddCheck(addCheck, "demo-tasks", len(source.DemoTasks), missing)
	missing = nil
	totalHints := 0
	for _, d := range source.Demos {
		hint := strings.TrimSpace(d.ModelHint)
		if hint == "" {
			continue
		}
		totalHints++
		demoID := d.ID.String()
		if !pending.hasExact("model_hint", "demo", demoID, demoID, hint) {
			missing = append(missing, legacyCoverageLabel(demoID, hint))
		}
	}
	legacyCoverageAddCheck(addCheck, "model-hints", totalHints, missing)
}

// legacyVerify 只读校验账本映射、目标实体/关系、批次存在性与来源覆盖；不写任何数据。
func (e *Engine) legacyVerify(ctx context.Context, opts TargetOptions, pkg *Package) (*VerifyResult, error) {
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
	source, err := ExtractLegacyEntities(pkg)
	if err != nil {
		return res, err
	}
	adapter, err := e.legacyBaseAdapter()
	if err != nil {
		return res, err
	}
	estimate := EstimateUsage(pkg, source.EntityCount(), normalizeMinFreeMiB(opts.MinFreeMiB))
	q := e.queries()
	if e.Pool == nil || q == nil {
		return res, fmt.Errorf("%w: 未配置目标数据库", ErrPreflight)
	}
	preflight, _, err := CheckPreflight(ctx, q, opts, e.StorageRoot, estimate)
	res.Preflight = preflight
	addCheck("preflight", preflight.OK, strings.Join(preflight.Reasons, "; "))
	if err != nil {
		res.OK = false
		res.Status = StatusVerifyFailed
		return res, err
	}
	ledger, err := loadLegacyLedger(ctx, q, opts.Env, opts.Source, pkg.Manifest.Batch)
	if err != nil {
		res.OK = false
		res.Status = StatusVerifyFailed
		return res, err
	}
	batch, batchErr := q.GetMigrationBatch(ctx, store.GetMigrationBatchParams{
		Env: opts.Env, Source: opts.Source, Batch: pkg.Manifest.Batch,
	})
	if batchErr != nil {
		if errors.Is(batchErr, pgx.ErrNoRows) {
			addCheck("legacy:batch", false, "当前 (env, source, batch) 尚未导入：migration_batches 无对应批次")
		} else {
			res.OK = false
			res.Status = StatusVerifyFailed
			addCheck("legacy:batch", false, batchErr.Error())
			return res, fmt.Errorf("读取批次记录失败: %w", batchErr)
		}
	} else if batch.ManifestSha256 != pkg.ManifestSHA256 {
		addCheck("legacy:batch", false, fmt.Sprintf("批次 manifest 摘要 %s ≠ 当前包 %s", batch.ManifestSha256, pkg.ManifestSHA256))
	} else {
		addCheck("legacy:batch", true, "batch="+batch.Batch)
	}
	pendingItems := ledger.activePendingItems()
	pendingSorted, byReason := legacyBuildPendingReport(pendingItems)
	// 来源覆盖使用全部 pending_claim 记录（含人工 resolved/dismissed/withdrawn 处置），
	// 待核列表与 counts.pending 仍只统计 active 且未处置项。
	verifyLegacySourceCoverage(ledger, source, newLegacyPendingIndex(ledger.allPendingClaimItems()), addCheck)
	keys := make([]string, 0, len(ledger.records))
	for k := range ledger.records {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		rec := ledger.records[k]
		if rec.EntityType == LegacyEntityPendingClaim {
			continue
		}
		res.RecordsChecked++
		meta := legacyRecordMeta(rec.Metadata)
		status := legacyMetaString(meta, "status")
		prefix := "legacy:" + rec.EntityType + ":" + rec.OldID + ":"
		if status == LegacyPendingStatus || status == LegacySkippedStatus || (status == "" && rec.NewID == "") {
			continue
		}
		if rec.NewID == "" {
			addCheck(prefix+"target", false, "已映射记录缺少 new_id")
			continue
		}
		switch rec.EntityType {
		case LegacyEntityModel, LegacyEntityClassification, LegacyEntityTask, LegacyEntityModelTag:
			entityType := rec.EntityType
			if entityType == LegacyEntityModelTag {
				entityType = LegacyEntityModel
			}
			if _, readErr := adapter.Read(ctx, entityType, rec.NewID); readErr != nil {
				addCheck(prefix+"target", false, readErr.Error())
			} else {
				addCheck(prefix+"target", true, "")
			}
		case LegacyEntityModelAlias:
			modelID, parseErr := strconv.ParseInt(rec.NewID, 10, 64)
			var exists bool
			queryErr := adapter.db.QueryRow(ctx, `
				SELECT EXISTS (SELECT 1 FROM model_aliases WHERE lower(alias) = lower($1) AND model_id = $2)`,
				rec.OldID, modelID).Scan(&exists)
			if parseErr != nil || queryErr != nil || !exists {
				addCheck(prefix+"alias", false, "目标模型别名不存在")
			} else {
				addCheck(prefix+"alias", true, "")
			}
		case LegacyEntityModelClaim:
			var exists bool
			queryErr := adapter.db.QueryRow(ctx, `
				SELECT EXISTS (SELECT 1 FROM demo_revision_models WHERE revision_id = $1 AND model_id = $2)`,
				legacyMetaInt64(meta, "revision_id"), legacyMetaInt64(meta, "model_id")).Scan(&exists)
			if queryErr != nil || !exists {
				addCheck(prefix+"claim", false, "目标正式模型声明不存在")
			} else {
				addCheck(prefix+"claim", true, "")
			}
		case LegacyEntityClassificationClaim:
			var exists bool
			queryErr := adapter.db.QueryRow(ctx, `
				SELECT EXISTS (SELECT 1 FROM demo_classifications
				WHERE demo_id = $1 AND dimension = $2 AND classification_id = $3)`,
				legacyMetaInt64(meta, "demo_id"), legacyMetaString(meta, "dimension"),
				legacyMetaInt64(meta, "classification_id")).Scan(&exists)
			if queryErr != nil || !exists {
				addCheck(prefix+"claim", false, "目标分类关系不存在")
			} else {
				addCheck(prefix+"claim", true, "")
			}
		case LegacyEntityTaskClaim:
			var exists bool
			queryErr := adapter.db.QueryRow(ctx, `
				SELECT EXISTS (SELECT 1 FROM demo_task_overrides WHERE demo_id = $1 AND task_id = $2)`,
				legacyMetaInt64(meta, "demo_id"), legacyMetaInt64(meta, "task_id")).Scan(&exists)
			if queryErr != nil || !exists {
				addCheck(prefix+"claim", false, "目标题目关系不存在")
			} else {
				addCheck(prefix+"claim", true, "")
			}
		default:
			addCheck(prefix+"known", false, "未知的映射实体类型")
		}
	}
	addCheck("legacy:pending-claims", true, fmt.Sprintf("%d 条待核项（仅保存在迁移账本，不写 demo_revision_models）", len(pendingSorted)))
	legacyCounts := LegacyCounts{Pending: len(pendingSorted), SkippedTagKeys: map[string]int{}}
	legacyApplyPendingCounts(&legacyCounts, pendingSorted)
	res.Legacy = &LegacyReport{
		Env: opts.Env, Source: opts.Source, Batch: pkg.Manifest.Batch,
		AllowlistVersion: pkg.Manifest.AllowlistVersion,
		Counts:           legacyCounts,
		Pending:          pendingSorted, PendingByReason: byReason,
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
	res.Legacy.Status = res.Status
	return res, nil
}
