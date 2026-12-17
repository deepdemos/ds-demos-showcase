package httpapi

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strconv"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/demo"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
)

// 版本历史与回滚的传输层。
//
// # 为什么列表不是公开端点
//
// 版本列表里有「哪些版本还没过审」这类只有作者和审核员该知道的信息。
// 公开作品页不需要它——访客看到的永远是 published_revision_id 指向的那一版。

// ListDemoRevisions 处理 `GET /api/v1/demos/{slug}/revisions`。
func (h *Handler) ListDemoRevisions(w http.ResponseWriter, r *http.Request, slug string) {
	if h.queries == nil || h.demos == nil {
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂不可用")
		return
	}
	actor, ctx, cancel, ok := h.requireActor(w, r)
	if !ok {
		return
	}
	defer cancel()

	allowed, err := h.maySeeRevisions(ctx, slug, actor)
	if err != nil {
		slog.Error("revisions: 判可读权限失败", "slug", slug, "err", err)
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		return
	}
	if !allowed {
		// 与编辑同口径：不承认 slug 存在。审核员看得到别人的，作者看得到自己的。
		writeError(w, http.StatusNotFound, api.NotFound, "作品不存在")
		return
	}

	revisions, err := h.demos.ListRevisions(ctx, slug)
	if err != nil {
		h.writeDemoError(w, err)
		return
	}

	items := make([]api.DemoRevision, 0, len(revisions))
	for _, rev := range revisions {
		items = append(items, api.DemoRevision{
			DownloadOnly: &rev.DownloadOnly,
			RevNo:        rev.RevNo,
			Title:        rev.Title,
			DemoType:     rev.DemoType,
			Source:       api.DemoRevisionSource(rev.Source),
			FileCount:    int(rev.FileCount),
			TotalBytes:   rev.TotalBytes,
			CreatedAt:    rev.CreatedAt,
			Deleted:      rev.Deleted,
			Erased:       rev.Erased,
			IsCurrent:    rev.IsCurrent,
			IsPublished:  rev.IsPublished,
		})
	}
	writeJSON(w, http.StatusOK, api.RevisionList{Items: items})
}

// RestoreDemoRevision 处理 `POST /api/v1/demos/{slug}/revisions/{revNo}/restore`。
func (h *Handler) RestoreDemoRevision(w http.ResponseWriter, r *http.Request, slug string, revNo int) {
	if h.demos == nil {
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂不可用")
		return
	}
	actor, _, cancel, ok := h.requireActor(w, r)
	if !ok {
		return
	}
	// 鉴权用完就把短超时释放掉：恢复是写事务（要复刻上一版的清单与文件引用），
	// 5 秒的 queryTimeout 会把「版本大」截成一次假的 503。写路径跟着 r.Context() 走，
	// 客户端断开或服务关闭时它自己会取消。
	cancel()

	res, err := h.demos.Restore(r.Context(), slug, revNo, actor.UserID)
	if err != nil {
		h.writeDemoError(w, err)
		return
	}

	writeJSON(w, http.StatusOK, api.RestoreResult{
		Slug:              res.Slug,
		RestoredFromRevNo: res.RestoredFromNo,
		RevisionNo:        res.NewRevNo,
		ModerationState:   api.RestoreResultModerationState(res.ModerationState),
	})
}

// maySeeRevisions 先确认作品存在，再按作者或审核读取权限放行。
// 保持两段式与「先查归属」的时序，权限段改由 Authorizer.Check 执行。
//
// 返回 error 只表示后端故障；作品真的不存在是 (false, nil)，那才是 404。
func (h *Handler) maySeeRevisions(ctx context.Context, slug string, actor identity.Actor) (bool, error) {
	row, err := h.queries.GetDemoBySlug(ctx, slug)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return false, nil
		}
		return false, err
	}
	if row.AuthorSub != "" && row.AuthorSub == actor.Sub {
		return true, nil
	}
	return hasStaffDemoReadPerm(ctx, h.authz, actor.Sub)
}

// errRevisionNoInvalid 是路径参数解析失败时的哨兵，不进领域包。
var errRevisionNoInvalid = errors.New("httpapi: 版本号不是正整数")

// parseRevNo 解析路径里的版本号。chi 的 `{revNo}` 只会匹配到下一个 `/` 之前，
// 所以 `abc` 会原样进来，必须自己挡——不挡的话 strconv 的 0 值会让它去查「第 0 版」。
func parseRevNo(raw string) (int, error) {
	n, err := strconv.Atoi(raw)
	if err != nil || n < 1 {
		return 0, errRevisionNoInvalid
	}
	return n, nil
}

// revNoParam 从 chi 的路由上下文里取版本号，解析失败直接写 400。
func revNoParam(w http.ResponseWriter, r *http.Request) (int, bool) {
	n, err := parseRevNo(chi.URLParam(r, "revNo"))
	if err != nil {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "版本号必须是从 1 开始的正整数")
		return 0, false
	}
	return n, true
}

// 编译期确认接口签名与生成物一致：契约一改这里就会红，而不是等到路由注册时才崩。
var _ = demo.ErrRevisionNotFound
