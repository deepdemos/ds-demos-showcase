package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"math/big"
	"net/http"
	"reflect"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/demo"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// 站点参数管理（#430 / SET-001 ~ SET-005）：
//   - GET /api/v1/admin/settings：只要求登录，返回 setting_keys LEFT JOIN site_settings 合并结果；
//   - PUT /api/v1/admin/settings：需要 setting.write，部分更新，整批单事务，每个实际变更落审计。

// ListAdminSettings 处理 `GET /api/v1/admin/settings`。
func (h *Handler) ListAdminSettings(w http.ResponseWriter, r *http.Request) {
	if h.queries == nil || h.identity == nil {
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()

	// SET-005：读站点参数只要求登录，不校验 setting.write。
	if _, err := h.identity.Me(ctx, readSessionCookie(r)); err != nil {
		h.writeAdminSettingsError(w, err)
		return
	}

	rows, err := h.queries.ListActiveSiteSettings(ctx)
	if err != nil {
		unavailable(w, err)
		return
	}

	items, err := mapSiteSettingItems(rows)
	if err != nil {
		unavailable(w, err)
		return
	}

	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, api.AdminSettingsList{Items: items})
}

// UpdateAdminSettings 处理 `PUT /api/v1/admin/settings`。
func (h *Handler) UpdateAdminSettings(w http.ResponseWriter, r *http.Request) {
	if h.queries == nil || h.pool == nil || h.identity == nil {
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()

	actor, err := h.requireAnyPermission(ctx, r, "setting.write")
	if err != nil {
		h.writeAdminSettingsError(w, err)
		return
	}

	var values map[string]json.RawMessage
	if err := decodeJSON(w, r, &values); err != nil || values == nil {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "请求体必须是合法的 JSON 对象")
		return
	}
	if len(values) == 0 {
		writeError(w, http.StatusUnprocessableEntity, api.InvalidParam, "至少提供一个要修改的设置项")
		return
	}

	keys := make([]string, 0, len(values))
	for k := range values {
		keys = append(keys, k)
	}
	slices.Sort(keys)

	tx, err := h.pool.Begin(ctx)
	if err != nil {
		unavailable(w, err)
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()

	txq := h.queries.WithTx(tx)
	for _, key := range keys {
		meta, err := txq.GetSiteSettingForUpdate(ctx, key)
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusUnprocessableEntity, api.InvalidParam, "包含未登记的设置项："+key)
			return
		}
		if err != nil {
			unavailable(w, err)
			return
		}
		if !meta.IsActive {
			writeError(w, http.StatusUnprocessableEntity, api.InvalidParam, "设置项已停用："+key)
			return
		}

		raw := values[key]
		newVal, ok := validateSettingValue(meta.ValueType, raw)
		if !ok {
			writeError(w, http.StatusUnprocessableEntity, api.InvalidParam, "设置项值类型不匹配："+key)
			return
		}
		if err := demo.ValidateUploadSettingValue(key, raw); err != nil {
			writeError(w, http.StatusUnprocessableEntity, api.InvalidParam, err.Error())
			return
		}
		if err := identity.ValidateLoginRateSettingValue(key, raw, meta.DefaultValue); err != nil {
			writeError(w, http.StatusUnprocessableEntity, api.InvalidParam, err.Error())
			return
		}
		if key == "notify.retention_days" && !validRetentionDaysLiteral(raw) {
			writeError(w, http.StatusUnprocessableEntity, api.InvalidParam, "notify.retention_days 必须是 1 到 36500 的整数")
			return
		}

		var oldVal any
		if err := json.Unmarshal(meta.CurrentValue, &oldVal); err != nil {
			unavailable(w, err)
			return
		}
		if settingValueUnchanged(meta.ValueType, meta.CurrentValue, raw, oldVal, newVal) {
			// 设置域设计 §5.3：值没变的键不写审计。
			continue
		}

		settingID, err := txq.UpsertSiteSetting(ctx, store.UpsertSiteSettingParams{
			Key:       key,
			ValueType: meta.ValueType,
			Value:     raw,
			UpdatedBy: pgtype.Int8{Int64: actor.AccountID, Valid: true},
		})
		if err != nil {
			unavailable(w, err)
			return
		}

		beforeSnap, err := json.Marshal(map[string]any{"key": key, "value": oldVal})
		if err != nil {
			unavailable(w, err)
			return
		}
		afterSnap, err := json.Marshal(map[string]any{"key": key, "value": newVal})
		if err != nil {
			unavailable(w, err)
			return
		}

		if err := txq.InsertAuditLog(ctx, store.InsertAuditLogParams{
			ActorID:    pgtype.Int8{Int64: actor.AccountID, Valid: true},
			ActorRole:  actor.Role,
			Action:     "update",
			EntityType: "setting",
			EntityID:   settingID,
			Before:     beforeSnap,
			After:      afterSnap,
			Reason:     "",
		}); err != nil {
			unavailable(w, err)
			return
		}
	}

	rows, err := txq.ListActiveSiteSettings(ctx)
	if err != nil {
		unavailable(w, err)
		return
	}
	items, err := mapSiteSettingItems(rows)
	if err != nil {
		unavailable(w, err)
		return
	}

	if err := tx.Commit(ctx); err != nil {
		unavailable(w, err)
		return
	}

	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, api.AdminSettingsList{Items: items})
}

func (h *Handler) writeAdminSettingsError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, identity.ErrUnauthorized):
		writeError(w, http.StatusUnauthorized, api.Unauthorized, "请先登录")
	case errors.Is(err, identity.ErrAccountBanned):
		writeError(w, http.StatusForbidden, api.Forbidden, messageOf(err))
	case errors.Is(err, errForbidden):
		writeError(w, http.StatusForbidden, api.Forbidden, "没有站点参数修改权限")
	case errors.Is(err, errNotWired):
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	default:
		unavailable(w, err)
	}
}

func mapSiteSettingItems(rows []store.ListActiveSiteSettingsRow) ([]api.SiteSettingItem, error) {
	items := make([]api.SiteSettingItem, 0, len(rows))
	for _, row := range rows {
		var val any
		if err := json.Unmarshal(row.Value, &val); err != nil {
			return nil, err
		}
		var defVal any
		if err := json.Unmarshal(row.DefaultValue, &defVal); err != nil {
			return nil, err
		}
		var updatedAt *time.Time
		if row.UpdatedAt.Valid {
			t := row.UpdatedAt.Time
			updatedAt = &t
		}
		items = append(items, api.SiteSettingItem{
			Id:           int64Ptr(row.SettingID),
			Key:          row.Key,
			ValueType:    api.SiteSettingValueType(row.ValueType),
			Description:  row.Description,
			Value:        val,
			DefaultValue: defVal,
			IsOverridden: row.SettingID.Valid,
			UpdatedAt:    updatedAt,
		})
	}
	return items, nil
}

// settingValueUnchanged 判断本次提交的值与当前生效值是否相同。
// number 类型按原始 JSON 数字字面量做精确比较（big.Rat），不能用 float64 解码结果：
// json.Unmarshal 会把 180.0000000000000001 舍入成 180，与提交的 180 相等而跳过写入，
// 数据库继续保留历史非法小数，读取侧回退默认 90 天并可能提前清理通知（#796）。
func settingValueUnchanged(valueType string, currentRaw, nextRaw []byte, oldVal, newVal any) bool {
	if valueType == "number" {
		oldRat, oldOK := new(big.Rat).SetString(string(bytes.TrimSpace(currentRaw)))
		newRat, newOK := new(big.Rat).SetString(string(bytes.TrimSpace(nextRaw)))
		if oldOK && newOK {
			return oldRat.Cmp(newRat) == 0
		}
	}
	return reflect.DeepEqual(oldVal, newVal)
}

// validateSettingValue 按 setting_keys.value_type 校验原始 JSON 值类型，与 15-settings.sql 的 CHECK 同口径。
func validateSettingValue(valueType string, raw json.RawMessage) (any, bool) {
	if len(raw) == 0 {
		return nil, false
	}
	var val any
	if err := json.Unmarshal(raw, &val); err != nil || val == nil {
		return nil, false
	}
	switch valueType {
	case "boolean":
		_, ok := val.(bool)
		return val, ok
	case "number":
		_, ok := val.(float64)
		return val, ok
	case "string":
		_, ok := val.(string)
		return val, ok
	case "json":
		switch val.(type) {
		case map[string]any, []any:
			return val, true
		default:
			return nil, false
		}
	default:
		return nil, false
	}
}

// validRetentionDaysLiteral 按原始 JSON 数字字面量精确校验 notify.retention_days：
// 必须是 1..notificationRetentionDaysMax 的整数。不能用 float64 舍入后的结果判断——
// json.Unmarshal 会把 1.00000000000000001 舍入成 1，但落库的是原始 JSON 文本，
// 读取侧按精确 numeric 会把它当小数，写入与读取口径就会不一致。
func validRetentionDaysLiteral(raw json.RawMessage) bool {
	literal := string(bytes.TrimSpace(raw))
	if literal == "" {
		return false
	}
	rat, ok := new(big.Rat).SetString(literal)
	if !ok || !rat.IsInt() || !rat.Num().IsInt64() {
		return false
	}
	days := rat.Num().Int64()
	return days >= 1 && days <= notificationRetentionDaysMax
}
