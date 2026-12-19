package migration

import (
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
	if base == legacyMatchAlias {
		return base, nil
	}
	hasRef, err := imp.store.modelHasCatalogRef(imp.ctx, targetID)
	if err != nil {
		return base, err
	}
	if hasRef {
		return legacyMatchCatalog, nil
	}
	return legacyMatchSite, nil
}

// matchTargetModel 按 slug -> 历史别名 -> 展示名 -> 上游目录引用的固定顺序匹配；
// 任一层命中多个目标都返回歧义原因，不按相近名称自动挑选。
func (imp *legacyImporter) matchTargetModel(slug, name string) (legacyTargetModel, string, string, map[string]any, error) {
	slug = strings.TrimSpace(slug)
	name = strings.TrimSpace(name)
	if slug != "" {
		if m, ok, err := imp.store.modelBySlug(imp.ctx, slug); err != nil {
			return legacyTargetModel{}, "", "", nil, err
		} else if ok {
			kind, err := imp.modelMatchKind(m.ID, legacyMatchSite)
			return m, kind, "", nil, err
		}
	}
	for _, alias := range []string{slug, name} {
		if alias == "" {
			continue
		}
		hits, err := imp.store.modelsByAlias(imp.ctx, alias)
		if err != nil {
			return legacyTargetModel{}, "", "", nil, err
		}
		if len(hits) == 1 {
			return hits[0], legacyMatchAlias, "", nil, nil
		}
		if len(hits) > 1 {
			return legacyTargetModel{}, "", "ambiguous-model-alias", legacyCandidatesDetails(hits), nil
		}
	}
	if name != "" {
		hits, err := imp.store.modelsByName(imp.ctx, name)
		if err != nil {
			return legacyTargetModel{}, "", "", nil, err
		}
		if len(hits) == 1 {
			kind, err := imp.modelMatchKind(hits[0].ID, legacyMatchSite)
			return hits[0], kind, "", nil, err
		}
		if len(hits) > 1 {
			return legacyTargetModel{}, "", "ambiguous-model-name", legacyCandidatesDetails(hits), nil
		}
	}
	keys := []string{slug, name}
	if slug != "" && name != "" && strings.EqualFold(slug, name) {
		keys = []string{slug}
	}
	hits, err := imp.store.modelsByOffering(imp.ctx, keys)
	if err != nil {
		return legacyTargetModel{}, "", "", nil, err
	}
	if len(hits) == 1 {
		return hits[0], legacyMatchCatalog, "", nil, nil
	}
	if len(hits) > 1 {
		return legacyTargetModel{}, "", "ambiguous-catalog-model", legacyCandidatesDetails(hits), nil
	}
	return legacyTargetModel{}, "", "", nil, nil
}

func legacyCandidatesDetails(hits []legacyTargetModel) map[string]any {
	candidates := make([]string, 0, len(hits))
	for _, h := range hits {
		candidates = append(candidates, h.Slug)
	}
	return map[string]any{"candidates": candidates}
}

func (imp *legacyImporter) importModels() error {
	rows := append([]LegacyModelRow(nil), imp.pkg.Models...)
	sort.SliceStable(rows, func(i, j int) bool {
		return legacyCompareID(rows[i].ID.String(), rows[j].ID.String()) < 0
	})
	for _, row := range rows {
		imp.result.Counts.Models.Total++
		oldID := row.ID.String()
		if oldID == "" {
			imp.result.Counts.Models.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "model", EntityType: legacyEntityModel, RawValue: row.Slug,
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
			if _, err := imp.saveEntityMapping(legacyEntityModel, oldID, "", legacyMatchPending, legacyPending,
				invalidReason, false, legacyDigestJSON(row), map[string]any{"legacy_status": row.Status, "legacy_resolution": row.Resolution}); err != nil {
				return err
			}
			imp.result.Counts.Models.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "model", EntityType: legacyEntityModel, OldID: oldID,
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
		if m, ok := imp.mapping(legacyEntityModel, oldID); ok && m.Status == legacyMapped {
			id, okID := imp.parseNewID(m)
			if okID {
				target, found, err := imp.store.modelsByID(imp.ctx, id)
				if err != nil {
					return err
				}
				if found {
					imp.result.Counts.Models.Unchanged++
					if !m.Verified {
						imp.result.Counts.Models.Unverified++
						reason := m.Reason
						if reason == "" {
							reason = imp.unverifiedReason(status, resolution, target.Status, target.Resolution)
						}
						if reason != "" {
							imp.addPending(LegacyPendingItem{
								ClaimKind: "model", EntityType: legacyEntityModel, OldID: oldID,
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
			if _, err := imp.saveEntityMapping(legacyEntityModel, oldID, "", legacyMatchPending, legacyPending,
				reason, false, digest, meta); err != nil {
				return err
			}
			imp.result.Counts.Models.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "model", EntityType: legacyEntityModel, OldID: oldID,
				RawValue: slug, Reason: reason, Details: details,
			})
			continue
		}
		created := false
		if target.ID == 0 {
			created = true
			kind = legacyMatchNew
			target, err = imp.store.insertModel(imp.ctx, slug, name, row.Vendor, status, resolution)
			if err != nil {
				if legacyIsUniqueViolation(err) {
					reason = "target-model-conflict"
					if _, saveErr := imp.saveEntityMapping(legacyEntityModel, oldID, "", legacyMatchPending,
						legacyPending, reason, false, digest, meta); saveErr != nil {
						return saveErr
					}
					imp.result.Counts.Models.Pending++
					imp.addPending(LegacyPendingItem{
						ClaimKind: "model", EntityType: legacyEntityModel, OldID: oldID,
						RawValue: slug, Reason: reason,
					})
					continue
				}
				return err
			}
			imp.createdModels[target.ID] = true
		}
		verified := legacyModelStateVerified(status, resolution) &&
			legacyModelStateVerified(target.Status, target.Resolution)
		unverifiedReason := imp.unverifiedReason(status, resolution, target.Status, target.Resolution)
		meta["target_slug"] = target.Slug
		meta["target_status"] = target.Status
		meta["target_resolution"] = target.Resolution
		if _, err := imp.saveEntityMapping(legacyEntityModel, oldID, strconv.FormatInt(target.ID, 10),
			kind, legacyMapped, unverifiedReason, verified, digest, meta); err != nil {
			return err
		}
		imp.recordEntity(kind, false, false, verified, &imp.result.Counts.Models)
		_ = created
		if !verified {
			imp.addPending(LegacyPendingItem{
				ClaimKind: "model", EntityType: legacyEntityModel, OldID: oldID,
				RawValue: slug, Reason: unverifiedReason,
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
	if ids := uniqueStrings(imp.oldModelSlug[norm]); len(ids) == 1 {
		return ids[0], legacyMatchSite, ""
	} else if len(ids) > 1 {
		return "", "", "ambiguous-old-model"
	}
	if ids := uniqueStrings(imp.oldAliasOldID[norm]); len(ids) == 1 {
		return ids[0], legacyMatchAlias, ""
	} else if len(ids) > 1 {
		return "", "", "ambiguous-old-model-alias"
	}
	if ids := uniqueStrings(imp.oldModelName[norm]); len(ids) == 1 {
		return ids[0], legacyMatchSite, ""
	} else if len(ids) > 1 {
		return "", "", "ambiguous-old-model"
	}
	return "", "", ""
}

func uniqueStrings(in []string) []string {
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

func (imp *legacyImporter) importModelAliases() error {
	rows := append([]LegacyModelAliasRow(nil), imp.pkg.ModelAliases...)
	sort.SliceStable(rows, func(i, j int) bool {
		if rows[i].Alias != rows[j].Alias {
			return rows[i].Alias < rows[j].Alias
		}
		return legacyCompareID(rows[i].ModelID.String(), rows[j].ModelID.String()) < 0
	})
	for _, row := range rows {
		imp.result.Counts.ModelAliases.Total++
		alias := strings.TrimSpace(row.Alias)
		oldModelID := row.ModelID.String()
		if alias == "" || len(alias) > 128 {
			reason := "invalid-model-alias"
			if alias == "" {
				reason = "missing-model-alias"
			}
			imp.result.Counts.ModelAliases.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "model_alias", EntityType: legacyEntityModelAlias, OldID: alias,
				RawValue: oldModelID, Reason: reason,
			})
			continue
		}
		if _, ok := imp.oldModelByID[oldModelID]; !ok {
			imp.result.Counts.ModelAliases.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "model_alias", EntityType: legacyEntityModelAlias, OldID: alias,
				RawValue: oldModelID, Reason: "missing-model",
			})
			continue
		}
		modelMap, ok := imp.mapping(legacyEntityModel, oldModelID)
		if !ok || modelMap.Status != legacyMapped {
			reason := "missing-model"
			if ok && modelMap.Reason != "" {
				reason = modelMap.Reason
			}
			imp.result.Counts.ModelAliases.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "model_alias", EntityType: legacyEntityModelAlias, OldID: alias,
				RawValue: oldModelID, Reason: reason,
			})
			continue
		}
		targetModelID, ok := imp.parseNewID(modelMap)
		if !ok {
			imp.result.Counts.ModelAliases.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "model_alias", EntityType: legacyEntityModelAlias, OldID: alias,
				RawValue: oldModelID, Reason: "missing-model",
			})
			continue
		}
		if _, found, err := imp.store.modelsByID(imp.ctx, targetModelID); err != nil {
			return err
		} else if !found {
			imp.result.Counts.ModelAliases.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "model_alias", EntityType: legacyEntityModelAlias, OldID: alias,
				RawValue: oldModelID, Reason: "missing-target-model",
			})
			continue
		}
		existingIDs, err := imp.store.aliasModelIDs(imp.ctx, alias)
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
			if _, err := imp.saveRelationMapping(legacyEntityModelAlias, alias, "", legacyMatchPending,
				legacyPending, reason, map[string]any{"old_model_id": oldModelID}); err != nil {
				return err
			}
			imp.result.Counts.ModelAliases.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "model_alias", EntityType: legacyEntityModelAlias, OldID: alias,
				RawValue: oldModelID, Reason: reason,
				Details: map[string]any{"targetModelIds": existingIDs},
			})
			continue
		}
		if len(existingIDs) == 0 {
			inserted, err := imp.store.insertModelAlias(imp.ctx, alias, targetModelID)
			if err != nil {
				return err
			}
			if inserted {
				imp.result.Counts.ModelAliases.Applied++
			} else {
				imp.result.Counts.ModelAliases.Unchanged++
			}
		} else {
			imp.result.Counts.ModelAliases.Unchanged++
		}
		if _, err := imp.saveRelationMapping(legacyEntityModelAlias, alias, strconv.FormatInt(targetModelID, 10),
			legacyMatchAlias, legacyMapped, "", map[string]any{"old_model_id": oldModelID}); err != nil {
			return err
		}
	}
	return nil
}

func (imp *legacyImporter) saveRelationMapping(entityType, oldID, newID, matchKind, status, reason string, meta map[string]any) (legacyMappingRow, error) {
	m := legacyMappingRow{
		EntityType: entityType, OldID: oldID, NewID: newID, MatchKind: matchKind,
		Status: status, Reason: reason, Verified: status == legacyMapped,
		ContentDigest: legacyDigestJSON(meta), Metadata: legacyMappingMeta(meta), Batch: imp.pkg.Batch,
	}
	if err := imp.saveMapping(m); err != nil {
		return legacyMappingRow{}, err
	}
	return m, nil
}
