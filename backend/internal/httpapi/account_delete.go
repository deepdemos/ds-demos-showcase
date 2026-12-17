package httpapi

import (
	"context"
	"errors"
	"log/slog"
	"net/http"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
)

// DeleteMe 实现 POST /api/v1/me/delete。
//
// 错误映射单独写在这里，不复用 writeIdentityError：那个函数把 ErrUnauthorized
// 说成「邮箱或密码不对」，那是登录接口的文案；注销接口没登录时只需要一句
// 「未登录或会话已失效」。另外 422 的 confirm_required 只有危险动作用得到。
func (h *Handler) DeleteMe(w http.ResponseWriter, r *http.Request) {
	if h.identity == nil {
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		return
	}

	// 会话判断放在解析请求体之前：匿名请求不管 body 是空还是坏 JSON 都只该是 401。
	// 反过来先解码，就会用 400 把「这一步先校验 JSON」这件事泄露给未登录的调用方。
	sessionID := readSessionCookie(r)
	if sessionID == "" {
		writeError(w, http.StatusUnauthorized, api.Unauthorized, "未登录或会话已失效")
		return
	}

	var body api.DeleteMeJSONRequestBody
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "请求体不是合法的 JSON")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()

	err := h.identity.DeleteAccount(ctx, sessionID, string(body.Confirm))
	switch {
	case err == nil:
		// 服务端的会话行已删，浏览器手里那枚 cookie 也得当场作废：不清的话，
		// 之后的每个请求都带着一个永远 401 的凭据，前端也没法据此判断「已经退干净」。
		clearSessionCookie(w)
		writeJSON(w, http.StatusOK, api.MeDeletionResult{Status: api.Deleted})
	case errors.Is(err, identity.ErrConfirmRequired):
		writeError(w, http.StatusUnprocessableEntity, api.ConfirmRequired, messageOf(err))
	case errors.Is(err, identity.ErrUnauthorized):
		writeError(w, http.StatusUnauthorized, api.Unauthorized, "未登录或会话已失效")
	case errors.Is(err, identity.ErrAccountBanned):
		// IDN-017：封禁意味着处置尚未结束，自助注销不能把处置对象从视野里抹掉。
		writeError(w, http.StatusForbidden, api.Forbidden, "账号已被封禁，请先联系管理员")
	case errors.Is(err, identity.ErrCannotSelfDelete):
		writeError(w, http.StatusForbidden, api.Forbidden, messageOf(err))
	default:
		slog.Error("self account deletion failed", "err", err) // 原文可能带 SQL 或连接串，只进日志
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
}
