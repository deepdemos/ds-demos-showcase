package migration

import (
	"sort"
	"strings"
)

func (imp *legacyImporter) importDemoRelations() error {
	if err := imp.importDemoModelClaims(); err != nil {
		return err
	}
	if err := imp.importDemoTagClaims(); err != nil {
		return err
	}
	return imp.importDemoTaskClaims()
}

func (imp *legacyImporter) insertRevisionModelClaim(demoOldID, entityType, oldID, rawValue string, modelID int64, source string) error {
	rel := &imp.result.Counts.ModelClaims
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
	inserted, err := imp.store.insertDemoRevisionModel(imp.ctx, demoRes.target.RevisionID, modelID, source)
	if err != nil {
		return err
	}
	if inserted {
		rel.Applied++
	} else {
		rel.Unchanged++
	}
	return nil
}

func (imp *legacyImporter) importDemoModelClaims() error {
	rows := append([]LegacyDemoModelRow(nil), imp.pkg.DemoModels...)
	sort.SliceStable(rows, func(i, j int) bool {
		if rows[i].DemoID.String() != rows[j].DemoID.String() {
			return legacyCompareID(rows[i].DemoID.String(), rows[j].DemoID.String()) < 0
		}
		return legacyCompareID(rows[i].ModelID.String(), rows[j].ModelID.String()) < 0
	})
	for _, row := range rows {
		rel := &imp.result.Counts.ModelClaims
		rel.Total++
		modelOldID := row.ModelID.String()
		demoOldID := row.DemoID.String()
		targetID, reason := imp.resolveIssueTargetModel(modelOldID)
		if reason != "" {
			rel.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "model_claim", EntityType: legacyEntityModel, OldID: modelOldID,
				DemoOldID: demoOldID, RawValue: modelOldID, Reason: reason,
			})
			continue
		}
		if err := imp.insertRevisionModelClaim(demoOldID, legacyEntityModel, modelOldID, modelOldID, targetID, "migration"); err != nil {
			return err
		}
	}
	return nil
}

func (imp *legacyImporter) importDemoTagClaims() error {
	rows := append([]LegacyDemoTagRow(nil), imp.pkg.DemoTags...)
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
			rel := &imp.result.Counts.TagClaims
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
			rel := &imp.result.Counts.ModelClaims
			rel.Total++
			m, ok := imp.mapping(legacyEntityModelTag, tagOldID)
			if !ok || m.Status != legacyMapped {
				reason := "missing-model-tag"
				if ok && m.Reason != "" {
					reason = m.Reason
				}
				rel.Pending++
				imp.addPending(LegacyPendingItem{
					ClaimKind: "model_claim", EntityType: legacyEntityModelTag, OldID: tagOldID,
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
					ClaimKind: "model_claim", EntityType: legacyEntityModelTag, OldID: tagOldID,
					DemoOldID: demoOldID, RawValue: tagRow.Value, Reason: reason,
				})
				continue
			}
			targetID, ok := imp.parseNewID(m)
			if !ok {
				rel.Pending++
				imp.addPending(LegacyPendingItem{
					ClaimKind: "model_claim", EntityType: legacyEntityModelTag, OldID: tagOldID,
					DemoOldID: demoOldID, RawValue: tagRow.Value, Reason: "missing-target-model",
				})
				continue
			}
			target, found, err := imp.store.modelsByID(imp.ctx, targetID)
			if err != nil {
				return err
			}
			if !found {
				rel.Pending++
				imp.addPending(LegacyPendingItem{
					ClaimKind: "model_claim", EntityType: legacyEntityModelTag, OldID: tagOldID,
					DemoOldID: demoOldID, RawValue: tagRow.Value, Reason: "missing-target-model",
				})
				continue
			}
			if !legacyModelStateVerified(target.Status, target.Resolution) {
				rel.Pending++
				imp.addPending(LegacyPendingItem{
					ClaimKind: "model_claim", EntityType: legacyEntityModelTag, OldID: tagOldID,
					DemoOldID: demoOldID, RawValue: tagRow.Value,
					Reason: "unverified-target-model:" + target.Status + "/" + target.Resolution,
				})
				continue
			}
			if err := imp.insertRevisionModelClaim(demoOldID, legacyEntityModelTag, tagOldID, tagRow.Value, targetID, "legacy_tag"); err != nil {
				return err
			}
		case legacyTagIsClassificationKey(key):
			rel := &imp.result.Counts.ClassificationClaims
			rel.Total++
			cls, reason := imp.resolveIssueTargetClassification(tagOldID)
			if reason != "" {
				rel.Pending++
				imp.addPending(LegacyPendingItem{
					ClaimKind: "classification_claim", EntityType: legacyEntityClassification, OldID: tagOldID,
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
					ClaimKind: "classification_claim", EntityType: legacyEntityClassification, OldID: tagOldID,
					DemoOldID: demoOldID, RawValue: tagRow.Value, Reason: demoRes.reason,
				})
				continue
			}
			inserted, err := imp.store.insertDemoClassification(imp.ctx, demoRes.target.ID, cls.Dimension, cls.ID)
			if err != nil {
				return err
			}
			if inserted {
				rel.Applied++
			} else {
				rel.Unchanged++
			}
		default:
			rel := &imp.result.Counts.TagClaims
			rel.Total++
			rel.Skipped++
		}
	}
	return nil
}

func legacyTagIsClassificationKey(key string) bool {
	_, _, ok := legacyClassificationSpec(key)
	return ok
}

func (imp *legacyImporter) importDemoTaskClaims() error {
	rows := append([]LegacyDemoTaskRow(nil), imp.pkg.DemoTasks...)
	sort.SliceStable(rows, func(i, j int) bool {
		if rows[i].DemoID.String() != rows[j].DemoID.String() {
			return legacyCompareID(rows[i].DemoID.String(), rows[j].DemoID.String()) < 0
		}
		return legacyCompareID(rows[i].TaskID.String(), rows[j].TaskID.String()) < 0
	})
	for _, row := range rows {
		rel := &imp.result.Counts.TaskClaims
		rel.Total++
		demoOldID := row.DemoID.String()
		taskOldID := row.TaskID.String()
		taskID, reason := imp.resolveIssueTargetTask(taskOldID)
		if reason != "" {
			rel.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "task_claim", EntityType: legacyEntityTask, OldID: taskOldID,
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
				ClaimKind: "task_claim", EntityType: legacyEntityTask, OldID: taskOldID,
				DemoOldID: demoOldID, RawValue: taskOldID, Reason: demoRes.reason,
			})
			continue
		}
		inserted, err := imp.store.insertDemoTaskOverride(imp.ctx, demoRes.target.ID, taskID, "legacy-migration")
		if err != nil {
			return err
		}
		if inserted {
			rel.Applied++
		} else {
			rel.Unchanged++
		}
	}
	return nil
}

func (imp *legacyImporter) collectModelHints() error {
	rows := append([]LegacyDemoRow(nil), imp.pkg.Demos...)
	sort.SliceStable(rows, func(i, j int) bool {
		return legacyCompareID(rows[i].ID.String(), rows[j].ID.String()) < 0
	})
	for _, row := range rows {
		hint := strings.TrimSpace(row.ModelHint)
		if hint == "" {
			continue
		}
		rel := &imp.result.Counts.ModelHints
		rel.Total++
		rel.Pending++
		imp.addPending(LegacyPendingItem{
			ClaimKind: "model_hint", EntityType: "demo", OldID: row.ID.String(),
			DemoOldID: row.ID.String(), RawValue: hint, Reason: "unverified-model-hint",
			Details: map[string]any{"slug": row.Slug},
		})
	}
	return imp.pendingErr
}
