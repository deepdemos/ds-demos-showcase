package migration

import (
	"sort"
	"strconv"
	"strings"
)

func (imp *legacyImporter) importModelTags() error {
	rows := append([]LegacyTagRow(nil), imp.pkg.Tags...)
	sort.SliceStable(rows, func(i, j int) bool {
		return legacyCompareID(rows[i].ID.String(), rows[j].ID.String()) < 0
	})
	for _, row := range rows {
		if legacyNormalize(row.Key) != "model" {
			continue
		}
		imp.result.Counts.ModelTags.Total++
		oldID := row.ID.String()
		value := strings.TrimSpace(row.Value)
		if oldID == "" || value == "" {
			reason := "missing-model-tag-value"
			if oldID == "" {
				reason = "missing-model-tag-id"
			}
			imp.result.Counts.ModelTags.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "model_tag", EntityType: legacyEntityModelTag, OldID: oldID,
				RawValue: value, Reason: reason,
			})
			continue
		}
		if m, ok := imp.mapping(legacyEntityModelTag, oldID); ok && m.Status == legacyMapped {
			id, okID := imp.parseNewID(m)
			if okID {
				target, found, err := imp.store.modelsByID(imp.ctx, id)
				if err != nil {
					return err
				}
				if found {
					imp.result.Counts.ModelTags.Unchanged++
					if !m.Verified {
						imp.result.Counts.ModelTags.Unverified++
						imp.addPending(LegacyPendingItem{
							ClaimKind: "model_tag", EntityType: legacyEntityModelTag, OldID: oldID,
							RawValue: value, Reason: m.Reason,
						})
					} else if !legacyModelStateVerified(target.Status, target.Resolution) {
						imp.result.Counts.ModelTags.Unverified++
						imp.addPending(LegacyPendingItem{
							ClaimKind: "model_tag", EntityType: legacyEntityModelTag, OldID: oldID,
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
				if route == legacyMatchAlias {
					matchKind = legacyMatchAlias
				} else if mm, ok := imp.mapping(legacyEntityModel, oldIDMatched); ok && mm.MatchKind == legacyMatchNew {
					matchKind = legacyMatchNew
				} else if kind, err := imp.modelMatchKind(tid, legacyMatchSite); err != nil {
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
			if _, err := imp.saveEntityMapping(legacyEntityModelTag, oldID, "", legacyMatchPending,
				legacyPending, reason, false, legacyDigestJSON(row), map[string]any{"legacy_value": value}); err != nil {
				return err
			}
			imp.result.Counts.ModelTags.Pending++
			imp.addPending(LegacyPendingItem{
				ClaimKind: "model_tag", EntityType: legacyEntityModelTag, OldID: oldID,
				RawValue: value, Reason: reason, Details: details,
			})
			continue
		}
		if _, err := imp.saveEntityMapping(legacyEntityModelTag, oldID, strconv.FormatInt(targetID, 10),
			matchKind, legacyMapped, "", true, legacyDigestJSON(row),
			map[string]any{"legacy_value": value}); err != nil {
			return err
		}
		imp.recordEntity(matchKind, false, false, true, &imp.result.Counts.ModelTags)
	}
	return nil
}
