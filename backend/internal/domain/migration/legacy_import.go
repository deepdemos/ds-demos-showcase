package migration

import (
	"context"
	"errors"
	"sort"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
)

type legacyImporter struct {
	ctx     context.Context
	adapter *LegacyAdapter
	ledger  *legacyLedger
	pkg     *Package
	source  *LegacySource
	report  *LegacyReport

	pending    map[string]LegacyPendingItem
	pendingErr error

	oldDemos      map[string]LegacyDemoRef
	oldModelByID  map[string]LegacyModelRow
	oldModelSlug  map[string][]string
	oldModelName  map[string][]string
	oldAliasOldID map[string][]string
	oldTagByID    map[string]LegacyTagRow
	oldTaskByID   map[string]LegacyTaskRow

	classByID map[int64]legacyClassificationRow
	demoCache map[string]legacyDemoResolution
}

func newLegacyImporter(ctx context.Context, adapter *LegacyAdapter, ledger *legacyLedger, pkg *Package, source *LegacySource, report *LegacyReport) *legacyImporter {
	return &legacyImporter{
		ctx: ctx, adapter: adapter, ledger: ledger, pkg: pkg, source: source, report: report,
		pending:  map[string]LegacyPendingItem{},
		oldDemos: map[string]LegacyDemoRef{}, oldModelByID: map[string]LegacyModelRow{},
		oldModelSlug: map[string][]string{}, oldModelName: map[string][]string{},
		oldAliasOldID: map[string][]string{}, oldTagByID: map[string]LegacyTagRow{},
		oldTaskByID: map[string]LegacyTaskRow{}, classByID: map[int64]legacyClassificationRow{},
		demoCache: map[string]legacyDemoResolution{},
	}
}

func (imp *legacyImporter) indexSource() {
	for _, d := range imp.source.Demos {
		imp.oldDemos[d.ID.String()] = d
	}
	for _, m := range imp.source.Models {
		id := m.ID.String()
		imp.oldModelByID[id] = m
		if slug := legacyNormalize(m.Slug); slug != "" {
			imp.oldModelSlug[slug] = append(imp.oldModelSlug[slug], id)
		}
		if name := legacyNormalize(m.Name); name != "" {
			imp.oldModelName[name] = append(imp.oldModelName[name], id)
		}
	}
	for _, a := range imp.source.ModelAliases {
		if alias := legacyNormalize(a.Alias); alias != "" {
			imp.oldAliasOldID[alias] = append(imp.oldAliasOldID[alias], a.ModelID.String())
		}
	}
	for _, t := range imp.source.Tags {
		imp.oldTagByID[t.ID.String()] = t
	}
	for _, t := range imp.source.Tasks {
		imp.oldTaskByID[t.ID.String()] = t
	}
}

func (imp *legacyImporter) runAll() error {
	imp.indexSource()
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

func (imp *legacyImporter) addPending(item LegacyPendingItem) {
	if imp.pendingErr != nil {
		return
	}
	key := legacyPendingDedupeKey(item)
	if existing, ok := imp.pending[key]; ok && existing.Reason == item.Reason {
		return
	}
	active, err := imp.ledger.savePendingClaim(imp.ctx, item)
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
	return imp.ledger.mapping(entityType, oldID)
}

func (imp *legacyImporter) parseNewID(m legacyMappingRow) (int64, bool) {
	id, err := strconv.ParseInt(m.NewID, 10, 64)
	if err != nil || id <= 0 {
		return 0, false
	}
	return id, true
}

func (imp *legacyImporter) saveEntityMapping(entityType, oldID, newID, matchKind, status, reason, slug string, verified bool, digest string, meta map[string]any) error {
	return imp.ledger.saveMapping(imp.ctx, legacyMappingRow{
		EntityType: entityType, OldID: oldID, NewID: newID, MatchKind: matchKind,
		Status: status, Reason: reason, Slug: slug, Verified: verified,
		ContentDigest: digest, Metadata: meta, Batch: imp.pkg.Manifest.Batch,
	})
}

func (imp *legacyImporter) recordEntity(matchKind string, pending, skipped, verified bool, counts *LegacyEntityCounts) {
	switch {
	case pending:
		counts.Pending++
		return
	case skipped:
		counts.Skipped++
		return
	}
	switch matchKind {
	case LegacyMatchNew:
		counts.Created++
	case LegacyMatchSite:
		counts.MatchedSite++
	case LegacyMatchCatalog:
		counts.MatchedCatalog++
	case LegacyMatchAlias:
		counts.MatchedAlias++
	}
	if !verified {
		counts.Unverified++
	}
}

func legacyBuildPendingReport(items []LegacyPendingItem) ([]LegacyPendingItem, map[string]int) {
	sorted := make([]LegacyPendingItem, len(items))
	copy(sorted, items)
	sort.Slice(sorted, func(i, j int) bool {
		a, b := sorted[i], sorted[j]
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
	byReason := map[string]int{}
	for _, item := range sorted {
		byReason[item.Reason]++
	}
	return sorted, byReason
}

func legacyEntitySucceeded(c *LegacyEntityCounts) {
	c.Succeeded = c.Created + c.Updated + c.MatchedSite + c.MatchedCatalog + c.MatchedAlias + c.Unchanged
}

func legacyRelationSucceeded(c *LegacyRelationCounts) {
	c.Succeeded = c.Applied + c.Updated + c.Unchanged
}

func (imp *legacyImporter) finishReport() {
	// 待核清单统一以账本 active pending（排除 resolved/dismissed）为准：与 verify、账本查询同源，
	// 重跑不会因条件消失而少报旧待核项，dismissed 项也不再计入分项计数。
	sorted, byReason := legacyBuildPendingReport(imp.ledger.activePendingItems())
	imp.report.Pending = sorted
	imp.report.PendingByReason = byReason
	c := &imp.report.Counts
	c.Pending = len(sorted)
	legacyApplyPendingCounts(c, sorted)
	legacyEntitySucceeded(&c.Models)
	legacyEntitySucceeded(&c.ModelTags)
	legacyEntitySucceeded(&c.Classifications)
	legacyEntitySucceeded(&c.Tasks)
	legacyRelationSucceeded(&c.ModelAliases)
	legacyRelationSucceeded(&c.ModelClaims)
	legacyRelationSucceeded(&c.ClassificationClaims)
	legacyRelationSucceeded(&c.TaskClaims)
	legacyRelationSucceeded(&c.TagClaims)
	legacyRelationSucceeded(&c.ModelHints)
}

func (a *LegacyAdapter) targetDemoBySlug(ctx context.Context, slug string) (legacyTargetDemo, bool, error) {
	var d legacyTargetDemo
	var revID *int64
	err := a.db.QueryRow(ctx, `
		SELECT id, current_revision_id FROM demos WHERE slug = $1 AND deleted_at IS NULL`, slug).
		Scan(&d.ID, &revID)
	if errors.Is(err, pgx.ErrNoRows) {
		return d, false, nil
	}
	if err != nil {
		return d, false, err
	}
	if revID != nil {
		d.RevisionID, d.HasRevision = *revID, true
	}
	return d, true, nil
}

func (imp *legacyImporter) legacyOldModelTerminal(oldID string) (string, string) {
	visited := map[string]bool{}
	cur := oldID
	for depth := 0; depth < 32; depth++ {
		if visited[cur] {
			return "", "merged-model-cycle"
		}
		visited[cur] = true
		row, ok := imp.oldModelByID[cur]
		if !ok {
			if cur == oldID {
				return "", "missing-model"
			}
			return "", "missing-merged-model"
		}
		next := row.MergedIntoID.String()
		if next == "" {
			return cur, ""
		}
		cur = next
	}
	return "", "merged-model-cycle"
}

func (imp *legacyImporter) resolveModelMerges() error {
	rows := append([]LegacyModelRow(nil), imp.source.Models...)
	sort.SliceStable(rows, func(i, j int) bool {
		return legacyCompareID(rows[i].ID.String(), rows[j].ID.String()) < 0
	})
	for _, row := range rows {
		if row.MergedIntoID.String() == "" {
			continue
		}
		oldID := row.ID.String()
		own, ok := imp.mapping(LegacyEntityModel, oldID)
		if !ok || own.Status != LegacyMappedStatus {
			continue
		}
		ownID, ok := imp.parseNewID(own)
		if !ok {
			continue
		}
		terminal, reason := imp.legacyOldModelTerminal(oldID)
		if reason != "" {
			imp.addPending(LegacyPendingItem{
				ClaimKind: "model_merge", EntityType: LegacyEntityModel, OldID: oldID,
				RawValue: row.MergedIntoID.String(), Reason: reason,
			})
			continue
		}
		if terminal == oldID {
			continue
		}
		termMap, ok := imp.mapping(LegacyEntityModel, terminal)
		if !ok || termMap.Status != LegacyMappedStatus {
			imp.addPending(LegacyPendingItem{
				ClaimKind: "model_merge", EntityType: LegacyEntityModel, OldID: oldID,
				RawValue: row.MergedIntoID.String(), Reason: "missing-merged-model",
			})
			continue
		}
		termID, ok := imp.parseNewID(termMap)
		if !ok {
			continue
		}
		if termID == ownID {
			imp.addPending(LegacyPendingItem{
				ClaimKind: "model_merge", EntityType: LegacyEntityModel, OldID: oldID,
				RawValue: row.MergedIntoID.String(), Reason: "merged-model-self",
			})
			continue
		}
		updated, err := imp.adapter.setModelMergedInto(imp.ctx, ownID, termID)
		if err != nil {
			return err
		}
		if updated {
			continue
		}
		existing, err := imp.adapter.modelMergedInto(imp.ctx, ownID)
		if err != nil {
			return err
		}
		if existing == nil || *existing != termID {
			imp.addPending(LegacyPendingItem{
				ClaimKind: "model_merge", EntityType: LegacyEntityModel, OldID: oldID,
				RawValue: row.MergedIntoID.String(), Reason: "merged-model-conflict",
			})
		}
	}
	return nil
}

// importModelTags 处理旧 tags(key='model')：保留为 legacy_tag 声明来源，只映射到已核验模型。

type legacyDemoResolution struct {
	target legacyTargetDemo
	found  bool
	reason string
	err    error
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
			m, ok := imp.mapping(LegacyEntityModel, cur)
			if !ok || m.Status != LegacyMappedStatus {
				if ok && m.Reason != "" {
					return 0, m.Reason
				}
				return 0, "missing-model"
			}
			if !m.Verified {
				if m.Reason != "" {
					return 0, m.Reason
				}
				return 0, "unverified-model"
			}
			id, ok := imp.parseNewID(m)
			if !ok {
				return 0, "missing-model"
			}
			target, found, err := imp.adapter.modelsByID(imp.ctx, id)
			if err != nil || !found {
				return 0, "missing-target-model"
			}
			if !legacyModelStateVerified(target.Status, target.Resolution) {
				return 0, "unverified-target-model:" + target.Status + "/" + target.Resolution
			}
			return id, ""
		}
		cur = next
	}
	return 0, "merged-model-cycle"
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
			m, ok := imp.mapping(LegacyEntityTask, cur)
			if !ok || m.Status != LegacyMappedStatus {
				if ok && m.Reason != "" {
					return 0, m.Reason
				}
				return 0, "missing-task"
			}
			id, ok := imp.parseNewID(m)
			if !ok {
				return 0, "missing-task"
			}
			if _, found, err := imp.adapter.taskByID(imp.ctx, id); err != nil || !found {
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
	target, found, err := imp.adapter.targetDemoBySlug(imp.ctx, d.Slug)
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

type LegacySource struct {
	Demos        []LegacyDemoRef
	Models       []LegacyModelRow
	ModelAliases []LegacyModelAliasRow
	DemoModels   []LegacyDemoModelRow
	Tags         []LegacyTagRow
	DemoTags     []LegacyDemoTagRow
	Tasks        []LegacyTaskRow
	DemoTasks    []LegacyDemoTaskRow
}

func (s *LegacySource) EntityCount() int {
	if s == nil {
		return 0
	}
	return len(s.Demos) + len(s.Models) + len(s.ModelAliases) + len(s.DemoModels) +
		len(s.Tags) + len(s.DemoTags) + len(s.Tasks) + len(s.DemoTasks)
}
