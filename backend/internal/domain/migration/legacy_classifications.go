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
)

// legacyClassificationSpec 把旧站 tags.key 翻译成新站分类维度候选。
// 只正式映射 genre / technique / subject：type/genre -> genre、category/technique -> technique、
// game -> genre 或 subject、subject -> subject；其余键不强行映射（仅统计 skippedTagKeys）。
// subject（以及 game 开放集未命中时）允许新建 subject；闭集未命中只进待核，不造垃圾词条。
func legacyClassificationSpec(key string) (dims []string, openNew bool, ok bool) {
	switch legacyNormalize(key) {
	case "type", "genre":
		return []string{"genre"}, false, true
	case "category", "technique":
		return []string{"technique"}, false, true
	case "game":
		return []string{"genre", "subject"}, true, true
	case "subject":
		return []string{"subject"}, true, true
	default:
		return nil, false, false
	}
}

type legacyClassCandidate struct {
	row       legacyClassificationRow
	aliasOnly bool
}

func (imp *legacyImporter) refreshClassifications() error {
	rows, err := imp.adapter.listClassifications(imp.ctx)
	if err != nil {
		return err
	}
	cache := make(map[int64]legacyClassificationRow, len(rows))
	for _, r := range rows {
		cache[r.ID] = r
	}
	imp.classByID = cache
	return nil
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
			if err := imp.refreshClassifications(); err != nil {
				return legacyClassificationRow{}, false, err.Error()
			}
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

func (imp *legacyImporter) resolveIssueTargetClassification(oldTagID string) (legacyClassificationRow, string) {
	m, ok := imp.mapping(LegacyEntityClassification, oldTagID)
	if !ok || m.Status != LegacyMappedStatus {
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

func legacyClassificationMatches(row legacyClassificationRow, value string) (matched bool, aliasOnly bool) {
	norm := legacyNormalize(value)
	if norm == "" {
		return false, false
	}
	if legacyNormalize(row.Slug) == norm || legacyNormalize(row.Label) == norm {
		return true, false
	}
	for _, alias := range row.Aliases {
		if legacyNormalize(alias) == norm {
			return true, true
		}
	}
	return false, false
}

func (imp *legacyImporter) classificationCandidates(value string, dims []string) []legacyClassCandidate {
	allowed := map[string]bool{}
	for _, d := range dims {
		allowed[d] = true
	}
	byTerminal := map[int64]legacyClassCandidate{}
	ids := make([]int64, 0, len(imp.classByID))
	for id := range imp.classByID {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	for _, id := range ids {
		row := imp.classByID[id]
		if !allowed[row.Dimension] {
			continue
		}
		matched, aliasOnly := legacyClassificationMatches(row, value)
		if !matched {
			continue
		}
		terminal, reason := imp.terminalClassification(row)
		if reason != "" {
			continue
		}
		if existing, ok := byTerminal[terminal.ID]; ok {
			if existing.aliasOnly && !aliasOnly {
				existing.aliasOnly = false
				byTerminal[terminal.ID] = existing
			}
			continue
		}
		byTerminal[terminal.ID] = legacyClassCandidate{row: terminal, aliasOnly: aliasOnly}
	}
	out := make([]legacyClassCandidate, 0, len(byTerminal))
	for _, cand := range byTerminal {
		out = append(out, cand)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].row.ID < out[j].row.ID })
	return out
}

func (imp *legacyImporter) terminalClassification(row legacyClassificationRow) (legacyClassificationRow, string) {
	visited := map[int64]bool{}
	cur := row
	for depth := 0; depth < 32; depth++ {
		if visited[cur.ID] {
			return legacyClassificationRow{}, "classification-merge-cycle"
		}
		visited[cur.ID] = true
		if cur.MergedIntoID == nil || *cur.MergedIntoID == 0 || *cur.MergedIntoID == cur.ID {
			return cur, ""
		}
		next, ok := imp.classByID[*cur.MergedIntoID]
		if !ok {
			return legacyClassificationRow{}, "target-classification-missing"
		}
		cur = next
	}
	return legacyClassificationRow{}, "classification-merge-cycle"
}

func legacyClassificationDetails(cands []legacyClassCandidate) map[string]any {
	list := make([]map[string]any, 0, len(cands))
	for _, c := range cands {
		list = append(list, map[string]any{
			"dimension": c.row.Dimension, "slug": c.row.Slug, "id": c.row.ID,
		})
	}
	return map[string]any{"candidates": list}
}

func (imp *legacyImporter) importClassifications() error {
	if err := imp.refreshClassifications(); err != nil {
		return err
	}
	tags := append([]LegacyTagRow(nil), imp.source.Tags...)
	sort.SliceStable(tags, func(i, j int) bool {
		return legacyCompareID(tags[i].ID.String(), tags[j].ID.String()) < 0
	})
	for _, row := range tags {
		key := legacyNormalize(row.Key)
		dims, openNew, isClass := legacyClassificationSpec(key)
		if !isClass {
			if key == "" {
				imp.report.Counts.Classifications.Total++
				imp.report.Counts.Classifications.Pending++
				imp.addPending(LegacyPendingItem{
					ClaimKind: "tag", EntityType: "tag", OldID: row.ID.String(),
					RawValue: row.Value, Reason: "missing-tag-key",
				})
				continue
			}
			if key == "model" {
				continue
			}
			// 非分类键（platform / plugin / preset / skills 等）不强行映射到三分类：
			// 计入 skippedTagKeys，同时进入待核清单并记录原因，供人工决定是否存在对应实体。
			imp.report.Counts.Classifications.Total++
			imp.report.Counts.Classifications.Skipped++
			imp.report.Counts.SkippedTagKeys[key]++
			reason := "unsupported-tag-key:" + key
			oldID := row.ID.String()
			if oldID != "" {
				if err := imp.saveEntityMapping(LegacyEntityTag, oldID, "", LegacyMatchSkipped, LegacySkippedStatus,
					reason, "", false, legacyDigestJSON(row), map[string]any{"legacy_key": key, "legacy_value": row.Value}); err != nil {
					return err
				}
			}
			imp.addPending(LegacyPendingItem{
				ClaimKind: "tag", EntityType: LegacyEntityTag, OldID: oldID,
				RawValue: row.Value, Reason: reason, Details: map[string]any{"key": key},
			})
			continue
		}
		imp.report.Counts.Classifications.Total++
		oldID := row.ID.String()
		value := strings.TrimSpace(row.Value)
		if oldID == "" || value == "" {
			reason := "missing-tag-value"
			if oldID == "" {
				reason = "missing-tag-id"
			}
			imp.report.Counts.Classifications.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "classification", EntityType: LegacyEntityClassification, OldID: oldID,
				RawValue: value, Reason: reason, Details: map[string]any{"key": key},
			})
			continue
		}
		digest := legacyDigestJSON(row)
		meta := map[string]any{"legacy_key": key, "legacy_value": value, "dimensions": dims}
		prev, hadPrev := imp.mapping(LegacyEntityClassification, oldID)
		if hadPrev && prev.Status == LegacyMappedStatus {
			if id, okID := imp.parseNewID(prev); okID {
				rowTarget, found, reason := imp.resolveClassificationByID(id)
				if reason == "" && found {
					imp.report.Counts.Classifications.Unchanged++
					_ = rowTarget
					continue
				}
				if reason == "target-classification-missing" {
					// 目标行被删掉时按新映射重新评估，不沿用悬空映射。
				} else if reason != "" {
					if err := imp.saveEntityMapping(LegacyEntityClassification, oldID, "", LegacyMatchPending,
						LegacyPendingStatus, reason, "", false, digest, meta); err != nil {
						return err
					}
					imp.report.Counts.Classifications.Pending++
					imp.addPending(LegacyPendingItem{
						ClaimKind: "classification", EntityType: LegacyEntityClassification, OldID: oldID,
						RawValue: value, Reason: reason,
					})
					continue
				}
			}
		}
		candidates := imp.classificationCandidates(value, dims)
		if len(candidates) > 1 {
			reason := "ambiguous-classification"
			details := legacyClassificationDetails(candidates)
			if err := imp.saveEntityMapping(LegacyEntityClassification, oldID, "", LegacyMatchPending,
				LegacyPendingStatus, reason, "", false, digest, meta); err != nil {
				return err
			}
			imp.report.Counts.Classifications.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "classification", EntityType: LegacyEntityClassification, OldID: oldID,
				RawValue: value, Reason: reason, Details: details,
			})
			continue
		}
		if len(candidates) == 1 {
			cand := candidates[0]
			kind := LegacyMatchSite
			if cand.aliasOnly {
				kind = LegacyMatchAlias
			}
			meta["target_dimension"] = cand.row.Dimension
			meta["target_slug"] = cand.row.Slug
			newID := strconv.FormatInt(cand.row.ID, 10)
			if err := imp.saveEntityMapping(LegacyEntityClassification, oldID, newID, kind, LegacyMappedStatus,
				"", cand.row.Slug, true, digest, meta); err != nil {
				return err
			}
			if hadPrev && prev.Status == LegacyMappedStatus && prev.NewID != "" && prev.NewID != newID {
				imp.report.Counts.Classifications.Updated++
			} else {
				imp.recordEntity(kind, false, false, true, &imp.report.Counts.Classifications)
			}
			continue
		}
		if openNew {
			desiredRaw, _ := json.Marshal(legacyClassificationDesired{
				Dimension: "subject", Slug: value, Label: value, Status: "active",
			})
			written, err := imp.adapter.Write(imp.ctx, TargetWrite{
				EntityType: LegacyEntityClassification, OldID: oldID, Desired: desiredRaw,
			})
			if err != nil {
				if legacyIsUniqueViolation(err) {
					reason := "target-classification-conflict"
					if saveErr := imp.saveEntityMapping(LegacyEntityClassification, oldID, "", LegacyMatchPending,
						LegacyPendingStatus, reason, "", false, digest, meta); saveErr != nil {
						return saveErr
					}
					imp.report.Counts.Classifications.Pending++
					imp.addPending(LegacyPendingItem{
						ClaimKind: "classification", EntityType: LegacyEntityClassification, OldID: oldID,
						RawValue: value, Reason: reason,
					})
					continue
				}
				return err
			}
			createdID, parseErr := strconv.ParseInt(written.NewID, 10, 64)
			if parseErr != nil {
				return ErrTargetObjectNotFound
			}
			created, found, err := imp.adapter.classificationByID(imp.ctx, createdID)
			if err != nil {
				return err
			}
			if !found {
				return ErrTargetObjectNotFound
			}
			imp.classByID[created.ID] = created
			meta["target_dimension"] = created.Dimension
			meta["target_slug"] = created.Slug
			newID := strconv.FormatInt(created.ID, 10)
			if err := imp.saveEntityMapping(LegacyEntityClassification, oldID, newID, LegacyMatchNew, LegacyMappedStatus,
				"", created.Slug, true, digest, meta); err != nil {
				return err
			}
			if hadPrev && prev.Status == LegacyMappedStatus && prev.NewID != "" && prev.NewID != newID {
				imp.report.Counts.Classifications.Updated++
			} else {
				imp.recordEntity(LegacyMatchNew, false, false, true, &imp.report.Counts.Classifications)
			}
			continue
		}
		reason := "unknown-classification"
		if err := imp.saveEntityMapping(LegacyEntityClassification, oldID, "", LegacyMatchPending,
			LegacyPendingStatus, reason, "", false, digest, meta); err != nil {
			return err
		}
		imp.report.Counts.Classifications.Pending++
		imp.addPending(LegacyPendingItem{
			ClaimKind: "classification", EntityType: LegacyEntityClassification, OldID: oldID,
			RawValue: value, Reason: reason, Details: map[string]any{"key": key, "dimensions": dims},
		})
	}
	return nil
}

func (a *LegacyAdapter) listClassifications(ctx context.Context) ([]legacyClassificationRow, error) {
	rows, err := a.db.Query(ctx, `
		SELECT id, dimension, slug, label, aliases, status, merged_into_id
		FROM classifications ORDER BY id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]legacyClassificationRow, 0)
	for rows.Next() {
		var r legacyClassificationRow
		if err := rows.Scan(&r.ID, &r.Dimension, &r.Slug, &r.Label, &r.Aliases, &r.Status, &r.MergedIntoID); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func (a *LegacyAdapter) classificationByID(ctx context.Context, id int64) (legacyClassificationRow, bool, error) {
	var r legacyClassificationRow
	err := a.db.QueryRow(ctx, `
		SELECT id, dimension, slug, label, aliases, status, merged_into_id
		FROM classifications WHERE id = $1`, id).
		Scan(&r.ID, &r.Dimension, &r.Slug, &r.Label, &r.Aliases, &r.Status, &r.MergedIntoID)
	if errors.Is(err, pgx.ErrNoRows) {
		return r, false, nil
	}
	if err != nil {
		return r, false, err
	}
	return r, true, nil
}

func (a *LegacyAdapter) insertClassification(ctx context.Context, d legacyClassificationDesired) (legacyClassificationRow, error) {
	aliases := d.Aliases
	if aliases == nil {
		aliases = []string{}
	}
	status := d.Status
	if status == "" {
		status = "active"
	}
	var r legacyClassificationRow
	err := a.db.QueryRow(ctx, `
		INSERT INTO classifications (dimension, slug, label, description, aliases, sort, status)
		VALUES ($1, $2, $3, $4, $5::text[], $6, $7)
		RETURNING id, dimension, slug, label, aliases, status, merged_into_id`,
		d.Dimension, d.Slug, d.Label, d.Description, aliases, d.Sort, status).
		Scan(&r.ID, &r.Dimension, &r.Slug, &r.Label, &r.Aliases, &r.Status, &r.MergedIntoID)
	if err != nil {
		return legacyClassificationRow{}, fmt.Errorf("新建分类失败: %w", err)
	}
	return r, nil
}

type LegacyTagRow struct {
	ID    IDString `json:"id"`
	Key   string   `json:"key"`
	Value string   `json:"value"`
}

type LegacyDemoTagRow struct {
	DemoID IDString `json:"demo_id"`
	TagID  IDString `json:"tag_id"`
}

func legacyUniqueStrings(in []string) []string {
	if len(in) == 0 {
		return nil
	}
	seen := map[string]bool{}
	out := make([]string, 0, len(in))
	for _, s := range in {
		if !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	return out
}

// legacyRelationKey 生成来源关系在 migration_records.old_id 中的稳定键（长度受 256 限制）。
