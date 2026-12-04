package httpapi

import (
	"context"
	"errors"
	"net/http"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/demo"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
)

// 首页精选位（#428 / #504）：
//   - GET  /api/v1/featured       公开只读，返回按 featured_order 排好的已上架精选列表（空池返回 200 + []）；
//   - GET  /api/v1/admin/featured 管理端读取当前精选池（需 demo.featured）；
//   - PUT  /api/v1/admin/featured 管理端整体替换精选池与顺序（需 demo.featured）。

// ListFeaturedDemos 处理 `GET /api/v1/featured`。
func (h *Handler) ListFeaturedDemos(w http.ResponseWriter, r *http.Request) {
	if h.queries == nil {
		unavailable(w, errors.New("database not configured"))
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()

	rows, err := h.queries.ListFeaturedDemos(ctx)
	if err != nil {
		unavailable(w, err)
		return
	}

	ids := make([]int64, 0, len(rows))
	for _, row := range rows {
		ids = append(ids, row.ID)
	}
	classes := h.classificationsByIDs(ctx, ids)

	items := make([]api.PublicFeaturedItem, 0, len(rows))
	for i, row := range rows {
		items = append(items, api.PublicFeaturedItem{
			Channel:       row.Channel,
			FeaturedOrder: i + 1,
			Demo: api.DemoSummary{
				Slug:            row.Slug,
				Title:           textPtr(row.Title),
				CoverUrl:        textPtr(row.CoverUrl),
				CreatedAt:       row.CreatedAt.Time,
				LifecycleState:  api.LifecycleStatePublished,
				MatchedIn:       api.DemoSummaryMatchedInTitle,
				Classifications: classes[row.ID],
			},
		})
	}
	writeJSON(w, http.StatusOK, api.PublicFeaturedList{Items: items})
}

// ListAdminFeatured 处理 `GET /api/v1/admin/featured`。
func (h *Handler) ListAdminFeatured(w http.ResponseWriter, r *http.Request) {
	if h.queries == nil {
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()

	if _, ok := h.requireActorPermission(ctx, w, r, demo.PermFeatured, "没有精选管理权限"); !ok {
		return
	}

	rows, err := h.queries.ListFeaturedDemos(ctx)
	if err != nil {
		unavailable(w, err)
		return
	}

	items := make([]api.AdminFeaturedItem, 0, len(rows))
	for i, row := range rows {
		items = append(items, api.AdminFeaturedItem{
			Slug:          row.Slug,
			Title:         textPtr(row.Title),
			Channel:       row.Channel,
			FeaturedOrder: i + 1,
			CuratedBy:     int64Ptr(row.CuratedBy),
		})
	}
	writeJSON(w, http.StatusOK, api.AdminFeaturedList{Items: items})
}

// ReplaceAdminFeatured 处理 `PUT /api/v1/admin/featured`。
func (h *Handler) ReplaceAdminFeatured(w http.ResponseWriter, r *http.Request) {
	if h.demos == nil || h.queries == nil {
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()

	authActor, ok := h.requireActorPermission(ctx, w, r, demo.PermFeatured, "没有精选管理权限")
	if !ok {
		return
	}
	actor := demoActorOf(authActor)

	var body api.ReplaceFeaturedRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "请求体不是合法的 JSON")
		return
	}
	if body.Slugs == nil {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "缺少 slugs 字段")
		return
	}

	saved, err := h.demos.ReplaceFeatured(ctx, actor, body.Slugs)
	if err != nil {
		h.writeFeaturedError(w, err)
		return
	}

	items := make([]api.AdminFeaturedItem, 0, len(saved))
	for _, entry := range saved {
		items = append(items, api.AdminFeaturedItem{
			Slug:          entry.Slug,
			Title:         entry.Title,
			Channel:       entry.Channel,
			FeaturedOrder: entry.FeaturedOrder,
			CuratedBy:     entry.CuratedBy,
		})
	}
	writeJSON(w, http.StatusOK, api.AdminFeaturedList{Items: items})
}

func (h *Handler) writeFeaturedError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, identity.ErrUnauthorized):
		writeError(w, http.StatusUnauthorized, api.Unauthorized, "请先登录")
	case errors.Is(err, identity.ErrAccountBanned):
		writeError(w, http.StatusForbidden, api.Forbidden, "账号已被封禁")
	case errors.Is(err, errForbidden):
		writeError(w, http.StatusForbidden, api.Forbidden, "没有精选管理权限")
	case errors.Is(err, errNotWired):
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	case errors.Is(err, demo.ErrInvalidInput):
		writeError(w, http.StatusBadRequest, api.InvalidParam, messageOf(err))
	case errors.Is(err, demo.ErrNotFound):
		writeError(w, http.StatusNotFound, api.NotFound, messageOf(err))
	case errors.Is(err, demo.ErrFeaturedNotListed):
		writeError(w, http.StatusUnprocessableEntity, api.InvalidParam, messageOf(err))
	default:
		unavailable(w, err)
	}
}

func int64Ptr(v pgtype.Int8) *int64 {
	if !v.Valid {
		return nil
	}
	val := v.Int64
	return &val
}
