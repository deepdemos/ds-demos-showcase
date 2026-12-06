package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"mime"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

func (h *Handler) ListAdminUsers(w http.ResponseWriter, r *http.Request, params api.ListAdminUsersParams) {
	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()
	w.Header().Set("Cache-Control", "no-store")
	if h.pool == nil {
		h.writeAdminUserError(w, errNotWired)
		return
	}
	if _, err := h.requireAnyPermission(ctx, r, "user.read"); err != nil {
		h.writeAdminUserError(w, err)
		return
	}

	page, pageSize, ok := paginate(w, params.Page, params.PageSize)
	if !ok {
		return
	}
	if int64(page-1) > math.MaxInt64/int64(pageSize) {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "分页参数超出允许范围")
		return
	}
	var search string
	if params.Q != nil {
		search = strings.TrimSpace(*params.Q)
		if !utf8.ValidString(search) || utf8.RuneCountInString(search) > maxSearchLen || strings.ContainsRune(search, 0) {
			writeError(w, http.StatusBadRequest, api.InvalidParam, "搜索词无效或超过 100 字")
			return
		}
	}

	result := api.AdminUserList{Items: []api.AdminUser{}, Page: page, PageSize: pageSize}
	err := pgx.BeginTxFunc(ctx, h.pool, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		q := h.queries.WithTx(tx)
		total, err := q.CountAdminUsers(ctx, search)
		if err != nil {
			return err
		}
		result.Total = total
		offset := int64(page-1) * int64(pageSize)
		if offset >= total {
			return nil
		}
		rows, err := q.ListAdminUsers(ctx, store.ListAdminUsersParams{
			Search: search, RowLimit: int32(pageSize), RowOffset: offset,
		})
		if err != nil {
			return err
		}
		result.Items = make([]api.AdminUser, 0, len(rows))
		for _, row := range rows {
			result.Items = append(result.Items, toAdminUser(store.GetAdminUserRow(row)))
		}
		return nil
	})
	if err != nil {
		h.writeAdminUserError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (h *Handler) SetAdminUserRole(w http.ResponseWriter, r *http.Request, id int64) {
	h.setAdminUser(w, r, id, "user.role")
}

func (h *Handler) SetAdminUserStatus(w http.ResponseWriter, r *http.Request, id int64) {
	h.setAdminUser(w, r, id, "user.status")
}

type adminUserConfirmation struct {
	Confirm json.RawMessage `json:"confirm"`
	Reason  string          `json:"reason"`
}

func (h *Handler) setAdminUser(w http.ResponseWriter, r *http.Request, id int64, permission string) {
	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()
	w.Header().Set("Cache-Control", "no-store")
	actor, err := h.requireAnyPermission(ctx, r, permission)
	if err != nil {
		h.writeAdminUserError(w, err)
		return
	}
	if id < 1 {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "账号 ID 必须为正整数")
		return
	}
	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mediaType != "application/json" {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "请求体必须使用 application/json")
		return
	}

	var confirmation adminUserConfirmation
	var value string
	change := h.identity.SetAdminUserRole
	if permission == "user.role" {
		var body *struct {
			adminUserConfirmation
			Role string `json:"role"`
		}
		if err := decodeJSON(w, r, &body); err != nil || body == nil {
			writeError(w, http.StatusBadRequest, api.InvalidParam, "请求体必须是合法的 JSON 对象")
			return
		}
		confirmation, value = body.adminUserConfirmation, body.Role
	} else {
		var body *struct {
			adminUserConfirmation
			Status string `json:"status"`
		}
		if err := decodeJSON(w, r, &body); err != nil || body == nil {
			writeError(w, http.StatusBadRequest, api.InvalidParam, "请求体必须是合法的 JSON 对象")
			return
		}
		confirmation, value = body.adminUserConfirmation, body.Status
		change = h.identity.SetAdminUserStatus
	}
	if string(confirmation.Confirm) != "true" {
		writeError(w, http.StatusUnprocessableEntity, api.ConfirmRequired, "请先确认账号变更")
		return
	}
	row, err := change(ctx, actor.AccountID, id, value, confirmation.Reason)
	if err != nil {
		h.writeAdminUserError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, toAdminUser(row))
}

func toAdminUser(row store.GetAdminUserRow) api.AdminUser {
	var reason *string
	if row.StatusReason != "" {
		reason = &row.StatusReason
	}
	return api.AdminUser{
		Id: row.ID, Username: row.Username, DisplayName: row.DisplayName,
		Role: row.Role, Status: api.AccountStatus(row.Status), PreviousStatus: textPtr(row.PreviousStatus),
		StatusReason: reason, UpdatedAt: row.UpdatedAt.Time,
	}
}

func (h *Handler) writeAdminUserError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, identity.ErrUnauthorized):
		writeError(w, http.StatusUnauthorized, api.Unauthorized, "请先登录")
	case errors.Is(err, errForbidden):
		writeError(w, http.StatusForbidden, api.Forbidden, "没有账号管理权限")
	case errors.Is(err, identity.ErrAdminUserForbidden), errors.Is(err, identity.ErrAccountRestricted):
		writeError(w, http.StatusForbidden, api.Forbidden, messageOf(err))
	case errors.Is(err, identity.ErrAdminUserNotFound):
		writeError(w, http.StatusNotFound, api.NotFound, messageOf(err))
	case errors.Is(err, identity.ErrAdminUserConflict):
		writeError(w, http.StatusConflict, api.Conflict, messageOf(err))
	case errors.Is(err, identity.ErrInvalidInput), errors.Is(err, identity.ErrUnknownRole):
		writeError(w, http.StatusUnprocessableEntity, api.InvalidParam, messageOf(err))
	case errors.Is(err, errNotWired):
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	default:
		unavailable(w, err)
	}
}
