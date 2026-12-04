package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
	"github.com/jackc/pgx/v5/pgconn"
)

func (h *Handler) GetMyPreferences(w http.ResponseWriter, r *http.Request) {
	if h.queries == nil {
		unavailable(w, errors.New("database not configured"))
		return
	}
	account, ctx, cancel, ok := h.requireAccount(w, r)
	if !ok {
		return
	}
	defer cancel()

	rows, err := h.queries.ListUserPreferences(ctx, account.ID)
	if err != nil {
		unavailable(w, err)
		return
	}
	values := make(map[string]json.RawMessage, len(rows))
	for _, row := range rows {
		values[row.Key] = row.Value
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, values)
}

func (h *Handler) UpdateMyPreferences(w http.ResponseWriter, r *http.Request) {
	if h.queries == nil {
		unavailable(w, errors.New("database not configured"))
		return
	}
	account, ctx, cancel, ok := h.requireAccount(w, r)
	if !ok {
		return
	}
	defer cancel()

	var values map[string]json.RawMessage
	if err := decodeJSON(w, r, &values); err != nil || values == nil {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "请求体必须是合法的 JSON 对象")
		return
	}
	if h.savePreferences(w, ctx, account.ID, values) {
		w.WriteHeader(http.StatusNoContent)
	}
}

func (h *Handler) savePreferences(w http.ResponseWriter, ctx context.Context, accountID int64, values map[string]json.RawMessage) bool {
	if len(values) == 0 {
		writeError(w, http.StatusUnprocessableEntity, api.InvalidParam, "至少提供一项要修改的偏好")
		return false
	}
	payload, err := json.Marshal(values)
	if err != nil {
		unavailable(w, err)
		return false
	}
	updated, err := h.queries.UpdateUserPreferences(ctx, store.UpdateUserPreferencesParams{
		AccountID:   accountID,
		Preferences: payload,
	})
	var pgErr *pgconn.PgError
	if err == nil && updated == 0 || errors.As(err, &pgErr) && strings.HasPrefix(pgErr.Code, "22") {
		writeError(w, http.StatusUnprocessableEntity, api.InvalidParam, "有偏好键不可写、值类型不符或超出范围")
		return false
	}
	if err != nil {
		unavailable(w, err)
		return false
	}
	return true
}
