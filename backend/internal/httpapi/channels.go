package httpapi

import (
	"context"
	"errors"
	"log/slog"
	"net/http"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/demo"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
	"github.com/jackc/pgx/v5"
)

// 渠道上架 / 撤下：给已经对外发布的作品追加或移除一个渠道。
//
// 权限用 `demo.curate`（#508 统一）。渠道行回答的是「这件作品在这个渠道里露不露」，
// 那是**策展**动作；`demo.publish` 只管状态跃迁（`draft`/`archived` → `published`）。
// 这三个端点原来用 `demo.publish`，与标准对象 §EN-1、治理域 §4.3 两处文档相反，
// 而 `demo.curate` 当时全仓没有使用者 —— 改用它是把文档与代码收口，不是新授权：
// 加渠道本身仍要求内容已审核、作品已有对外版本。

// AddDemoChannel 给作品追加一个渠道，或改某个渠道的可见性。
func (h *Handler) AddDemoChannel(w http.ResponseWriter, r *http.Request, slug string) {
	authActor, ok := h.requireActorPermission(r.Context(), w, r, demo.PermCurate, "没有渠道策展权限")
	if !ok {
		return
	}
	actor := demoActorOf(authActor)

	// 与本仓其它写端点一致：请求体在 handler 里解，生成出来的接口不带 body 参数
	// （见 api/oapi-codegen-server.yaml，契约仍然完整描述请求体）。
	var body api.DemoChannelRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, api.InvalidParam, err.Error())
		return
	}

	res, err := h.demos.AddChannel(r.Context(), actor, demo.ChannelInput{
		Slug:       slug,
		Channel:    body.Channel,
		Visibility: string(body.Visibility),
		Lang:       langPtrOf(body.Lang),
	})
	if err != nil {
		writeChannelError(w, r, err)
		return
	}

	status := http.StatusCreated
	if !res.Created {
		// 200 = 这个渠道本来就有，这次改的是可见性。调用方据此能区分「加了」与「改了」。
		status = http.StatusOK
	}
	writeJSON(w, status, api.DemoChannelResult{
		Slug:       res.Slug,
		Channel:    res.Channel,
		Visibility: api.DemoChannelResultVisibility(res.Visibility),
		Lang:       api.DemoChannelResultLang(res.Lang),
		Created:    res.Created,
	})
}

// RemoveDemoChannel 从某个渠道撤下，作品可以仍有别的渠道。
func (h *Handler) RemoveDemoChannel(w http.ResponseWriter, r *http.Request, slug string, channel string) {
	authActor, ok := h.requireActorPermission(r.Context(), w, r, demo.PermCurate, "没有渠道策展权限")
	if !ok {
		return
	}
	actor := demoActorOf(authActor)
	if err := h.demos.RemoveChannel(r.Context(), actor, slug, channel); err != nil {
		writeChannelError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// writeChannelError 把领域错误翻成状态码。409 的三种情况都给不同的原话：
// 「还没对外过」「内容没通过审核」「这是最后一个渠道」——同一个码，三种下一步。
func writeChannelError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, demo.ErrInvalidInput),
		errors.Is(err, demo.ErrInvalidVisibility),
		errors.Is(err, demo.ErrInvalidChannel):
		writeError(w, http.StatusBadRequest, api.InvalidParam, err.Error())
	case errors.Is(err, demo.ErrNotFound), errors.Is(err, demo.ErrChannelNotFound):
		writeError(w, http.StatusNotFound, api.NotFound, err.Error())
	case errors.Is(err, demo.ErrChannelNotPublished),
		errors.Is(err, demo.ErrNotApproved),
		errors.Is(err, demo.ErrLastChannel):
		writeError(w, http.StatusConflict, api.Conflict, err.Error())
	default:
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
}

// 可选语言指针拆开。空 = 交给领域层填默认值：默认值是领域规则，不是传输层的事。
func langPtrOf(v *api.DemoChannelRequestLang) string {
	if v == nil {
		return ""
	}
	return string(*v)
}

// ListAdminChannels 返回渠道主数据（`channels` 表全部行，含已停用）。
//
// 与 ListDemoChannels 的分工：这里回答「有哪些渠道、哪些还能选」，发布面板与
// 渠道面板的可选项都从这里读；ListDemoChannels 回答「这件作品已发布到哪些渠道」。
// 写死 deep/astra 会在后台新增或停用渠道后与主数据脱节。
//
// 权限取 `demo.curate` 或 `demo.publish` 任一：渠道面板归前者，发布面板归后者
// （moderator 只有 demo.publish，不能因为读主数据把它挡在发布之外）。读到列表
// 不等于能写：发布与上架仍走服务端的 activeChannel 校验。
func (h *Handler) ListAdminChannels(w http.ResponseWriter, r *http.Request) {
	if h.queries == nil || h.identity == nil {
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()

	if _, err := h.requireAnyPermission(ctx, r, demo.PermCurate, demo.PermPublish); err != nil {
		switch {
		case errors.Is(err, identity.ErrUnauthorized):
			writeError(w, http.StatusUnauthorized, api.Unauthorized, "请先登录")
		case errors.Is(err, identity.ErrAccountBanned):
			writeError(w, http.StatusForbidden, api.Forbidden, messageOf(err))
		case errors.Is(err, identity.ErrForbidden):
			writeError(w, http.StatusForbidden, api.Forbidden, "没有渠道策展或发布权限")
		case errors.Is(err, errNotWired):
			writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		default:
			slog.Error("读渠道主数据鉴权失败", "err", err)
			writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		}
		return
	}

	rows, err := h.queries.ListChannels(ctx)
	if err != nil {
		slog.Error("读渠道主数据失败", "err", err)
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		return
	}

	items := make([]api.ChannelMaster, 0, len(rows))
	for _, row := range rows {
		items = append(items, api.ChannelMaster{
			Code:   row.Code,
			Name:   row.Name,
			Status: api.ChannelMasterStatus(row.Status),
		})
	}
	writeJSON(w, http.StatusOK, api.ChannelMasterList{Items: items})
}

// ListDemoChannels 返回作品挂在哪些渠道上（管理端读）。
//
// 不塞进详情：详情是公开读的出口，字段面讲的是「读者看到的这一件作品」，
// 渠道是运营视角。混在一起要么让公开字段变胖，要么要按角色裁剪同一份 schema。
func (h *Handler) ListDemoChannels(w http.ResponseWriter, r *http.Request, slug string) {
	if _, ok := h.requireActorPermission(r.Context(), w, r, demo.PermCurate, "没有渠道策展权限"); !ok {
		return
	}

	rows, err := h.queries.ListDemoChannelsForSlug(r.Context(), slug)
	if err != nil {
		slog.Error("读渠道列表失败", "err", err)
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		return
	}

	// 作品不存在与「没有渠道」必须分开：前者 404，后者是空数组。
	// 列表查询在没有渠道时也返回 0 行，所以先单独确认作品存在。
	if len(rows) == 0 {
		if _, err := h.queries.GetDemoForChannel(r.Context(), slug); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				writeError(w, http.StatusNotFound, api.NotFound, "作品不存在")
				return
			}
			slog.Error("读作品状态失败", "err", err)
			writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
			return
		}
	}

	items := make([]api.DemoChannel, 0, len(rows))
	for _, row := range rows {
		items = append(items, api.DemoChannel{
			Channel:    row.Channel,
			Visibility: api.DemoChannelVisibility(row.Visibility),
			Lang:       api.DemoChannelLang(row.Lang),
		})
	}
	writeJSON(w, http.StatusOK, api.DemoChannelList{Items: items})
}
