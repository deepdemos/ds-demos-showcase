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
	"github.com/jackc/pgx/v5/pgxpool"
)

// LegacyImporter 在单个事务里把 #841 批次包里的模型、分类标签、题目及声明映射到
// 新版目标库；任一步失败整批回滚。待核项写入 legacy_pending_claims，正式关系只在
// 实体映射已确认（verified）后写入，避免未核验值进入正式模型统计。
type legacyImporter struct {
	ctx    context.Context
	store  *legacyStore
	pkg    *LegacyPackage
	result *LegacyImportResult

	mappings   map[string]legacyMappingRow
	pending    map[string]LegacyPendingItem
	pendingErr error

	oldDemos      map[string]LegacyDemoRow
	oldModelByID  map[string]LegacyModelRow
	oldModelSlug  map[string][]string
	oldModelName  map[string][]string
	oldAliasOldID map[string][]string
	oldTagByID    map[string]LegacyTagRow
	oldTaskByID   map[string]LegacyTaskRow

	classByID     map[int64]legacyClassificationRow
	createdModels map[int64]bool
	createdTasks  map[int64]bool
	demoCache     map[string]legacyDemoResolution
}

type legacyDemoResolution struct {
	target legacyTargetDemo
	found  bool
	reason string
	err    error
}

func legacyNormalizeOptions(opts LegacyImportOptions) (LegacyImportOptions, error) {
	opts.Env = strings.TrimSpace(opts.Env)
	if opts.Env == "" {
		return opts, errors.New("缺少目标环境 env")
	}
	if len(opts.Env) > 32 {
		return opts, errors.New("env 超长（最多 32 字符）")
	}
	opts.Source = strings.TrimSpace(opts.Source)
	if opts.Source == "" {
		opts.Source = legacyDefaultSource
	}
	if len(opts.Source) > 64 {
		return opts, errors.New("source 超长（最多 64 字符）")
	}
	return opts, nil
}

// LegacyImport 正式写入映射账本、目标业务表与待核清单，重复导入幂等。
func LegacyImport(ctx context.Context, pool *pgxpool.Pool, opts LegacyImportOptions, pkg *LegacyPackage) (*LegacyImportResult, error) {
	return legacyRun(ctx, pool, opts, pkg, false)
}

// LegacyPlan 只读预演：在事务中跑同一套映射逻辑后回滚，不在目标库留下业务数据。
func LegacyPlan(ctx context.Context, pool *pgxpool.Pool, opts LegacyImportOptions, pkg *LegacyPackage) (*LegacyImportResult, error) {
	return legacyRun(ctx, pool, opts, pkg, true)
}

func legacyRun(ctx context.Context, pool *pgxpool.Pool, opts LegacyImportOptions, pkg *LegacyPackage, dryRun bool) (*LegacyImportResult, error) {
	if pool == nil {
		return nil, errors.New("未配置目标数据库连接")
	}
	if pkg == nil {
		return nil, errors.New("批次包为空")
	}
	opts, err := legacyNormalizeOptions(opts)
	if err != nil {
		return nil, err
	}
	tx, err := pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return nil, fmt.Errorf("开启目标库事务失败: %w", err)
	}
	committed := false
	defer func() {
		if !committed {
			_ = tx.Rollback(context.Background())
		}
	}()

	store := &legacyStore{tx: tx, env: opts.Env, source: opts.Source, batch: pkg.Batch}
	mappings, err := store.loadMappings(ctx)
	if err != nil {
		return nil, err
	}
	res := &LegacyImportResult{
		Status:           legacyStatusCompleted,
		DryRun:           dryRun,
		Env:              opts.Env,
		Source:           opts.Source,
		Batch:            pkg.Batch,
		AllowlistVersion: pkg.AllowlistVersion,
		Counts: LegacyCounts{
			SkippedTagKeys: map[string]int{},
		},
		Pending:         []LegacyPendingItem{},
		PendingByReason: map[string]int{},
	}
	if dryRun {
		res.Status = legacyStatusPlanned
	}
	imp := &legacyImporter{
		ctx: ctx, store: store, pkg: pkg, result: res,
		mappings: mappings, pending: map[string]LegacyPendingItem{},
		oldDemos: map[string]LegacyDemoRow{}, oldModelByID: map[string]LegacyModelRow{},
		oldModelSlug: map[string][]string{}, oldModelName: map[string][]string{},
		oldAliasOldID: map[string][]string{}, oldTagByID: map[string]LegacyTagRow{},
		oldTaskByID: map[string]LegacyTaskRow{}, classByID: map[int64]legacyClassificationRow{},
		createdModels: map[int64]bool{}, createdTasks: map[int64]bool{},
		demoCache: map[string]legacyDemoResolution{},
	}
	if err := imp.runPhases(); err != nil {
		return nil, err
	}
	if !dryRun {
		if err := tx.Commit(ctx); err != nil {
			return nil, fmt.Errorf("提交目标库事务失败: %w", err)
		}
		committed = true
	}
	imp.finishReport()
	return res, nil
}

func (imp *legacyImporter) runPhases() error {
	for _, d := range imp.pkg.Demos {
		imp.oldDemos[d.ID.String()] = d
	}
	for _, m := range imp.pkg.Models {
		id := m.ID.String()
		imp.oldModelByID[id] = m
		if slug := legacyNormalize(m.Slug); slug != "" {
			imp.oldModelSlug[slug] = append(imp.oldModelSlug[slug], id)
		}
		if name := legacyNormalize(m.Name); name != "" {
			imp.oldModelName[name] = append(imp.oldModelName[name], id)
		}
	}
	for _, a := range imp.pkg.ModelAliases {
		if alias := legacyNormalize(a.Alias); alias != "" {
			imp.oldAliasOldID[alias] = append(imp.oldAliasOldID[alias], a.ModelID.String())
		}
	}
	for _, t := range imp.pkg.Tags {
		imp.oldTagByID[t.ID.String()] = t
	}
	for _, t := range imp.pkg.Tasks {
		imp.oldTaskByID[t.ID.String()] = t
	}
	if err := imp.importModels(); err != nil {
		return err
	}
	if err := imp.resolveModelMerges(); err != nil {
		return err
	}
	if err := imp.importModelAliases(); err != nil {
		return err
	}
	if err := imp.importModelTags(); err != nil {
		return err
	}
	if err := imp.importClassifications(); err != nil {
		return err
	}
	if err := imp.importTasks(); err != nil {
		return err
	}
	if err := imp.resolveTaskMerges(); err != nil {
		return err
	}
	if err := imp.importDemoRelations(); err != nil {
		return err
	}
	if err := imp.collectModelHints(); err != nil {
		return err
	}
	return imp.pendingErr
}

func (imp *legacyImporter) finishReport() {
	items := make([]LegacyPendingItem, 0, len(imp.pending))
	for _, item := range imp.pending {
		items = append(items, item)
	}
	sort.Slice(items, func(i, j int) bool {
		a, b := items[i], items[j]
		if a.ClaimKind != b.ClaimKind {
			return a.ClaimKind < b.ClaimKind
		}
		if a.EntityType != b.EntityType {
			return a.EntityType < b.EntityType
		}
		if a.OldID != b.OldID {
			return legacyCompareID(a.OldID, b.OldID) < 0
		}
		if a.DemoOldID != b.DemoOldID {
			return legacyCompareID(a.DemoOldID, b.DemoOldID) < 0
		}
		if a.RawValue != b.RawValue {
			return a.RawValue < b.RawValue
		}
		return a.Reason < b.Reason
	})
	imp.result.Pending = items
	byReason := map[string]int{}
	for _, item := range items {
		byReason[item.Reason]++
	}
	imp.result.PendingByReason = byReason
	imp.result.Counts.Pending = len(items)
}

func (imp *legacyImporter) addPending(item LegacyPendingItem) {
	key := legacyPendingDedupeKey(item)
	if existing, ok := imp.pending[key]; ok && existing.Reason == item.Reason {
		return
	}
	active, err := imp.store.addPending(imp.ctx, item)
	if err != nil {
		imp.pendingErr = err
		return
	}
	if !active {
		return
	}
	imp.pending[key] = item
}

func (imp *legacyImporter) mapping(entityType, oldID string) (legacyMappingRow, bool) {
	m, ok := imp.mappings[legacyMapKey(entityType, oldID)]
	return m, ok
}

func (imp *legacyImporter) saveMapping(m legacyMappingRow) error {
	if m.Metadata == nil {
		m.Metadata = []byte("{}")
	}
	if err := imp.store.saveMapping(imp.ctx, m); err != nil {
		return err
	}
	imp.mappings[legacyMapKey(m.EntityType, m.OldID)] = m
	return nil
}

func legacyMappingMeta(values map[string]any) []byte {
	if len(values) == 0 {
		return []byte("{}")
	}
	raw, err := json.Marshal(values)
	if err != nil {
		return []byte("{}")
	}
	return raw
}

func (imp *legacyImporter) saveEntityMapping(entityType, oldID, newID, matchKind, status, reason string, verified bool, digest string, meta map[string]any) (legacyMappingRow, error) {
	m := legacyMappingRow{
		EntityType: entityType, OldID: oldID, NewID: newID, MatchKind: matchKind,
		Status: status, Reason: reason, Verified: verified, ContentDigest: digest,
		Metadata: legacyMappingMeta(meta), Batch: imp.pkg.Batch,
	}
	if err := imp.saveMapping(m); err != nil {
		return legacyMappingRow{}, err
	}
	return m, nil
}

func (imp *legacyImporter) parseNewID(m legacyMappingRow) (int64, bool) {
	id, err := strconv.ParseInt(m.NewID, 10, 64)
	if err != nil || id <= 0 {
		return 0, false
	}
	return id, true
}

func legacyModelStateVerified(status, resolution string) bool {
	return status == "active" && resolution == "exact"
}

func (imp *legacyImporter) resolveIssueTargetModel(oldID string) (int64, string) {
	visited := map[string]bool{}
	cur := oldID
	for depth := 0; depth < 32; depth++ {
		if visited[cur] {
			return 0, "merged-model-cycle"
		}
		visited[cur] = true
		row, ok := imp.oldModelByID[cur]
		if !ok {
			if cur == oldID {
				return 0, "missing-model"
			}
			return 0, "missing-merged-model"
		}
		next := row.MergedIntoID.String()
		if next == "" {
			m, ok := imp.mapping(legacyEntityModel, cur)
			if !ok || m.Status != legacyMapped {
				if ok && m.Reason != "" {
					return 0, m.Reason
				}
				return 0, "missing-model"
			}
			if !m.Verified {
				return 0, "unverified-model"
			}
			id, ok := imp.parseNewID(m)
			if !ok {
				return 0, "missing-model"
			}
			target, found, err := imp.store.modelsByID(imp.ctx, id)
			if err != nil || !found {
				return 0, "missing-target-model"
			}
			if !legacyModelStateVerified(target.Status, target.Resolution) {
				return 0, "unverified-target-model"
			}
			return id, ""
		}
		cur = next
	}
	return 0, "merged-model-cycle"
}

func (imp *legacyImporter) resolveClassificationByID(id int64) (legacyClassificationRow, bool, string) {
	visited := map[int64]bool{}
	cur := id
	for depth := 0; depth < 32; depth++ {
		if visited[cur] {
			return legacyClassificationRow{}, false, "classification-merge-cycle"
		}
		visited[cur] = true
		row, ok := imp.classByID[cur]
		if !ok {
			imp.refreshClassifications()
			row, ok = imp.classByID[cur]
		}
		if !ok {
			return legacyClassificationRow{}, false, "target-classification-missing"
		}
		if row.MergedIntoID != nil && *row.MergedIntoID != 0 && *row.MergedIntoID != cur {
			cur = *row.MergedIntoID
			continue
		}
		return row, true, ""
	}
	return legacyClassificationRow{}, false, "classification-merge-cycle"
}

func (imp *legacyImporter) refreshClassifications() {
	rows, err := imp.store.listClassifications(imp.ctx)
	if err != nil {
		return
	}
	imp.classByID = make(map[int64]legacyClassificationRow, len(rows))
	for _, r := range rows {
		imp.classByID[r.ID] = r
	}
}

func (imp *legacyImporter) resolveIssueTargetClassification(oldTagID string) (legacyClassificationRow, string) {
	m, ok := imp.mapping(legacyEntityClassification, oldTagID)
	if !ok || m.Status != legacyMapped {
		if ok && m.Reason != "" {
			return legacyClassificationRow{}, m.Reason
		}
		return legacyClassificationRow{}, "missing-tag"
	}
	id, ok := imp.parseNewID(m)
	if !ok {
		return legacyClassificationRow{}, "target-classification-missing"
	}
	row, found, reason := imp.resolveClassificationByID(id)
	if !found {
		return legacyClassificationRow{}, reason
	}
	return row, ""
}

func (imp *legacyImporter) resolveIssueTargetTask(oldID string) (int64, string) {
	visited := map[string]bool{}
	cur := oldID
	for depth := 0; depth < 32; depth++ {
		if visited[cur] {
			return 0, "merged-task-cycle"
		}
		visited[cur] = true
		row, ok := imp.oldTaskByID[cur]
		if !ok {
			if cur == oldID {
				return 0, "missing-task"
			}
			return 0, "missing-merged-task"
		}
		next := row.MergedIntoID.String()
		if next == "" {
			m, ok := imp.mapping(legacyEntityTask, cur)
			if !ok || m.Status != legacyMapped {
				if ok && m.Reason != "" {
					return 0, m.Reason
				}
				return 0, "missing-task"
			}
			id, ok := imp.parseNewID(m)
			if !ok {
				return 0, "missing-task"
			}
			if _, found, err := imp.store.taskByID(imp.ctx, id); err != nil || !found {
				return 0, "target-task-missing"
			}
			return id, ""
		}
		cur = next
	}
	return 0, "merged-task-cycle"
}

func (imp *legacyImporter) resolveTargetDemo(oldDemoID string) legacyDemoResolution {
	if cached, ok := imp.demoCache[oldDemoID]; ok {
		return cached
	}
	d, ok := imp.oldDemos[oldDemoID]
	if !ok {
		res := legacyDemoResolution{reason: "missing-demo"}
		imp.demoCache[oldDemoID] = res
		return res
	}
	if strings.TrimSpace(d.Slug) == "" {
		res := legacyDemoResolution{reason: "missing-demo-slug"}
		imp.demoCache[oldDemoID] = res
		return res
	}
	target, found, err := imp.store.targetDemoBySlug(imp.ctx, d.Slug)
	if err != nil {
		res := legacyDemoResolution{err: err}
		imp.demoCache[oldDemoID] = res
		return res
	}
	if !found {
		res := legacyDemoResolution{reason: "missing-target-demo"}
		imp.demoCache[oldDemoID] = res
		return res
	}
	res := legacyDemoResolution{target: target, found: true}
	imp.demoCache[oldDemoID] = res
	return res
}

func (imp *legacyImporter) recordEntity(matchKind string, pending bool, skipped bool, verified bool, counts *LegacyEntityCounts) {
	switch {
	case pending:
		counts.Pending++
		return
	case skipped:
		counts.Skipped++
		return
	}
	switch matchKind {
	case legacyMatchNew:
		counts.Created++
	case legacyMatchSite:
		counts.MatchedSite++
	case legacyMatchCatalog:
		counts.MatchedCatalog++
	case legacyMatchAlias:
		counts.MatchedAlias++
	}
	if !verified {
		counts.Unverified++
	}
}
