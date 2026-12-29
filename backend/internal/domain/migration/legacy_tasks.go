package migration

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"unicode"

	"github.com/jackc/pgx/v5"
)

func legacyValidTaskStatus(s string) bool {
	switch s {
	case "active", "merged", "hidden":
		return true
	}
	return false
}

func (imp *legacyImporter) importTasks() error {
	rows := append([]LegacyTaskRow(nil), imp.source.Tasks...)
	sort.SliceStable(rows, func(i, j int) bool {
		return legacyCompareID(rows[i].ID.String(), rows[j].ID.String()) < 0
	})
	for _, row := range rows {
		imp.report.Counts.Tasks.Total++
		oldID := row.ID.String()
		if oldID == "" {
			imp.report.Counts.Tasks.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "task", EntityType: LegacyEntityTask, RawValue: row.Slug,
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
			if err := imp.saveEntityMapping(LegacyEntityTask, oldID, "", LegacyMatchPending, LegacyPendingStatus,
				invalidReason, "", false, digest, meta); err != nil {
				return err
			}
			imp.report.Counts.Tasks.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "task", EntityType: LegacyEntityTask, OldID: oldID,
				RawValue: slug, Reason: invalidReason,
			})
			continue
		}
		prev, hadPrev := imp.mapping(LegacyEntityTask, oldID)
		if hadPrev && prev.Status == LegacyMappedStatus {
			if id, okID := imp.parseNewID(prev); okID {
				if _, found, err := imp.adapter.taskByID(imp.ctx, id); err != nil {
					return err
				} else if found {
					imp.report.Counts.Tasks.Unchanged++
					continue
				}
			}
		}
		target, found, err := imp.adapter.taskBySlug(imp.ctx, slug)
		if err != nil {
			return err
		}
		kind := LegacyMatchSite
		if !found {
			titleKey := legacyTitleKey(title)
			matches, err := imp.adapter.tasksByTitleKey(imp.ctx, titleKey)
			if err != nil {
				return err
			}
			if len(matches) == 1 {
				target, found = matches[0], true
			} else if len(matches) > 1 {
				reason := "ambiguous-task-title"
				details := map[string]any{"candidates": legacyTaskCandidates(matches)}
				if err := imp.saveEntityMapping(LegacyEntityTask, oldID, "", LegacyMatchPending, LegacyPendingStatus,
					reason, "", false, digest, meta); err != nil {
					return err
				}
				imp.report.Counts.Tasks.Pending++
				imp.addPending(LegacyPendingItem{
					ClaimKind: "task", EntityType: LegacyEntityTask, OldID: oldID,
					RawValue: title, Reason: reason, Details: details,
				})
				continue
			}
		}
		if !found {
			desiredRaw, _ := json.Marshal(legacyTaskDesired{
				Slug: slug, Title: title, Category: row.Category, Status: status,
			})
			written, err := imp.adapter.Write(imp.ctx, TargetWrite{
				EntityType: LegacyEntityTask, OldID: oldID, Desired: desiredRaw,
			})
			if err != nil {
				if legacyIsUniqueViolation(err) {
					reason := "target-task-conflict"
					if saveErr := imp.saveEntityMapping(LegacyEntityTask, oldID, "", LegacyMatchPending,
						LegacyPendingStatus, reason, "", false, digest, meta); saveErr != nil {
						return saveErr
					}
					imp.report.Counts.Tasks.Pending++
					imp.addPending(LegacyPendingItem{
						ClaimKind: "task", EntityType: LegacyEntityTask, OldID: oldID,
						RawValue: slug, Reason: reason,
					})
					continue
				}
				return err
			}
			createdID, parseErr := strconv.ParseInt(written.NewID, 10, 64)
			if parseErr != nil {
				return ErrTargetObjectNotFound
			}
			target, found, err = imp.adapter.taskByID(imp.ctx, createdID)
			if err != nil {
				return err
			}
			if !found {
				return ErrTargetObjectNotFound
			}
			kind = LegacyMatchNew
		}
		meta["target_slug"] = target.Slug
		meta["target_title_key"] = target.TitleKey
		newID := strconv.FormatInt(target.ID, 10)
		if err := imp.saveEntityMapping(LegacyEntityTask, oldID, newID, kind, LegacyMappedStatus,
			"", target.Slug, true, digest, meta); err != nil {
			return err
		}
		if hadPrev && prev.Status == LegacyMappedStatus && prev.NewID != "" && prev.NewID != newID {
			imp.report.Counts.Tasks.Updated++
		} else {
			imp.recordEntity(kind, false, false, true, &imp.report.Counts.Tasks)
		}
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
	rows := append([]LegacyTaskRow(nil), imp.source.Tasks...)
	sort.SliceStable(rows, func(i, j int) bool {
		return legacyCompareID(rows[i].ID.String(), rows[j].ID.String()) < 0
	})
	for _, row := range rows {
		if row.MergedIntoID.String() == "" {
			continue
		}
		oldID := row.ID.String()
		own, ok := imp.mapping(LegacyEntityTask, oldID)
		if !ok || own.Status != LegacyMappedStatus {
			continue
		}
		ownID, ok := imp.parseNewID(own)
		if !ok {
			continue
		}
		terminal, reason := imp.legacyOldTaskTerminal(oldID)
		if reason != "" {
			imp.addPending(LegacyPendingItem{
				ClaimKind: "task_merge", EntityType: LegacyEntityTask, OldID: oldID,
				RawValue: row.MergedIntoID.String(), Reason: reason,
			})
			continue
		}
		if terminal == oldID {
			continue
		}
		termMap, ok := imp.mapping(LegacyEntityTask, terminal)
		if !ok || termMap.Status != LegacyMappedStatus {
			imp.addPending(LegacyPendingItem{
				ClaimKind: "task_merge", EntityType: LegacyEntityTask, OldID: oldID,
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
				ClaimKind: "task_merge", EntityType: LegacyEntityTask, OldID: oldID,
				RawValue: row.MergedIntoID.String(), Reason: "merged-task-self",
			})
			continue
		}
		updated, err := imp.adapter.setTaskMergedInto(imp.ctx, ownID, termID)
		if err != nil {
			return err
		}
		if updated {
			continue
		}
		existing, err := imp.adapter.taskMergedInto(imp.ctx, ownID)
		if err != nil {
			return err
		}
		if existing == nil || *existing != termID {
			imp.addPending(LegacyPendingItem{
				ClaimKind: "task_merge", EntityType: LegacyEntityTask, OldID: oldID,
				RawValue: row.MergedIntoID.String(), Reason: "merged-task-conflict",
			})
		}
	}
	return nil
}

func (a *LegacyAdapter) taskBySlug(ctx context.Context, slug string) (legacyTargetTask, bool, error) {
	var t legacyTargetTask
	err := a.db.QueryRow(ctx, `
		SELECT id, slug, title, title_key, title_norm, status, merged_into_id
		FROM tasks WHERE slug = $1 AND deleted_at IS NULL`, slug).
		Scan(&t.ID, &t.Slug, &t.Title, &t.TitleKey, &t.TitleNorm, &t.Status, &t.MergedIntoID)
	if errors.Is(err, pgx.ErrNoRows) {
		return t, false, nil
	}
	if err != nil {
		return t, false, err
	}
	return t, true, nil
}

func (a *LegacyAdapter) taskByID(ctx context.Context, id int64) (legacyTargetTask, bool, error) {
	var t legacyTargetTask
	err := a.db.QueryRow(ctx, `
		SELECT id, slug, title, title_key, title_norm, status, merged_into_id
		FROM tasks WHERE id = $1 AND deleted_at IS NULL`, id).
		Scan(&t.ID, &t.Slug, &t.Title, &t.TitleKey, &t.TitleNorm, &t.Status, &t.MergedIntoID)
	if errors.Is(err, pgx.ErrNoRows) {
		return t, false, nil
	}
	if err != nil {
		return t, false, err
	}
	return t, true, nil
}

func (a *LegacyAdapter) tasksByTitleKey(ctx context.Context, key string) ([]legacyTargetTask, error) {
	rows, err := a.db.Query(ctx, `
		SELECT id, slug, title, title_key, title_norm, status, merged_into_id
		FROM tasks WHERE title_key = $1 AND deleted_at IS NULL ORDER BY id`, key)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]legacyTargetTask, 0)
	for rows.Next() {
		var t legacyTargetTask
		if err := rows.Scan(&t.ID, &t.Slug, &t.Title, &t.TitleKey, &t.TitleNorm, &t.Status, &t.MergedIntoID); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

func (a *LegacyAdapter) insertTask(ctx context.Context, slug, title, category, status string) (legacyTargetTask, error) {
	titleKey := legacyTitleKey(title)
	titleNorm := legacyTitleNorm(title)
	var categoryArg any
	if strings.TrimSpace(category) != "" {
		categoryArg = category
	}
	var t legacyTargetTask
	err := a.db.QueryRow(ctx, `
		INSERT INTO tasks (slug, title, title_key, title_norm, brief, category, status)
		VALUES ($1, $2, $3, $4, '', $5, $6)
		RETURNING id, slug, title, title_key, title_norm, status, merged_into_id`,
		slug, title, titleKey, titleNorm, categoryArg, status).
		Scan(&t.ID, &t.Slug, &t.Title, &t.TitleKey, &t.TitleNorm, &t.Status, &t.MergedIntoID)
	if err != nil {
		return legacyTargetTask{}, fmt.Errorf("新建题目失败: %w", err)
	}
	return t, nil
}

func (a *LegacyAdapter) setTaskMergedInto(ctx context.Context, taskID, targetID int64) (bool, error) {
	tag, err := a.db.Exec(ctx, `
		UPDATE tasks SET merged_into_id = $2, updated_at = now()
		WHERE id = $1 AND merged_into_id IS NULL AND id <> $2`, taskID, targetID)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

func (a *LegacyAdapter) taskMergedInto(ctx context.Context, taskID int64) (*int64, error) {
	var merged *int64
	if err := a.db.QueryRow(ctx, `SELECT merged_into_id FROM tasks WHERE id = $1`, taskID).Scan(&merged); err != nil {
		return nil, err
	}
	return merged, nil
}

type LegacyTaskRow struct {
	ID           IDString `json:"id"`
	Slug         string   `json:"slug"`
	Title        string   `json:"title"`
	Category     string   `json:"category"`
	Status       string   `json:"status"`
	MergedIntoID IDString `json:"merged_into_id"`
}

type LegacyDemoTaskRow struct {
	DemoID IDString `json:"demo_id"`
	TaskID IDString `json:"task_id"`
}

var legacyKeyPunctWhitelist = map[rune]bool{
	'+': true, '#': true, '.': true, '-': true, '_': true, '@': true,
}

func legacyTitleKey(s string) string {
	var b strings.Builder
	for _, r := range s {
		switch {
		case unicode.IsSpace(r), unicode.IsControl(r), unicode.Is(unicode.Cf, r):
			continue
		case unicode.IsPunct(r), unicode.IsSymbol(r):
			if !legacyKeyPunctWhitelist[r] {
				continue
			}
		}
		b.WriteRune(unicode.ToLower(r))
	}
	key := b.String()
	for strings.Contains(key, "..") {
		key = strings.ReplaceAll(key, "..", ".")
	}
	return key
}

func legacyTitleNorm(s string) string {
	var b strings.Builder
	for _, r := range s {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(unicode.ToLower(r))
		}
	}
	return b.String()
}
