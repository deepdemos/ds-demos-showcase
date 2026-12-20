package migration

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// legacyMappingRow 是 migration_records 中一条 #843 映射记录的视图；matchKind/status/reason/
// verified/slug 等保存在 metadata，old_id/new_id 与 #842 账本列完全一致。
type legacyMappingRow struct {
	EntityType    string
	OldID         string
	NewID         string
	MatchKind     string
	Status        string
	Reason        string
	Slug          string
	Verified      bool
	ContentDigest string
	Metadata      map[string]any
	Batch         string
}

var legacyLedgerEntityTypes = []string{
	LegacyEntityModel, LegacyEntityModelAlias, LegacyEntityModelTag,
	LegacyEntityClassification, LegacyEntityTask,
	LegacyEntityModelClaim, LegacyEntityClassificationClaim, LegacyEntityTaskClaim, LegacyEntityTag,
	LegacyEntityPendingClaim,
}

type legacyLedger struct {
	q       *store.Queries
	env     string
	source  string
	batch   string
	records map[string]store.MigrationRecord
}

func legacyRecordKey(entityType, oldID string) string {
	return entityType + "\x00" + oldID
}

func loadLegacyLedger(ctx context.Context, q *store.Queries, env, source, batch string) (*legacyLedger, error) {
	l := &legacyLedger{q: q, env: env, source: source, batch: batch, records: map[string]store.MigrationRecord{}}
	for _, et := range legacyLedgerEntityTypes {
		rows, err := q.ListMigrationRecords(ctx, store.ListMigrationRecordsParams{Env: env, Source: source, EntityType: et})
		if err != nil {
			return nil, fmt.Errorf("读取迁移账本失败(%s): %w", et, err)
		}
		for _, r := range rows {
			l.records[legacyRecordKey(et, r.OldID)] = r
		}
	}
	return l, nil
}

func legacyRecordMeta(raw []byte) map[string]any {
	meta := map[string]any{}
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &meta); err != nil {
			return map[string]any{}
		}
	}
	if meta == nil {
		meta = map[string]any{}
	}
	return meta
}

func legacyMetaString(meta map[string]any, key string) string {
	if v, ok := meta[key].(string); ok {
		return v
	}
	return ""
}

func legacyMetaBool(meta map[string]any, key string) bool {
	if v, ok := meta[key].(bool); ok {
		return v
	}
	return false
}

func legacyCloneMeta(meta map[string]any) map[string]any {
	out := make(map[string]any, len(meta)+5)
	for k, v := range meta {
		out[k] = v
	}
	return out
}

func (l *legacyLedger) mapping(entityType, oldID string) (legacyMappingRow, bool) {
	rec, ok := l.records[legacyRecordKey(entityType, oldID)]
	if !ok {
		return legacyMappingRow{}, false
	}
	meta := legacyRecordMeta(rec.Metadata)
	status := legacyMetaString(meta, "status")
	if status == "" {
		if rec.NewID != "" {
			status = LegacyMappedStatus
		} else {
			status = LegacyPendingStatus
		}
	}
	return legacyMappingRow{
		EntityType: rec.EntityType, OldID: rec.OldID, NewID: rec.NewID,
		MatchKind: legacyMetaString(meta, "matchKind"), Status: status,
		Reason: legacyMetaString(meta, "reason"), Slug: legacyMetaString(meta, "slug"),
		Verified: legacyMetaBool(meta, "verified"), ContentDigest: rec.ContentDigest,
		Metadata: meta, Batch: rec.Batch,
	}, true
}

func (l *legacyLedger) saveMapping(ctx context.Context, m legacyMappingRow) error {
	meta := legacyCloneMeta(m.Metadata)
	meta["matchKind"] = m.MatchKind
	meta["status"] = m.Status
	meta["reason"] = m.Reason
	meta["verified"] = m.Verified
	if m.Slug != "" {
		meta["slug"] = m.Slug
	}
	key := legacyRecordKey(m.EntityType, m.OldID)
	existing, had := l.records[key]
	version := int64(1)
	createdBy := l.batch
	if had {
		if existing.Version > 0 {
			version = existing.Version
		}
		if existing.CreatedByBatch != "" {
			createdBy = existing.CreatedByBatch
		}
		existingMeta := legacyRecordMeta(existing.Metadata)
		if existing.NewID != m.NewID || legacyMetaString(existingMeta, "status") != m.Status {
			version++
		}
	}
	protected := m.Status == LegacyMappedStatus && m.MatchKind != LegacyMatchNew
	params := store.UpsertMigrationRecordParams{
		Env: l.env, Source: l.source, EntityType: m.EntityType, OldID: m.OldID,
		NewID: m.NewID, Version: version, ContentDigest: m.ContentDigest, TargetDigest: "",
		Batch: l.batch, CreatedByBatch: createdBy, State: RecordActive,
		Protected: protected, Metadata: metadataJSON(meta),
	}
	id, err := l.q.UpsertMigrationRecord(ctx, params)
	if err != nil {
		return fmt.Errorf("写入迁移账本失败: %w", err)
	}
	l.records[key] = store.MigrationRecord{
		ID: id, Env: l.env, Source: l.source, EntityType: m.EntityType, OldID: m.OldID,
		NewID: m.NewID, Version: version, ContentDigest: m.ContentDigest, TargetDigest: "",
		Batch: l.batch, CreatedByBatch: createdBy, State: RecordActive,
		Protected: protected, Metadata: params.Metadata,
	}
	return nil
}

func legacyPendingDedupeKey(item LegacyPendingItem) string {
	raw := strings.Join([]string{
		item.ClaimKind, item.EntityType, item.OldID, item.DemoOldID, item.RawValue,
	}, "\x1f")
	return legacyDigestBytes([]byte(raw))
}

func legacyPendingMetadata(item LegacyPendingItem, status string) map[string]any {
	meta := map[string]any{
		"claimKind":  item.ClaimKind,
		"entityType": item.EntityType,
		"oldId":      item.OldID,
		"demoOldId":  item.DemoOldID,
		"rawValue":   item.RawValue,
		"reason":     item.Reason,
		"status":     status,
	}
	if len(item.Details) > 0 {
		meta["details"] = item.Details
	}
	return meta
}

func legacyPendingFromRecord(rec store.MigrationRecord) LegacyPendingItem {
	meta := legacyRecordMeta(rec.Metadata)
	item := LegacyPendingItem{
		ClaimKind: legacyMetaString(meta, "claimKind"), EntityType: legacyMetaString(meta, "entityType"),
		OldID: legacyMetaString(meta, "oldId"), DemoOldID: legacyMetaString(meta, "demoOldId"),
		RawValue: legacyMetaString(meta, "rawValue"), Reason: legacyMetaString(meta, "reason"),
	}
	if details, ok := meta["details"].(map[string]any); ok && len(details) > 0 {
		item.Details = details
	}
	return item
}

// savePendingClaim 把待核项写入 migration_records（entity_type=pending_claim，old_id=去重键摘要）。
// 已人工置为 resolved/dismissed（metadata.status）或记录状态非 active 时返回 false，不重新激活、
// 不覆盖人工结论。
func (l *legacyLedger) savePendingClaim(ctx context.Context, item LegacyPendingItem) (bool, error) {
	key := legacyPendingDedupeKey(item)
	recKey := legacyRecordKey(LegacyEntityPendingClaim, key)
	existing, had := l.records[recKey]
	version := int64(1)
	createdBy := l.batch
	if had {
		if existing.State != RecordActive {
			return false, nil
		}
		meta := legacyRecordMeta(existing.Metadata)
		status := legacyMetaString(meta, "status")
		if status == LegacyClaimResolved || status == LegacyClaimDismissed {
			return false, nil
		}
		if existing.Version > 0 {
			version = existing.Version
		}
		if existing.CreatedByBatch != "" {
			createdBy = existing.CreatedByBatch
		}
	}
	meta := legacyPendingMetadata(item, LegacyClaimPending)
	params := store.UpsertMigrationRecordParams{
		Env: l.env, Source: l.source, EntityType: LegacyEntityPendingClaim, OldID: key,
		NewID: "", Version: version, ContentDigest: legacyDigestJSON(item), TargetDigest: "",
		Batch: l.batch, CreatedByBatch: createdBy, State: RecordActive,
		Protected: false, Metadata: metadataJSON(meta),
	}
	id, err := l.q.UpsertMigrationRecord(ctx, params)
	if err != nil {
		return false, fmt.Errorf("写入待核清单失败: %w", err)
	}
	l.records[recKey] = store.MigrationRecord{
		ID: id, Env: l.env, Source: l.source, EntityType: LegacyEntityPendingClaim, OldID: key,
		NewID: "", Version: version, ContentDigest: params.ContentDigest, Batch: l.batch,
		CreatedByBatch: createdBy, State: RecordActive, Protected: false, Metadata: params.Metadata,
	}
	return true, nil
}

// activePendingItems 返回账本中仍为待核的项（供 import/verify 报告与分项计数使用：仅 active 且非 resolved/dismissed）。
func (l *legacyLedger) activePendingItems() []LegacyPendingItem {
	return l.pendingItems(false)
}

// allPendingClaimItems 返回账本中所有 pending_claim 记录（含人工 resolved/dismissed 与 state=withdrawn 等处置），
// 供 verify 来源覆盖判定使用：来源项存在任何账本待核记录即视为“已交代”。
func (l *legacyLedger) allPendingClaimItems() []LegacyPendingItem {
	return l.pendingItems(true)
}

func (l *legacyLedger) pendingItems(includeDisposed bool) []LegacyPendingItem {
	out := make([]LegacyPendingItem, 0)
	for _, rec := range l.records {
		if rec.EntityType != LegacyEntityPendingClaim {
			continue
		}
		meta := legacyRecordMeta(rec.Metadata)
		status := legacyMetaString(meta, "status")
		if !includeDisposed && (rec.State != RecordActive || status == LegacyClaimResolved || status == LegacyClaimDismissed) {
			continue
		}
		out = append(out, legacyPendingFromRecord(rec))
	}
	return out
}

func (l *legacyLedger) mapped(entityType, oldID string) bool {
	m, ok := l.mapping(entityType, oldID)
	return ok && m.Status == LegacyMappedStatus
}

type legacyPendingIndex struct {
	any   map[string]bool
	exact map[string]bool
}

func legacyPendingKey(kind, entityType, oldID, demoOldID string) string {
	return kind + "\x00" + entityType + "\x00" + oldID + "\x00" + demoOldID
}

func newLegacyPendingIndex(items []LegacyPendingItem) *legacyPendingIndex {
	idx := &legacyPendingIndex{any: map[string]bool{}, exact: map[string]bool{}}
	for _, item := range items {
		key := legacyPendingKey(item.ClaimKind, item.EntityType, item.OldID, item.DemoOldID)
		idx.any[key] = true
		idx.exact[key+"\x00"+item.RawValue] = true
	}
	return idx
}

func (p *legacyPendingIndex) has(kind, entityType, oldID, demoOldID string) bool {
	return p != nil && p.any[legacyPendingKey(kind, entityType, oldID, demoOldID)]
}

func (p *legacyPendingIndex) hasExact(kind, entityType, oldID, demoOldID, rawValue string) bool {
	return p != nil && p.exact[legacyPendingKey(kind, entityType, oldID, demoOldID)+"\x00"+rawValue]
}

func legacyMetaInt64(meta map[string]any, key string) int64 {
	switch v := meta[key].(type) {
	case float64:
		return int64(v)
	case int64:
		return v
	case int:
		return int64(v)
	case string:
		n, _ := strconv.ParseInt(v, 10, 64)
		return n
	}
	return 0
}

func legacyPendingCategory(claimKind string) string {
	switch claimKind {
	case "model", "model_merge":
		return "models"
	case "model_alias":
		return "modelAliases"
	case "model_tag":
		return "modelTags"
	case "model_claim":
		return "modelClaims"
	case "model_hint":
		return "modelHints"
	case "classification", "tag":
		return "classifications"
	case "classification_claim":
		return "classificationClaims"
	case "tag_claim":
		return "tagClaims"
	case "task", "task_merge":
		return "tasks"
	case "task_claim":
		return "taskClaims"
	}
	return ""
}

// legacyApplyPendingCounts 按账本 active pending 统一各分项 pending 计数，保证各项之和等于待核列表长度。

func legacyApplyPendingCounts(c *LegacyCounts, items []LegacyPendingItem) {
	c.Models.Pending, c.ModelAliases.Pending, c.ModelTags.Pending = 0, 0, 0
	c.Classifications.Pending, c.Tasks.Pending = 0, 0
	c.ModelClaims.Pending, c.ClassificationClaims.Pending, c.TaskClaims.Pending = 0, 0, 0
	c.TagClaims.Pending, c.ModelHints.Pending = 0, 0
	for _, item := range items {
		switch legacyPendingCategory(item.ClaimKind) {
		case "models":
			c.Models.Pending++
		case "modelAliases":
			c.ModelAliases.Pending++
		case "modelTags":
			c.ModelTags.Pending++
		case "modelClaims":
			c.ModelClaims.Pending++
		case "modelHints":
			c.ModelHints.Pending++
		case "classifications":
			c.Classifications.Pending++
		case "classificationClaims":
			c.ClassificationClaims.Pending++
		case "tagClaims":
			c.TagClaims.Pending++
		case "tasks":
			c.Tasks.Pending++
		case "taskClaims":
			c.TaskClaims.Pending++
		}
	}
}

type LegacyEntityCounts struct {
	Total          int `json:"total"`
	Succeeded      int `json:"succeeded"`
	Created        int `json:"created"`
	Updated        int `json:"updated"`
	MatchedSite    int `json:"matchedSite"`
	MatchedCatalog int `json:"matchedCatalog"`
	MatchedAlias   int `json:"matchedAlias"`
	Unchanged      int `json:"unchanged"`
	Pending        int `json:"pending"`
	Skipped        int `json:"skipped"`
	Unverified     int `json:"unverified"`
}

type LegacyRelationCounts struct {
	Total     int `json:"total"`
	Succeeded int `json:"succeeded"`
	Applied   int `json:"applied"`
	Updated   int `json:"updated"`
	Unchanged int `json:"unchanged"`
	Pending   int `json:"pending"`
	Skipped   int `json:"skipped"`
}

type LegacyCounts struct {
	Models               LegacyEntityCounts   `json:"models"`
	ModelAliases         LegacyRelationCounts `json:"modelAliases"`
	ModelTags            LegacyEntityCounts   `json:"modelTags"`
	Classifications      LegacyEntityCounts   `json:"classifications"`
	Tasks                LegacyEntityCounts   `json:"tasks"`
	ModelClaims          LegacyRelationCounts `json:"modelClaims"`
	ClassificationClaims LegacyRelationCounts `json:"classificationClaims"`
	TaskClaims           LegacyRelationCounts `json:"taskClaims"`
	TagClaims            LegacyRelationCounts `json:"tagClaims"`
	ModelHints           LegacyRelationCounts `json:"modelHints"`
	SkippedTagKeys       map[string]int       `json:"skippedTagKeys,omitempty"`
	Pending              int                  `json:"pending"`
}

type LegacyPendingItem struct {
	ClaimKind  string         `json:"claimKind"`
	EntityType string         `json:"entityType,omitempty"`
	OldID      string         `json:"oldId,omitempty"`
	DemoOldID  string         `json:"demoOldId,omitempty"`
	RawValue   string         `json:"rawValue,omitempty"`
	Reason     string         `json:"reason"`
	Details    map[string]any `json:"details,omitempty"`
}

type LegacyReport struct {
	Status           string              `json:"status"`
	DryRun           bool                `json:"dryRun,omitempty"`
	Env              string              `json:"env"`
	Source           string              `json:"source"`
	Batch            string              `json:"batch"`
	AllowlistVersion string              `json:"allowlistVersion,omitempty"`
	Counts           LegacyCounts        `json:"counts"`
	Pending          []LegacyPendingItem `json:"pending"`
	PendingByReason  map[string]int      `json:"pendingByReason"`
}

// LegacyModelRow / LegacyModelAliasRow / LegacyDemoModelRow / LegacyTagRow / LegacyDemoTagRow /
// LegacyTaskRow / LegacyDemoTaskRow 与 #841/#868 导出的允许字段对齐，只读取映射所需列。

func legacyNormalize(s string) string {
	return strings.ToLower(strings.TrimSpace(s))
}

func legacyDigestBytes(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func legacyDigestJSON(v any) string {
	raw, err := json.Marshal(v)
	if err != nil {
		return ""
	}
	return legacyDigestBytes(raw)
}

// legacyTitleKey / legacyTitleNorm 与运行时 domain/entity/titlekey.go 保持同口径；
// 单测会直接与 entity.TitleKey / entity.TitleNorm 对比，防止迁移写入的派生键漂移。

func legacyRelationKey(parts ...string) string {
	key := strings.Join(parts, ":")
	if len(key) <= 256 {
		return key
	}
	return "sha256:" + legacyDigestBytes([]byte(key))
}
