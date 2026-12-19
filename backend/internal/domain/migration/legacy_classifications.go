package migration

import (
	"sort"
	"strconv"
	"strings"
)

// legacyClassificationSpec 把旧站 tags.key 翻译成新站分类维度候选。
// 旧站 type / game 混装了类型词与具体作品，因此 game 允许落到 genre 或 subject；
// subject 是开放集，未命中既有项时允许新建；其余闭集键未命中只进待核，不造垃圾词条。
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

func (imp *legacyImporter) rebuildClassificationCache(rows []legacyClassificationRow) {
	cache := make(map[int64]legacyClassificationRow, len(rows))
	for _, r := range rows {
		cache[r.ID] = r
	}
	imp.classByID = cache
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
	rows, err := imp.store.listClassifications(imp.ctx)
	if err != nil {
		return err
	}
	imp.rebuildClassificationCache(rows)

	tags := append([]LegacyTagRow(nil), imp.pkg.Tags...)
	sort.SliceStable(tags, func(i, j int) bool {
		return legacyCompareID(tags[i].ID.String(), tags[j].ID.String()) < 0
	})
	for _, row := range tags {
		key := legacyNormalize(row.Key)
		dims, openNew, isClass := legacyClassificationSpec(key)
		if !isClass {
			if key == "" {
				imp.result.Counts.Classifications.Total++
				imp.result.Counts.Classifications.Pending++
				imp.addPending(LegacyPendingItem{
					ClaimKind: "tag", EntityType: "tag", OldID: row.ID.String(),
					RawValue: row.Value, Reason: "missing-tag-key",
				})
				continue
			}
			if key != "model" {
				imp.result.Counts.SkippedTagKeys[key]++
			}
			continue
		}
		imp.result.Counts.Classifications.Total++
		oldID := row.ID.String()
		value := strings.TrimSpace(row.Value)
		if oldID == "" || value == "" {
			reason := "missing-tag-value"
			if oldID == "" {
				reason = "missing-tag-id"
			}
			imp.result.Counts.Classifications.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "classification", EntityType: legacyEntityClassification, OldID: oldID,
				RawValue: value, Reason: reason, Details: map[string]any{"key": key},
			})
			continue
		}
		digest := legacyDigestJSON(row)
		meta := map[string]any{"legacy_key": key, "legacy_value": value, "dimensions": dims}
		if m, ok := imp.mapping(legacyEntityClassification, oldID); ok && m.Status == legacyMapped {
			id, okID := imp.parseNewID(m)
			if okID {
				rowTarget, found, reason := imp.resolveClassificationByID(id)
				if reason == "" && found {
					imp.result.Counts.Classifications.Unchanged++
					_ = rowTarget
					continue
				}
				if reason == "target-classification-missing" {
					// 目标行被删掉时按新映射重新评估，不沿用悬空映射。
				} else if reason != "" {
					if _, err := imp.saveEntityMapping(legacyEntityClassification, oldID, "", legacyMatchPending,
						legacyPending, reason, false, digest, meta); err != nil {
						return err
					}
					imp.result.Counts.Classifications.Pending++
					imp.addPending(LegacyPendingItem{
						ClaimKind: "classification", EntityType: legacyEntityClassification, OldID: oldID,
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
			if _, err := imp.saveEntityMapping(legacyEntityClassification, oldID, "", legacyMatchPending,
				legacyPending, reason, false, digest, meta); err != nil {
				return err
			}
			imp.result.Counts.Classifications.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "classification", EntityType: legacyEntityClassification, OldID: oldID,
				RawValue: value, Reason: reason, Details: details,
			})
			continue
		}
		if len(candidates) == 1 {
			cand := candidates[0]
			kind := legacyMatchSite
			if cand.aliasOnly {
				kind = legacyMatchAlias
			}
			meta["target_dimension"] = cand.row.Dimension
			meta["target_slug"] = cand.row.Slug
			if _, err := imp.saveEntityMapping(legacyEntityClassification, oldID,
				strconv.FormatInt(cand.row.ID, 10), kind, legacyMapped, "", true, digest, meta); err != nil {
				return err
			}
			imp.recordEntity(kind, false, false, true, &imp.result.Counts.Classifications)
			continue
		}
		if openNew {
			created, err := imp.store.insertSubjectClassification(imp.ctx, value)
			if err != nil {
				return err
			}
			imp.classByID[created.ID] = created
			meta["target_dimension"] = created.Dimension
			meta["target_slug"] = created.Slug
			if _, err := imp.saveEntityMapping(legacyEntityClassification, oldID,
				strconv.FormatInt(created.ID, 10), legacyMatchNew, legacyMapped, "", true, digest, meta); err != nil {
				return err
			}
			imp.recordEntity(legacyMatchNew, false, false, true, &imp.result.Counts.Classifications)
			continue
		}
		reason := "unknown-classification"
		if _, err := imp.saveEntityMapping(legacyEntityClassification, oldID, "", legacyMatchPending,
			legacyPending, reason, false, digest, meta); err != nil {
			return err
		}
		imp.result.Counts.Classifications.Pending++
		imp.addPending(LegacyPendingItem{
			ClaimKind: "classification", EntityType: legacyEntityClassification, OldID: oldID,
			RawValue: value, Reason: reason, Details: map[string]any{"key": key, "dimensions": dims},
		})
	}
	return nil
}
