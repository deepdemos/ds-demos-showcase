package httpapi

import (
	"context"
	"errors"
	"net/http"

	"github.com/jackc/pgx/v5"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

const (
	relatedDefaultLimit = 6
	relatedMaxLimit     = 12
)

// ListRelatedDemos 相关作品（内容信号：共用分类 / 共用模型 / 同一作者）。
//
// 为什么不在 Go 里逐件算：候选集是「全部已上架作品」，逐件查关联就是 N+1。
// 一条语句把 score 算出来，只在需要时才取分类做卡片上的小标签。
func (h *Handler) ListRelatedDemos(w http.ResponseWriter, r *http.Request, slug string, params api.ListRelatedDemosParams) {
	if h.queries == nil {
		unavailable(w, errors.New("database not configured"))
		return
	}

	limit := relatedDefaultLimit
	if params.Limit != nil {
		limit = *params.Limit
	}
	if limit < 1 || limit > relatedMaxLimit {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "limit 超出范围（1 到 12）")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()

	source, err := h.queries.DemoIDForRelated(ctx, slug)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			// 不区分「不存在」与「不可公开访问」：403 会承认这个 slug 存在。
			writeError(w, http.StatusNotFound, api.NotFound, "作品不存在")
			return
		}
		unavailable(w, err)
		return
	}

	rows, err := h.queries.ListRelatedDemos(ctx, store.ListRelatedDemosParams{
		SourceID:         source.ID,
		SourceRevisionID: source.CurrentRevisionID,
		SourceAuthorID:   source.AuthorID.Int64,
		RowLimit:         int32(limit),
	})
	if err != nil {
		unavailable(w, err)
		return
	}

	// 得分 0 的作品也查得出来（SQL 按 score 排序但不过滤），这里丢掉：
	// 契约承诺「没有相关作品时返回空数组」，而不是「返回一批无关的凑数」。
	kept := make([]store.ListRelatedDemosRow, 0, len(rows))
	for _, row := range rows {
		if row.Score > 0 {
			kept = append(kept, row)
		}
	}

	ids := make([]int64, 0, len(kept))
	for _, row := range kept {
		ids = append(ids, row.ID)
	}
	classes := h.classificationsByIDs(ctx, ids)

	items := make([]api.DemoSummary, 0, len(kept))
	for _, row := range kept {
		items = append(items, summaryCard(
			row.Slug,
			strPtrOrNil(row.Title),
			textPtr(row.CoverUrl),
			row.CreatedAt.Time,
			row.ID,
			row.AuthorUsername,
			row.AuthorDisplayName,
			row.DemoType,
			row.RatingAvg, row.RatingCount, row.ViewCount,
			row.Description,
			api.DemoSummaryMatchedInTitle,
			classes[row.ID],
		))
	}

	writeJSON(w, http.StatusOK, api.RelatedList{Items: items})
}
