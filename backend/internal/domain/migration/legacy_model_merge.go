package migration

import "sort"

// legacyOldModelTerminal 沿旧站 merged_into_id 走到终点，用于保留合并链语义。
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
	rows := append([]LegacyModelRow(nil), imp.pkg.Models...)
	sort.SliceStable(rows, func(i, j int) bool {
		return legacyCompareID(rows[i].ID.String(), rows[j].ID.String()) < 0
	})
	for _, row := range rows {
		if row.MergedIntoID.String() == "" {
			continue
		}
		oldID := row.ID.String()
		own, ok := imp.mapping(legacyEntityModel, oldID)
		if !ok || own.Status != legacyMapped {
			continue
		}
		ownID, ok := imp.parseNewID(own)
		if !ok {
			continue
		}
		terminal, reason := imp.legacyOldModelTerminal(oldID)
		if reason != "" {
			imp.addPending(LegacyPendingItem{
				ClaimKind: "model_merge", EntityType: legacyEntityModel, OldID: oldID,
				RawValue: row.MergedIntoID.String(), Reason: reason,
			})
			continue
		}
		if terminal == oldID {
			continue
		}
		termMap, ok := imp.mapping(legacyEntityModel, terminal)
		if !ok || termMap.Status != legacyMapped {
			imp.addPending(LegacyPendingItem{
				ClaimKind: "model_merge", EntityType: legacyEntityModel, OldID: oldID,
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
				ClaimKind: "model_merge", EntityType: legacyEntityModel, OldID: oldID,
				RawValue: row.MergedIntoID.String(), Reason: "merged-model-self",
			})
			continue
		}
		updated, err := imp.store.setModelMergedInto(imp.ctx, ownID, termID)
		if err != nil {
			return err
		}
		if updated {
			continue
		}
		existing, err := imp.store.modelMergedInto(imp.ctx, ownID)
		if err != nil {
			return err
		}
		if existing == nil || *existing != termID {
			imp.addPending(LegacyPendingItem{
				ClaimKind: "model_merge", EntityType: legacyEntityModel, OldID: oldID,
				RawValue: row.MergedIntoID.String(), Reason: "merged-model-conflict",
			})
		}
	}
	return nil
}
