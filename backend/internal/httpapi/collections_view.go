package httpapi

import (
	"context"
	"log/slog"
	"time"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
)

// collectionView 把一行收藏夹摊成响应体。previewCovers 由调用方经 previewCoversOf 取好传入：
// 响应体的拼装只在这里写一遍，列表 / 详情 / 新建 / 修改四处才不会各填各的。
func collectionView(id int64, name, description string, isDefault bool, visibility string, createdAt, updatedAt time.Time, itemCount int, previewCovers []string) api.Collection {
	return api.Collection{
		Id:          int(id),
		Name:        name,
		Description: description,
		IsDefault:   isDefault,
		Visibility:  api.CollectionVisibility(visibility),
		ItemCount:   itemCount,
		// 空夹也要是 []（契约里「空夹为空数组，不是 null」）：传非 nil 的空切片，
		// 生成的指针包一层后 JSON 里就是 "previewCovers":[]。
		PreviewCovers: &previewCovers,
		CreatedAt:     createdAt,
		UpdatedAt:     updatedAt,
	}
}

// previewCoversOf 一次取一批收藏夹的预览封面，按夹 id 分组。
//
// 一页夹逐个查就是 N+1；这条路径只有一个批量查询（见 collections.sql 的
// ListCollectionPreviewCovers）。读失败只记日志并按空处理：封面是夹卡片的装饰，
// 不该因为它把整个收藏页打成 503——与作品分类（classificationsFor）同一原则。
func (h *Handler) previewCoversOf(ctx context.Context, ids []int64) map[int64][]string {
	out := make(map[int64][]string, len(ids))
	if len(ids) == 0 {
		return out
	}

	ctx, cancel := context.WithTimeout(ctx, queryTimeout)
	defer cancel()
	rows, err := h.queries.ListCollectionPreviewCovers(ctx, ids)
	if err != nil {
		slog.Warn("读收藏夹预览封面失败", "count", len(ids), "err", err)
		return out
	}
	for _, r := range rows {
		out[r.CollectionID] = append(out[r.CollectionID], r.CoverUrl.String)
	}
	// 没有封面的夹也要有 []：调用方直接塞进响应，不需要再判 nil。
	for _, id := range ids {
		if _, ok := out[id]; !ok {
			out[id] = []string{}
		}
	}
	return out
}
