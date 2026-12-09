package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// 审计日志读取（#429 / 治理域 §8.4）。
//
// 这是只读端点：查询审计本身**不写审计行**（GOV-018）。权限只有 `audit.read`，
// 当前只绑给 admin；moderator 不读审计，因为 before 快照可能含隐私字段。

const (
	auditPageSizeDefault = 50
	auditPageSizeMax     = 100
	// 行偏移以 int32 交给 Postgres；超过它就溢成负数，PG 报「OFFSET must not be negative」，
	// 客户端看到的却是 503 —— 那是入参问题，该按 400 挡在 Go 侧。
	auditMaxRowOffset = 1<<31 - 1
)

// ListAdminAudit 对应 GET /api/v1/admin/audit。
func (h *Handler) ListAdminAudit(w http.ResponseWriter, r *http.Request, params api.ListAdminAuditParams) {
	if h.queries == nil || h.identity == nil {
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()

	if _, err := h.requirePermission(ctx, r, "audit.read"); err != nil {
		h.writePermissionError(w, err, "audit.read")
		return
	}

	page := 1
	if params.Page != nil {
		page = *params.Page
	}
	pageSize := auditPageSizeDefault
	if params.PageSize != nil {
		pageSize = *params.PageSize
	}
	if page < 1 || pageSize < 1 || pageSize > auditPageSizeMax {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "page 必须 ≥ 1，pageSize 必须在 1–100")
		return
	}
	if page-1 > auditMaxRowOffset/pageSize {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "page 超出范围")
		return
	}
	if params.EntityId != nil && *params.EntityId < 1 {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "entityId 必须 ≥ 1")
		return
	}
	if params.ActorId != nil && *params.ActorId < 1 {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "actorId 必须 ≥ 1")
		return
	}
	if params.From != nil && params.To != nil && params.From.After(*params.To) {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "from 不能晚于 to")
		return
	}
	if params.Reason != nil && len([]rune(strings.TrimSpace(*params.Reason))) > 500 {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "reason 关键词最多 500 个字符")
		return
	}

	filter := store.CountAdminAuditParams{
		EntityType: auditOptionalText(params.EntityType),
		EntityID:   auditOptionalInt8(params.EntityId),
		Action:     auditOptionalText(params.Action),
		ActorID:    auditOptionalInt8(params.ActorId),
		Reason:     auditOptionalText(params.Reason),
	}
	if params.BatchId != nil {
		filter.BatchID = pgtype.UUID{Bytes: *params.BatchId, Valid: true}
	}
	if params.From != nil {
		filter.FromTime = pgtype.Timestamptz{Time: *params.From, Valid: true}
	}
	if params.To != nil {
		filter.ToTime = pgtype.Timestamptz{Time: *params.To, Valid: true}
	}

	total, err := h.queries.CountAdminAudit(ctx, filter)
	if err != nil {
		unavailable(w, err)
		return
	}
	rows, err := h.queries.ListAdminAudit(ctx, store.ListAdminAuditParams{
		EntityType: filter.EntityType,
		EntityID:   filter.EntityID,
		Action:     filter.Action,
		ActorID:    filter.ActorID,
		BatchID:    filter.BatchID,
		FromTime:   filter.FromTime,
		ToTime:     filter.ToTime,
		Reason:     filter.Reason,
		RowOffset:  int32((page - 1) * pageSize),
		RowLimit:   int32(pageSize),
	})
	if err != nil {
		unavailable(w, err)
		return
	}
	actions, err := h.queries.ListAuditActionCatalog(ctx)
	if err != nil {
		unavailable(w, err)
		return
	}
	entityTypes, err := h.queries.ListAuditEntityTypeCatalog(ctx)
	if err != nil {
		unavailable(w, err)
		return
	}

	items := make([]api.AuditLogItem, 0, len(rows))
	for _, row := range rows {
		item := api.AuditLogItem{
			Id:         row.ID,
			ActorType:  api.AuditLogItemActorType(row.ActorType),
			ActorRole:  row.ActorRole,
			ActorName:  row.ActorName,
			Action:     row.Action,
			EntityType: row.EntityType,
			EntityId:   row.EntityID,
			Reason:     row.Reason,
			CreatedAt:  row.CreatedAt.Time,
		}
		if row.ActorID.Valid {
			id := row.ActorID.Int64
			item.ActorId = &id
		}
		if row.BatchID.Valid {
			id := row.BatchID.Bytes
			uuid := apiAuditUUID(id)
			item.BatchId = &uuid
		}
		if row.RequestID.Valid {
			id := row.RequestID.String
			item.RequestId = &id
		}
		item.Before = auditSnapshot(row.Before)
		item.After = auditSnapshot(row.After)
		items = append(items, item)
	}

	actionItems := make([]api.AuditActionOption, 0, len(actions))
	for _, row := range actions {
		actionItems = append(actionItems, api.AuditActionOption{
			Key: row.Key, Description: row.Description, IsActive: row.IsActive,
		})
	}
	entityItems := make([]api.AuditEntityTypeOption, 0, len(entityTypes))
	for _, row := range entityTypes {
		option := api.AuditEntityTypeOption{
			Key: row.Key, Description: row.Description, IsActive: row.IsActive,
		}
		if row.RouteTemplate.Valid {
			route := row.RouteTemplate.String
			option.RouteTemplate = &route
		}
		entityItems = append(entityItems, option)
	}

	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, api.AuditLogList{
		Items:       items,
		Total:       int(total),
		Page:        page,
		PageSize:    pageSize,
		Actions:     actionItems,
		EntityTypes: entityItems,
	})
}

func apiAuditUUID(bytes [16]byte) openapi_types.UUID {
	return openapi_types.UUID(bytes)
}

func auditOptionalText(value *string) pgtype.Text {
	if value == nil {
		return pgtype.Text{}
	}
	text := strings.TrimSpace(*value)
	if text == "" {
		return pgtype.Text{}
	}
	return pgtype.Text{String: text, Valid: true}
}

func auditOptionalInt8(value *int64) pgtype.Int8 {
	if value == nil {
		return pgtype.Int8{}
	}
	return pgtype.Int8{Int64: *value, Valid: true}
}

func auditSnapshot(raw []byte) *map[string]interface{} {
	if len(raw) == 0 || string(raw) == "null" {
		return nil
	}
	// UseNumber 保真 64 位整数：默认解码成 float64 会把超过 2^53-1 的 id 悄悄截断，
	// 而快照正是拿来追溯「改了哪个 id」的。
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	var snapshot map[string]interface{}
	if err := decoder.Decode(&snapshot); err != nil {
		slog.Warn("审计快照不是合法 JSON 对象，按空值返回", "err", err)
		return nil
	}
	if snapshot == nil {
		return nil
	}
	return &snapshot
}
