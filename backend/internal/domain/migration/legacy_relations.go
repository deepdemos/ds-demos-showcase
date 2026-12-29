package migration

import (
	"context"
	"sort"
	"strconv"
	"strings"
)

func (imp *legacyImporter) saveRelationMapping(entityType, oldID, newID, matchKind, status, reason, digest string, meta map[string]any) error {
	m := legacyMappingRow{
		EntityType: entityType, OldID: oldID, NewID: newID, MatchKind: matchKind,
		Status: status, Reason: reason, Verified: status == LegacyMappedStatus,
		ContentDigest: digest, Metadata: meta, Batch: imp.pkg.Manifest.Batch,
	}
	return imp.ledger.saveMapping(imp.ctx, m)
}

func (imp *legacyImporter) importModelAliases() error {
	rows := append([]LegacyModelAliasRow(nil), imp.source.ModelAliases...)
	sort.SliceStable(rows, func(i, j int) bool {
		if rows[i].Alias != rows[j].Alias {
			return rows[i].Alias < rows[j].Alias
		}
		return legacyCompareID(rows[i].ModelID.String(), rows[j].ModelID.String()) < 0
	})
	for _, row := range rows {
		imp.report.Counts.ModelAliases.Total++
		alias := strings.TrimSpace(row.Alias)
		oldModelID := row.ModelID.String()
		if alias == "" || len(alias) > 128 {
			reason := "invalid-model-alias"
			if alias == "" {
				reason = "missing-model-alias"
			}
			imp.report.Counts.ModelAliases.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "model_alias", EntityType: LegacyEntityModelAlias, OldID: alias,
				RawValue: oldModelID, Reason: reason,
			})
			continue
		}
		if _, ok := imp.oldModelByID[oldModelID]; !ok {
			imp.report.Counts.ModelAliases.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "model_alias", EntityType: LegacyEntityModelAlias, OldID: alias,
				RawValue: oldModelID, Reason: "missing-model",
			})
			continue
		}
		modelMap, ok := imp.mapping(LegacyEntityModel, oldModelID)
		if !ok || modelMap.Status != LegacyMappedStatus {
			reason := "missing-model"
			if ok && modelMap.Reason != "" {
				reason = modelMap.Reason
			}
			imp.report.Counts.ModelAliases.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "model_alias", EntityType: LegacyEntityModelAlias, OldID: alias,
				RawValue: oldModelID, Reason: reason,
			})
			continue
		}
		targetModelID, ok := imp.parseNewID(modelMap)
		if !ok {
			imp.report.Counts.ModelAliases.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "model_alias", EntityType: LegacyEntityModelAlias, OldID: alias,
				RawValue: oldModelID, Reason: "missing-model",
			})
			continue
		}
		if _, found, err := imp.adapter.modelsByID(imp.ctx, targetModelID); err != nil {
			return err
		} else if !found {
			imp.report.Counts.ModelAliases.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "model_alias", EntityType: LegacyEntityModelAlias, OldID: alias,
				RawValue: oldModelID, Reason: "missing-target-model",
			})
			continue
		}
		existingIDs, err := imp.adapter.aliasModelIDs(imp.ctx, alias)
		if err != nil {
			return err
		}
		sameOnly := len(existingIDs) > 0
		for _, id := range existingIDs {
			if id != targetModelID {
				sameOnly = false
				break
			}
		}
		if len(existingIDs) > 0 && !sameOnly {
			reason := "ambiguous-alias"
			if err := imp.saveRelationMapping(LegacyEntityModelAlias, alias, "", LegacyMatchPending,
				LegacyPendingStatus, reason, legacyDigestJSON(map[string]any{"alias": alias, "old_model_id": oldModelID}),
				map[string]any{"old_model_id": oldModelID}); err != nil {
				return err
			}
			imp.report.Counts.ModelAliases.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "model_alias", EntityType: LegacyEntityModelAlias, OldID: alias,
				RawValue: oldModelID, Reason: reason,
				Details: map[string]any{"targetModelIds": existingIDs},
			})
			continue
		}
		if len(existingIDs) == 0 {
			inserted, err := imp.adapter.insertModelAlias(imp.ctx, alias, targetModelID)
			if err != nil {
				return err
			}
			if inserted {
				imp.report.Counts.ModelAliases.Applied++
			} else {
				imp.report.Counts.ModelAliases.Unchanged++
			}
		} else {
			imp.report.Counts.ModelAliases.Unchanged++
		}
		if err := imp.saveRelationMapping(LegacyEntityModelAlias, alias, strconv.FormatInt(targetModelID, 10),
			LegacyMatchAlias, LegacyMappedStatus, "", legacyDigestJSON(map[string]any{"alias": alias, "old_model_id": oldModelID}),
			map[string]any{"old_model_id": oldModelID}); err != nil {
			return err
		}
	}
	return nil
}

func (imp *legacyImporter) insertRevisionModelClaim(demoOldID, entityType, oldID, rawValue string, modelID int64, source string) error {
	rel := &imp.report.Counts.ModelClaims
	demoRes := imp.resolveTargetDemo(demoOldID)
	if demoRes.err != nil {
		return demoRes.err
	}
	if !demoRes.found {
		rel.Pending++
		imp.addPending(LegacyPendingItem{
			ClaimKind: "model_claim", EntityType: entityType, OldID: oldID,
			DemoOldID: demoOldID, RawValue: rawValue, Reason: demoRes.reason,
		})
		return nil
	}
	if !demoRes.target.HasRevision {
		rel.Pending++
		imp.addPending(LegacyPendingItem{
			ClaimKind: "model_claim", EntityType: entityType, OldID: oldID,
			DemoOldID: demoOldID, RawValue: rawValue, Reason: "missing-current-revision",
		})
		return nil
	}
	inserted, err := imp.adapter.insertDemoRevisionModel(imp.ctx, demoRes.target.RevisionID, modelID, source)
	if err != nil {
		return err
	}
	if inserted {
		rel.Applied++
	} else {
		rel.Unchanged++
	}
	key := legacyRelationKey("model_claim", entityType, oldID, demoOldID, source)
	meta := map[string]any{
		"demo_old_id": demoOldID, "demo_id": demoRes.target.ID, "revision_id": demoRes.target.RevisionID,
		"model_id": modelID, "source": source, "legacy_entity_type": entityType, "legacy_entity_id": oldID,
	}
	digest := legacyDigestJSON(meta)
	if err := imp.saveRelationMapping(LegacyEntityModelClaim, key, strconv.FormatInt(modelID, 10),
		LegacyMatchRel, LegacyMappedStatus, "", digest, meta); err != nil {
		return err
	}
	return nil
}

func (imp *legacyImporter) importDemoModelClaims() error {
	rows := append([]LegacyDemoModelRow(nil), imp.source.DemoModels...)
	sort.SliceStable(rows, func(i, j int) bool {
		if rows[i].DemoID.String() != rows[j].DemoID.String() {
			return legacyCompareID(rows[i].DemoID.String(), rows[j].DemoID.String()) < 0
		}
		return legacyCompareID(rows[i].ModelID.String(), rows[j].ModelID.String()) < 0
	})
	for _, row := range rows {
		rel := &imp.report.Counts.ModelClaims
		rel.Total++
		modelOldID := row.ModelID.String()
		demoOldID := row.DemoID.String()
		targetID, reason := imp.resolveIssueTargetModel(modelOldID)
		if reason != "" {
			rel.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "model_claim", EntityType: LegacyEntityModel, OldID: modelOldID,
				DemoOldID: demoOldID, RawValue: modelOldID, Reason: reason,
			})
			continue
		}
		if err := imp.insertRevisionModelClaim(demoOldID, LegacyEntityModel, modelOldID, modelOldID, targetID, "migration"); err != nil {
			return err
		}
	}
	return nil
}

func legacyTagIsClassificationKey(key string) bool {
	_, _, ok := legacyClassificationSpec(key)
	return ok
}

func (imp *legacyImporter) importDemoTagClaims() error {
	rows := append([]LegacyDemoTagRow(nil), imp.source.DemoTags...)
	sort.SliceStable(rows, func(i, j int) bool {
		if rows[i].DemoID.String() != rows[j].DemoID.String() {
			return legacyCompareID(rows[i].DemoID.String(), rows[j].DemoID.String()) < 0
		}
		return legacyCompareID(rows[i].TagID.String(), rows[j].TagID.String()) < 0
	})
	for _, row := range rows {
		demoOldID := row.DemoID.String()
		tagOldID := row.TagID.String()
		tagRow, ok := imp.oldTagByID[tagOldID]
		if !ok {
			rel := &imp.report.Counts.TagClaims
			rel.Total++
			rel.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "tag_claim", EntityType: "tag", OldID: tagOldID,
				DemoOldID: demoOldID, RawValue: tagOldID, Reason: "missing-tag",
			})
			continue
		}
		key := legacyNormalize(tagRow.Key)
		switch {
		case key == "model":
			rel := &imp.report.Counts.ModelClaims
			rel.Total++
			m, ok := imp.mapping(LegacyEntityModelTag, tagOldID)
			if !ok || m.Status != LegacyMappedStatus {
				reason := "missing-model-tag"
				if ok && m.Reason != "" {
					reason = m.Reason
				}
				rel.Pending++
				imp.addPending(LegacyPendingItem{
					ClaimKind: "model_claim", EntityType: LegacyEntityModelTag, OldID: tagOldID,
					DemoOldID: demoOldID, RawValue: tagRow.Value, Reason: reason,
				})
				continue
			}
			if !m.Verified {
				rel.Pending++
				reason := m.Reason
				if reason == "" {
					reason = "unverified-model-tag"
				}
				imp.addPending(LegacyPendingItem{
					ClaimKind: "model_claim", EntityType: LegacyEntityModelTag, OldID: tagOldID,
					DemoOldID: demoOldID, RawValue: tagRow.Value, Reason: reason,
				})
				continue
			}
			targetID, ok := imp.parseNewID(m)
			if !ok {
				rel.Pending++
				imp.addPending(LegacyPendingItem{
					ClaimKind: "model_claim", EntityType: LegacyEntityModelTag, OldID: tagOldID,
					DemoOldID: demoOldID, RawValue: tagRow.Value, Reason: "missing-target-model",
				})
				continue
			}
			target, found, err := imp.adapter.modelsByID(imp.ctx, targetID)
			if err != nil {
				return err
			}
			if !found {
				rel.Pending++
				imp.addPending(LegacyPendingItem{
					ClaimKind: "model_claim", EntityType: LegacyEntityModelTag, OldID: tagOldID,
					DemoOldID: demoOldID, RawValue: tagRow.Value, Reason: "missing-target-model",
				})
				continue
			}
			if !legacyModelStateVerified(target.Status, target.Resolution) {
				rel.Pending++
				imp.addPending(LegacyPendingItem{
					ClaimKind: "model_claim", EntityType: LegacyEntityModelTag, OldID: tagOldID,
					DemoOldID: demoOldID, RawValue: tagRow.Value,
					Reason: "unverified-target-model:" + target.Status + "/" + target.Resolution,
				})
				continue
			}
			if err := imp.insertRevisionModelClaim(demoOldID, LegacyEntityModelTag, tagOldID, tagRow.Value, targetID, "legacy_tag"); err != nil {
				return err
			}
		case legacyTagIsClassificationKey(key):
			rel := &imp.report.Counts.ClassificationClaims
			rel.Total++
			cls, reason := imp.resolveIssueTargetClassification(tagOldID)
			if reason != "" {
				rel.Pending++
				imp.addPending(LegacyPendingItem{
					ClaimKind: "classification_claim", EntityType: LegacyEntityClassification, OldID: tagOldID,
					DemoOldID: demoOldID, RawValue: tagRow.Value, Reason: reason,
				})
				continue
			}
			demoRes := imp.resolveTargetDemo(demoOldID)
			if demoRes.err != nil {
				return demoRes.err
			}
			if !demoRes.found {
				rel.Pending++
				imp.addPending(LegacyPendingItem{
					ClaimKind: "classification_claim", EntityType: LegacyEntityClassification, OldID: tagOldID,
					DemoOldID: demoOldID, RawValue: tagRow.Value, Reason: demoRes.reason,
				})
				continue
			}
			inserted, err := imp.adapter.insertDemoClassification(imp.ctx, demoRes.target.ID, cls.Dimension, cls.ID)
			if err != nil {
				return err
			}
			if inserted {
				rel.Applied++
			} else {
				rel.Unchanged++
			}
			key := legacyRelationKey("classification_claim", LegacyEntityClassification, tagOldID, demoOldID)
			meta := map[string]any{
				"demo_old_id": demoOldID, "demo_id": demoRes.target.ID,
				"dimension": cls.Dimension, "classification_id": cls.ID, "legacy_tag_id": tagOldID,
			}
			if err := imp.saveRelationMapping(LegacyEntityClassificationClaim, key, strconv.FormatInt(cls.ID, 10),
				LegacyMatchRel, LegacyMappedStatus, "", legacyDigestJSON(meta), meta); err != nil {
				return err
			}
		default:
			rel := &imp.report.Counts.TagClaims
			rel.Total++
			rel.Skipped++
		}
	}
	return nil
}

func (imp *legacyImporter) importDemoTaskClaims() error {
	rows := append([]LegacyDemoTaskRow(nil), imp.source.DemoTasks...)
	sort.SliceStable(rows, func(i, j int) bool {
		if rows[i].DemoID.String() != rows[j].DemoID.String() {
			return legacyCompareID(rows[i].DemoID.String(), rows[j].DemoID.String()) < 0
		}
		return legacyCompareID(rows[i].TaskID.String(), rows[j].TaskID.String()) < 0
	})
	for _, row := range rows {
		rel := &imp.report.Counts.TaskClaims
		rel.Total++
		demoOldID := row.DemoID.String()
		taskOldID := row.TaskID.String()
		taskID, reason := imp.resolveIssueTargetTask(taskOldID)
		if reason != "" {
			rel.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "task_claim", EntityType: LegacyEntityTask, OldID: taskOldID,
				DemoOldID: demoOldID, RawValue: taskOldID, Reason: reason,
			})
			continue
		}
		demoRes := imp.resolveTargetDemo(demoOldID)
		if demoRes.err != nil {
			return demoRes.err
		}
		if !demoRes.found {
			rel.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "task_claim", EntityType: LegacyEntityTask, OldID: taskOldID,
				DemoOldID: demoOldID, RawValue: taskOldID, Reason: demoRes.reason,
			})
			continue
		}
		inserted, err := imp.adapter.insertDemoTaskOverride(imp.ctx, demoRes.target.ID, taskID, "legacy-migration")
		if err != nil {
			return err
		}
		if inserted {
			rel.Applied++
		} else {
			rel.Unchanged++
		}
		key := legacyRelationKey("task_claim", LegacyEntityTask, taskOldID, demoOldID)
		meta := map[string]any{
			"demo_old_id": demoOldID, "demo_id": demoRes.target.ID,
			"task_id": taskID, "legacy_task_id": taskOldID,
		}
		if err := imp.saveRelationMapping(LegacyEntityTaskClaim, key, strconv.FormatInt(taskID, 10),
			LegacyMatchRel, LegacyMappedStatus, "", legacyDigestJSON(meta), meta); err != nil {
			return err
		}
	}
	return nil
}

func (imp *legacyImporter) importDemoRelations() error {
	if err := imp.importDemoModelClaims(); err != nil {
		return err
	}
	if err := imp.importDemoTagClaims(); err != nil {
		return err
	}
	return imp.importDemoTaskClaims()
}

// collectModelHints 把旧 demos.model_hint 只记为待核信息：即使能按名称/别名找到完全相同的目标模型，
// 也只把候选写入 details 供人工处理，绝不自动写入 demo_revision_models。
func (imp *legacyImporter) collectModelHints() error {
	rows := append([]LegacyDemoRef(nil), imp.source.Demos...)
	sort.SliceStable(rows, func(i, j int) bool {
		return legacyCompareID(rows[i].ID.String(), rows[j].ID.String()) < 0
	})
	for _, row := range rows {
		hint := strings.TrimSpace(row.ModelHint)
		if hint == "" {
			continue
		}
		rel := &imp.report.Counts.ModelHints
		rel.Total++
		rel.Pending++
		details := map[string]any{"slug": row.Slug}
		candidates := map[int64]string{}
		if hits, err := imp.adapter.modelsByName(imp.ctx, hint); err == nil {
			for _, h := range hits {
				candidates[h.ID] = h.Slug
			}
		}
		if hits, err := imp.adapter.modelsByAlias(imp.ctx, hint); err == nil {
			for _, h := range hits {
				candidates[h.ID] = h.Slug
			}
		}
		if len(candidates) > 0 {
			ids := make([]int64, 0, len(candidates))
			for id := range candidates {
				ids = append(ids, id)
			}
			sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
			slugs := make([]string, 0, len(ids))
			for _, id := range ids {
				slugs = append(slugs, candidates[id])
			}
			details["candidates"] = slugs
		}
		imp.addPending(LegacyPendingItem{
			ClaimKind: "model_hint", EntityType: "demo", OldID: row.ID.String(),
			DemoOldID: row.ID.String(), RawValue: hint, Reason: "unverified-model-hint", Details: details,
		})
	}
	return imp.pendingErr
}

func (a *LegacyAdapter) insertDemoClassification(ctx context.Context, demoID int64, dimension string, classificationID int64) (bool, error) {
	tag, err := a.db.Exec(ctx, `
		INSERT INTO demo_classifications (demo_id, dimension, classification_id)
		VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, demoID, dimension, classificationID)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

func (a *LegacyAdapter) insertDemoRevisionModel(ctx context.Context, revisionID, modelID int64, source string) (bool, error) {
	tag, err := a.db.Exec(ctx, `
		INSERT INTO demo_revision_models (revision_id, model_id, source)
		VALUES ($1, $2, $3)
		ON CONFLICT (revision_id, model_id) DO NOTHING`, revisionID, modelID, source)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

func (a *LegacyAdapter) insertDemoTaskOverride(ctx context.Context, demoID, taskID int64, reason string) (bool, error) {
	tag, err := a.db.Exec(ctx, `
		INSERT INTO demo_task_overrides (demo_id, task_id, reason)
		VALUES ($1, $2, $3) ON CONFLICT (demo_id, task_id) DO NOTHING`, demoID, taskID, reason)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

type LegacyDemoRef struct {
	ID        IDString `json:"id"`
	Slug      string   `json:"slug"`
	Title     string   `json:"title"`
	Status    string   `json:"status"`
	Sites     string   `json:"sites"`
	ModelHint string   `json:"model_hint"`
}

// LegacySource 是从已校验批次包抽取出的多实体集合（模型 / 别名 / 标签 / 题目 / 关系）。
