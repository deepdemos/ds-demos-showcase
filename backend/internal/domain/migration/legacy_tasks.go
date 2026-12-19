package migration

import (
	"sort"
	"strconv"
	"strings"
)

func legacyValidTaskStatus(s string) bool {
	switch s {
	case "active", "merged", "hidden":
		return true
	}
	return false
}

func (imp *legacyImporter) importTasks() error {
	rows := append([]LegacyTaskRow(nil), imp.pkg.Tasks...)
	sort.SliceStable(rows, func(i, j int) bool {
		return legacyCompareID(rows[i].ID.String(), rows[j].ID.String()) < 0
	})
	for _, row := range rows {
		imp.result.Counts.Tasks.Total++
		oldID := row.ID.String()
		if oldID == "" {
			imp.result.Counts.Tasks.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "task", EntityType: legacyEntityTask, RawValue: row.Slug,
				Reason: "missing-task-id",
			})
			continue
		}
		slug := strings.TrimSpace(row.Slug)
		title := strings.TrimSpace(row.Title)
		status := legacyNormalize(row.Status)
		invalidReason := ""
		switch {
		case slug == "":
			invalidReason = "missing-task-slug"
		case title == "":
			invalidReason = "missing-task-title"
		case status == "":
			invalidReason = "missing-task-status"
		case !legacyValidTaskStatus(status):
			invalidReason = "unsupported-task-status:" + status
		}
		digest := legacyDigestJSON(row)
		meta := map[string]any{
			"legacy_slug": slug, "legacy_title": title, "legacy_category": row.Category,
			"legacy_status": row.Status, "legacy_merged_into": row.MergedIntoID.String(),
		}
		if invalidReason != "" {
			if _, err := imp.saveEntityMapping(legacyEntityTask, oldID, "", legacyMatchPending,
				legacyPending, invalidReason, false, digest, meta); err != nil {
				return err
			}
			imp.result.Counts.Tasks.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "task", EntityType: legacyEntityTask, OldID: oldID,
				RawValue: slug, Reason: invalidReason,
			})
			continue
		}
		if m, ok := imp.mapping(legacyEntityTask, oldID); ok && m.Status == legacyMapped {
			id, okID := imp.parseNewID(m)
			if okID {
				if _, found, err := imp.store.taskByID(imp.ctx, id); err != nil {
					return err
				} else if found {
					imp.result.Counts.Tasks.Unchanged++
					continue
				}
			}
		}
		target, found, err := imp.store.taskBySlug(imp.ctx, slug)
		if err != nil {
			return err
		}
		kind := legacyMatchSite
		if !found {
			titleKey := legacyTitleKey(title)
			matches, err := imp.store.tasksByTitleKey(imp.ctx, titleKey)
			if err != nil {
				return err
			}
			if len(matches) == 1 {
				target, found = matches[0], true
			} else if len(matches) > 1 {
				reason := "ambiguous-task-title"
				details := map[string]any{"candidates": legacyTaskCandidates(matches)}
				if _, err := imp.saveEntityMapping(legacyEntityTask, oldID, "", legacyMatchPending,
					legacyPending, reason, false, digest, meta); err != nil {
					return err
				}
				imp.result.Counts.Tasks.Pending++
				imp.addPending(LegacyPendingItem{
					ClaimKind: "task", EntityType: legacyEntityTask, OldID: oldID,
					RawValue: title, Reason: reason, Details: details,
				})
				continue
			}
		}
		if !found {
			target, err = imp.store.insertTask(imp.ctx, slug, title, row.Category, status)
			if err != nil {
				if legacyIsUniqueViolation(err) {
					reason := "target-task-conflict"
					if _, saveErr := imp.saveEntityMapping(legacyEntityTask, oldID, "", legacyMatchPending,
						legacyPending, reason, false, digest, meta); saveErr != nil {
						return saveErr
					}
					imp.result.Counts.Tasks.Pending++
					imp.addPending(LegacyPendingItem{
						ClaimKind: "task", EntityType: legacyEntityTask, OldID: oldID,
						RawValue: slug, Reason: reason,
					})
					continue
				}
				return err
			}
			kind = legacyMatchNew
			imp.createdTasks[target.ID] = true
		}
		meta["target_slug"] = target.Slug
		meta["target_title_key"] = target.TitleKey
		if _, err := imp.saveEntityMapping(legacyEntityTask, oldID, strconv.FormatInt(target.ID, 10),
			kind, legacyMapped, "", true, digest, meta); err != nil {
			return err
		}
		imp.recordEntity(kind, false, false, true, &imp.result.Counts.Tasks)
	}
	return nil
}

func legacyTaskCandidates(rows []legacyTargetTask) []map[string]any {
	out := make([]map[string]any, 0, len(rows))
	for _, r := range rows {
		out = append(out, map[string]any{"id": r.ID, "slug": r.Slug, "status": r.Status})
	}
	return out
}

func (imp *legacyImporter) legacyOldTaskTerminal(oldID string) (string, string) {
	visited := map[string]bool{}
	cur := oldID
	for depth := 0; depth < 32; depth++ {
		if visited[cur] {
			return "", "merged-task-cycle"
		}
		visited[cur] = true
		row, ok := imp.oldTaskByID[cur]
		if !ok {
			if cur == oldID {
				return "", "missing-task"
			}
			return "", "missing-merged-task"
		}
		next := row.MergedIntoID.String()
		if next == "" {
			return cur, ""
		}
		cur = next
	}
	return "", "merged-task-cycle"
}

func (imp *legacyImporter) resolveTaskMerges() error {
	rows := append([]LegacyTaskRow(nil), imp.pkg.Tasks...)
	sort.SliceStable(rows, func(i, j int) bool {
		return legacyCompareID(rows[i].ID.String(), rows[j].ID.String()) < 0
	})
	for _, row := range rows {
		if row.MergedIntoID.String() == "" {
			continue
		}
		oldID := row.ID.String()
		own, ok := imp.mapping(legacyEntityTask, oldID)
		if !ok || own.Status != legacyMapped {
			continue
		}
		ownID, ok := imp.parseNewID(own)
		if !ok {
			continue
		}
		terminal, reason := imp.legacyOldTaskTerminal(oldID)
		if reason != "" {
			imp.addPending(LegacyPendingItem{
				ClaimKind: "task_merge", EntityType: legacyEntityTask, OldID: oldID,
				RawValue: row.MergedIntoID.String(), Reason: reason,
			})
			continue
		}
		if terminal == oldID {
			continue
		}
		termMap, ok := imp.mapping(legacyEntityTask, terminal)
		if !ok || termMap.Status != legacyMapped {
			imp.addPending(LegacyPendingItem{
				ClaimKind: "task_merge", EntityType: legacyEntityTask, OldID: oldID,
				RawValue: row.MergedIntoID.String(), Reason: "missing-merged-task",
			})
			continue
		}
		termID, ok := imp.parseNewID(termMap)
		if !ok {
			continue
		}
		if termID == ownID {
			imp.addPending(LegacyPendingItem{
				ClaimKind: "task_merge", EntityType: legacyEntityTask, OldID: oldID,
				RawValue: row.MergedIntoID.String(), Reason: "merged-task-self",
			})
			continue
		}
		updated, err := imp.store.setTaskMergedInto(imp.ctx, ownID, termID)
		if err != nil {
			return err
		}
		if updated {
			continue
		}
		existing, err := imp.store.taskMergedInto(imp.ctx, ownID)
		if err != nil {
			return err
		}
		if existing == nil || *existing != termID {
			imp.addPending(LegacyPendingItem{
				ClaimKind: "task_merge", EntityType: legacyEntityTask, OldID: oldID,
				RawValue: row.MergedIntoID.String(), Reason: "merged-task-conflict",
			})
		}
	}
	return nil
}
