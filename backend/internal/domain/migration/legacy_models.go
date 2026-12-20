package migration

import (
	"encoding/json"
	"fmt"
	"sort"
	"strconv"
	"strings"
)

func legacyValidModelStatus(s string) bool {
	switch s {
	case "candidate", "active", "unverified", "deprecated":
		return true
	}
	return false
}

func legacyValidModelResolution(s string) bool {
	switch s {
	case "exact", "family", "unknown", "guess":
		return true
	}
	return false
}

func (imp *legacyImporter) unverifiedReason(legacyStatus, legacyResolution, targetStatus, targetResolution string) string {
	if !legacyModelStateVerified(legacyStatus, legacyResolution) {
		return "unverified-model:" + legacyStatus + "/" + legacyResolution
	}
	if !legacyModelStateVerified(targetStatus, targetResolution) {
		return "unverified-target-model:" + targetStatus + "/" + targetResolution
	}
	return ""
}

func (imp *legacyImporter) modelMatchKind(targetID int64, base string) (string, error) {
	if base == LegacyMatchAlias {
		return base, nil
	}
	hasRef, err := imp.adapter.modelHasCatalogRef(imp.ctx, targetID)
	if err != nil {
		return base, err
	}
	if hasRef {
		return LegacyMatchCatalog, nil
	}
	return LegacyMatchSite, nil
}

// matchTargetModel 按 slug -> 历史别名 -> 展示名 -> 上游目录引用的固定顺序匹配；
// 任一层命中多个目标都返回歧义原因，不按相近名称自动挑选。
func (imp *legacyImporter) matchTargetModel(slug, name string) (legacyTargetModel, string, string, map[string]any, error) {
	slug = strings.TrimSpace(slug)
	name = strings.TrimSpace(name)
	if slug != "" {
		if m, ok, err := imp.adapter.modelBySlug(imp.ctx, slug); err != nil {
			return legacyTargetModel{}, "", "", nil, err
		} else if ok {
			kind, err := imp.modelMatchKind(m.ID, LegacyMatchSite)
			return m, kind, "", nil, err
		}
	}
	for _, alias := range []string{slug, name} {
		if alias == "" {
			continue
		}
		hits, err := imp.adapter.modelsByAlias(imp.ctx, alias)
		if err != nil {
			return legacyTargetModel{}, "", "", nil, err
		}
		if len(hits) == 1 {
			return hits[0], LegacyMatchAlias, "", nil, nil
		}
		if len(hits) > 1 {
			return legacyTargetModel{}, "", "ambiguous-model-alias", legacyModelCandidates(hits), nil
		}
	}
	if name != "" {
		hits, err := imp.adapter.modelsByName(imp.ctx, name)
		if err != nil {
			return legacyTargetModel{}, "", "", nil, err
		}
		if len(hits) == 1 {
			kind, err := imp.modelMatchKind(hits[0].ID, LegacyMatchSite)
			return hits[0], kind, "", nil, err
		}
		if len(hits) > 1 {
			return legacyTargetModel{}, "", "ambiguous-model-name", legacyModelCandidates(hits), nil
		}
	}
	keys := []string{slug, name}
	if slug != "" && name != "" && strings.EqualFold(slug, name) {
		keys = []string{slug}
	}
	hits, err := imp.adapter.modelsByOffering(imp.ctx, keys)
	if err != nil {
		return legacyTargetModel{}, "", "", nil, err
	}
	if len(hits) == 1 {
		return hits[0], LegacyMatchCatalog, "", nil, nil
	}
	if len(hits) > 1 {
		return legacyTargetModel{}, "", "ambiguous-catalog-model", legacyModelCandidates(hits), nil
	}
	return legacyTargetModel{}, "", "", nil, nil
}

func legacyModelCandidates(hits []legacyTargetModel) map[string]any {
	candidates := make([]string, 0, len(hits))
	for _, h := range hits {
		candidates = append(candidates, h.Slug)
	}
	return map[string]any{"candidates": candidates}
}

func (imp *legacyImporter) importModels() error {
	rows := append([]LegacyModelRow(nil), imp.source.Models...)
	sort.SliceStable(rows, func(i, j int) bool {
		return legacyCompareID(rows[i].ID.String(), rows[j].ID.String()) < 0
	})
	for _, row := range rows {
		imp.report.Counts.Models.Total++
		oldID := row.ID.String()
		if oldID == "" {
			imp.report.Counts.Models.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "model", EntityType: LegacyEntityModel, RawValue: row.Slug,
				Reason: "missing-model-id",
			})
			continue
		}
		slug := strings.TrimSpace(row.Slug)
		name := strings.TrimSpace(row.Name)
		status := legacyNormalize(row.Status)
		if status == "" {
			status = "candidate"
		}
		resolution := legacyNormalize(row.Resolution)
		if resolution == "" {
			resolution = "unknown"
		}
		invalidReason := ""
		switch {
		case slug == "":
			invalidReason = "missing-model-slug"
		case len(slug) > 128:
			invalidReason = "invalid-model-slug-length"
		case name == "":
			invalidReason = "missing-model-name"
		case len(name) > 128:
			invalidReason = "invalid-model-name-length"
		case len(row.Vendor) > 64:
			invalidReason = "invalid-model-vendor-length"
		case !legacyValidModelStatus(status):
			invalidReason = "unsupported-model-status:" + status
		case !legacyValidModelResolution(resolution):
			invalidReason = "unsupported-model-resolution:" + resolution
		}
		if invalidReason != "" {
			if err := imp.saveEntityMapping(LegacyEntityModel, oldID, "", LegacyMatchPending, LegacyPendingStatus,
				invalidReason, "", false, legacyDigestJSON(row), map[string]any{"legacy_status": row.Status, "legacy_resolution": row.Resolution}); err != nil {
				return err
			}
			imp.report.Counts.Models.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "model", EntityType: LegacyEntityModel, OldID: oldID,
				RawValue: slug, Reason: invalidReason,
			})
			continue
		}
		digest := legacyDigestJSON(row)
		meta := map[string]any{
			"legacy_slug": slug, "legacy_name": name, "legacy_vendor": row.Vendor,
			"legacy_status": status, "legacy_resolution": resolution,
			"legacy_merged_into": row.MergedIntoID.String(),
		}
		prev, hadPrev := imp.mapping(LegacyEntityModel, oldID)
		if hadPrev && prev.Status == LegacyMappedStatus {
			if id, okID := imp.parseNewID(prev); okID {
				target, found, err := imp.adapter.modelsByID(imp.ctx, id)
				if err != nil {
					return err
				}
				if found {
					imp.report.Counts.Models.Unchanged++
					if !prev.Verified {
						imp.report.Counts.Models.Unverified++
						reason := prev.Reason
						if reason == "" {
							reason = imp.unverifiedReason(status, resolution, target.Status, target.Resolution)
						}
						if reason != "" {
							imp.addPending(LegacyPendingItem{
								ClaimKind: "model", EntityType: LegacyEntityModel, OldID: oldID,
								RawValue: slug, Reason: reason,
								Details: map[string]any{
									"legacyStatus": status, "legacyResolution": resolution,
									"targetStatus": target.Status, "targetResolution": target.Resolution,
								},
							})
						}
					}
					continue
				}
			}
		}
		target, kind, reason, details, err := imp.matchTargetModel(slug, name)
		if err != nil {
			return err
		}
		if reason != "" {
			if err := imp.saveEntityMapping(LegacyEntityModel, oldID, "", LegacyMatchPending, LegacyPendingStatus,
				reason, slug, false, digest, meta); err != nil {
				return err
			}
			imp.report.Counts.Models.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "model", EntityType: LegacyEntityModel, OldID: oldID,
				RawValue: slug, Reason: reason, Details: details,
			})
			continue
		}
		if target.ID == 0 {
			kind = LegacyMatchNew
			desiredRaw, _ := json.Marshal(legacyModelDesired{
				Slug: slug, Name: name, Vendor: row.Vendor, Status: status, Resolution: resolution,
			})
			written, err := imp.adapter.Write(imp.ctx, TargetWrite{
				EntityType: LegacyEntityModel, OldID: oldID, Desired: desiredRaw,
			})
			if err != nil {
				if legacyIsUniqueViolation(err) {
					reason = "target-model-conflict"
					if saveErr := imp.saveEntityMapping(LegacyEntityModel, oldID, "", LegacyMatchPending,
						LegacyPendingStatus, reason, slug, false, digest, meta); saveErr != nil {
						return saveErr
					}
					imp.report.Counts.Models.Pending++
					imp.addPending(LegacyPendingItem{
						ClaimKind: "model", EntityType: LegacyEntityModel, OldID: oldID,
						RawValue: slug, Reason: reason,
					})
					continue
				}
				return err
			}
			id, parseErr := strconv.ParseInt(written.NewID, 10, 64)
			if parseErr != nil {
				return fmt.Errorf("新建模型目标 ID 非法: %q", written.NewID)
			}
			created, found, err := imp.adapter.modelsByID(imp.ctx, id)
			if err != nil {
				return err
			}
			if !found {
				return ErrTargetObjectNotFound
			}
			target = created
		}
		verified := legacyModelStateVerified(status, resolution) &&
			legacyModelStateVerified(target.Status, target.Resolution)
		unverified := imp.unverifiedReason(status, resolution, target.Status, target.Resolution)
		meta["target_slug"] = target.Slug
		meta["target_status"] = target.Status
		meta["target_resolution"] = target.Resolution
		newID := strconv.FormatInt(target.ID, 10)
		if err := imp.saveEntityMapping(LegacyEntityModel, oldID, newID, kind, LegacyMappedStatus,
			unverified, target.Slug, verified, digest, meta); err != nil {
			return err
		}
		if hadPrev && prev.Status == LegacyMappedStatus && prev.NewID != "" && prev.NewID != newID {
			imp.report.Counts.Models.Updated++
		} else {
			imp.recordEntity(kind, false, false, verified, &imp.report.Counts.Models)
		}
		if !verified {
			imp.addPending(LegacyPendingItem{
				ClaimKind: "model", EntityType: LegacyEntityModel, OldID: oldID,
				RawValue: slug, Reason: unverified,
				Details: map[string]any{
					"legacyStatus": status, "legacyResolution": resolution,
					"targetStatus": target.Status, "targetResolution": target.Resolution,
				},
			})
		}
	}
	return imp.pendingErr
}

// legacyOldModelMatch 按旧站 slug > 旧别名 > 旧站展示名查找旧模型 ID。
func (imp *legacyImporter) legacyOldModelMatch(value string) (oldID, matchRoute, reason string) {
	norm := legacyNormalize(value)
	if norm == "" {
		return "", "", "missing-model-value"
	}
	if ids := legacyUniqueStrings(imp.oldModelSlug[norm]); len(ids) == 1 {
		return ids[0], LegacyMatchSite, ""
	} else if len(ids) > 1 {
		return "", "", "ambiguous-old-model"
	}
	if ids := legacyUniqueStrings(imp.oldAliasOldID[norm]); len(ids) == 1 {
		return ids[0], LegacyMatchAlias, ""
	} else if len(ids) > 1 {
		return "", "", "ambiguous-old-model-alias"
	}
	if ids := legacyUniqueStrings(imp.oldModelName[norm]); len(ids) == 1 {
		return ids[0], LegacyMatchSite, ""
	} else if len(ids) > 1 {
		return "", "", "ambiguous-old-model"
	}
	return "", "", ""
}

// legacyOldModelTerminal 沿旧站 merged_into_id 走到终点，用于保留合并链语义。
func (imp *legacyImporter) importModelTags() error {
	rows := append([]LegacyTagRow(nil), imp.source.Tags...)
	sort.SliceStable(rows, func(i, j int) bool {
		return legacyCompareID(rows[i].ID.String(), rows[j].ID.String()) < 0
	})
	for _, row := range rows {
		if legacyNormalize(row.Key) != "model" {
			continue
		}
		imp.report.Counts.ModelTags.Total++
		oldID := row.ID.String()
		value := strings.TrimSpace(row.Value)
		if oldID == "" || value == "" {
			reason := "missing-model-tag-value"
			if oldID == "" {
				reason = "missing-model-tag-id"
			}
			imp.report.Counts.ModelTags.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "model_tag", EntityType: LegacyEntityModelTag, OldID: oldID,
				RawValue: value, Reason: reason,
			})
			continue
		}
		prev, hadPrev := imp.mapping(LegacyEntityModelTag, oldID)
		if hadPrev && prev.Status == LegacyMappedStatus {
			if id, okID := imp.parseNewID(prev); okID {
				target, found, err := imp.adapter.modelsByID(imp.ctx, id)
				if err != nil {
					return err
				}
				if found {
					imp.report.Counts.ModelTags.Unchanged++
					if !prev.Verified {
						imp.report.Counts.ModelTags.Unverified++
						imp.addPending(LegacyPendingItem{
							ClaimKind: "model_tag", EntityType: LegacyEntityModelTag, OldID: oldID,
							RawValue: value, Reason: prev.Reason,
						})
					} else if !legacyModelStateVerified(target.Status, target.Resolution) {
						imp.report.Counts.ModelTags.Unverified++
						imp.addPending(LegacyPendingItem{
							ClaimKind: "model_tag", EntityType: LegacyEntityModelTag, OldID: oldID,
							RawValue: value,
							Reason:   "unverified-target-model:" + target.Status + "/" + target.Resolution,
						})
					}
					continue
				}
			}
		}
		var targetID int64
		matchKind := ""
		reason := ""
		details := map[string]any{}
		oldIDMatched, route, oldReason := imp.legacyOldModelMatch(value)
		switch {
		case oldReason != "":
			reason = oldReason
		case oldIDMatched != "":
			tid, resolveReason := imp.resolveIssueTargetModel(oldIDMatched)
			if resolveReason != "" {
				reason = resolveReason
			} else {
				targetID = tid
				if route == LegacyMatchAlias {
					matchKind = LegacyMatchAlias
				} else if mm, ok := imp.mapping(LegacyEntityModel, oldIDMatched); ok && mm.MatchKind == LegacyMatchNew {
					matchKind = LegacyMatchNew
				} else if kind, err := imp.modelMatchKind(tid, LegacyMatchSite); err != nil {
					return err
				} else {
					matchKind = kind
				}
			}
		default:
			target, kind, matchReason, d, err := imp.matchTargetModel(value, value)
			if err != nil {
				return err
			}
			if matchReason != "" {
				reason = matchReason
				details = d
			} else if target.ID == 0 {
				reason = "unknown-model-tag"
			} else if !legacyModelStateVerified(target.Status, target.Resolution) {
				reason = "unverified-target-model:" + target.Status + "/" + target.Resolution
			} else {
				targetID = target.ID
				matchKind = kind
			}
		}
		if reason != "" {
			if err := imp.saveEntityMapping(LegacyEntityModelTag, oldID, "", LegacyMatchPending, LegacyPendingStatus,
				reason, value, false, legacyDigestJSON(row), map[string]any{"legacy_value": value}); err != nil {
				return err
			}
			imp.report.Counts.ModelTags.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "model_tag", EntityType: LegacyEntityModelTag, OldID: oldID,
				RawValue: value, Reason: reason, Details: details,
			})
			continue
		}
		newID := strconv.FormatInt(targetID, 10)
		if err := imp.saveEntityMapping(LegacyEntityModelTag, oldID, newID, matchKind, LegacyMappedStatus,
			"", value, true, legacyDigestJSON(row), map[string]any{"legacy_value": value}); err != nil {
			return err
		}
		if hadPrev && prev.Status == LegacyMappedStatus && prev.NewID != "" && prev.NewID != newID {
			imp.report.Counts.ModelTags.Updated++
		} else {
			imp.recordEntity(matchKind, false, false, true, &imp.report.Counts.ModelTags)
		}
	}
	return nil
}

type LegacyModelRow struct {
	ID           IDString `json:"id"`
	Slug         string   `json:"slug"`
	Name         string   `json:"name"`
	Vendor       string   `json:"vendor"`
	Status       string   `json:"status"`
	Resolution   string   `json:"resolution"`
	MergedIntoID IDString `json:"merged_into_id"`
}

type LegacyModelAliasRow struct {
	Alias   string   `json:"alias"`
	ModelID IDString `json:"model_id"`
}

type LegacyDemoModelRow struct {
	DemoID  IDString `json:"demo_id"`
	ModelID IDString `json:"model_id"`
}

func legacyCompareID(a, b string) int {
	ai, aErr := legacyParseInt64(a)
	bi, bErr := legacyParseInt64(b)
	switch {
	case aErr == nil && bErr == nil:
		if ai < bi {
			return -1
		}
		if ai > bi {
			return 1
		}
		return 0
	case aErr == nil:
		return -1
	case bErr == nil:
		return 1
	default:
		return strings.Compare(a, b)
	}
}

func legacyParseInt64(s string) (int64, error) {
	if s == "" {
		return 0, fmt.Errorf("empty")
	}
	var n int64
	for _, r := range s {
		if r < '0' || r > '9' {
			return 0, fmt.Errorf("not integer")
		}
		n = n*10 + int64(r-'0')
	}
	return n, nil
}

func legacyModelStateVerified(status, resolution string) bool {
	return status == "active" && resolution == "exact"
}
