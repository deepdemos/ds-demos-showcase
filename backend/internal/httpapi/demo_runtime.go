package httpapi

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/demo"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
)

func (h *Handler) WithDemoRuntime(runtime *demo.Runtime) *Handler {
	h.demoRuntime = runtime
	return h
}

var demoRuntimeOrigin http.CrossOriginProtection

func (h *Handler) PostDemoRuntimeToken(w http.ResponseWriter, r *http.Request, slug string) {
	w.Header().Set("Cache-Control", "no-store")
	// 签发材料来自主站会话，令牌端点始终拦跨源调用。
	if err := demoRuntimeOrigin.Check(r); err != nil {
		writeError(w, http.StatusForbidden, api.Forbidden, "此请求必须由宿主页发起")
		return
	}
	session := readSessionCookie(r)
	if session == "" {
		writeJSON(w, http.StatusOK, api.DemoRuntimeToken{})
		return
	}
	if h.identity == nil {
		writeDemoRuntimeUnavailable(w)
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()
	account, err := h.identity.Me(ctx, session)
	if errors.Is(err, identity.ErrUnauthorized) || errors.Is(err, identity.ErrAccountBanned) ||
		(err == nil && account.Status != "active") {
		writeJSON(w, http.StatusOK, api.DemoRuntimeToken{})
		return
	}
	if err != nil {
		unavailable(w, err)
		return
	}
	if h.demoRuntime == nil {
		writeDemoRuntimeUnavailable(w)
		return
	}
	token, expiresAt, err := h.demoRuntime.Issue(ctx, slug, account.Sub, time.Now())
	if err != nil {
		writeDemoRuntimeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, api.DemoRuntimeToken{Token: &token, ExpiresAt: &expiresAt})
}

func (h *Handler) GetDemoRuntimeIdentity(w http.ResponseWriter, r *http.Request, slug string) {
	h.requireDemoRuntime(slug, demo.RuntimeIdentityRead, http.HandlerFunc(h.demoRuntimeIdentity)).ServeHTTP(w, r)
}

type demoRuntimeSubjectKey struct{}

type demoRuntimeSubject struct {
	sub    string
	demoID int64
}

func (h *Handler) requireDemoRuntime(slug, capability string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		headers := r.Header.Values("Authorization")
		if len(headers) != 1 {
			writeDemoRuntimeError(w, demo.ErrRuntimeToken)
			return
		}
		scheme, token, ok := strings.Cut(headers[0], " ")
		if !ok || !strings.EqualFold(scheme, "Bearer") || strings.TrimSpace(token) == "" {
			writeDemoRuntimeError(w, demo.ErrRuntimeToken)
			return
		}
		if h.demoRuntime == nil {
			writeDemoRuntimeUnavailable(w)
			return
		}
		now := time.Now()
		claims, err := h.demoRuntime.Verify(strings.TrimSpace(token), slug, capability, now)
		if err != nil {
			writeDemoRuntimeError(w, err)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
		defer cancel()
		id, err := h.demoRuntime.VisibleDemo(ctx, slug)
		if err != nil {
			writeDemoRuntimeError(w, err)
			return
		}
		if id != claims.DemoID {
			writeDemoRuntimeError(w, demo.ErrRuntimeAudience)
			return
		}
		if err := h.demoRuntime.Consume(ctx, claims, capability, now); err != nil {
			writeDemoRuntimeError(w, err)
			return
		}
		ctx = context.WithValue(ctx, demoRuntimeSubjectKey{}, demoRuntimeSubject{sub: claims.Subject, demoID: id})
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func (h *Handler) demoRuntimeIdentity(w http.ResponseWriter, r *http.Request) {
	subject, ok := r.Context().Value(demoRuntimeSubjectKey{}).(demoRuntimeSubject)
	if !ok {
		writeDemoRuntimeError(w, demo.ErrRuntimeToken)
		return
	}
	profile, err := h.queries.GetDemoRuntimeIdentity(r.Context(), subject.sub)
	if errors.Is(err, pgx.ErrNoRows) {
		writeDemoRuntimeError(w, demo.ErrRuntimeToken)
		return
	}
	if err != nil {
		unavailable(w, err)
		return
	}
	result := api.DemoRuntimeIdentity{Sub: subject.sub, Username: profile.Username, DisplayName: profile.DisplayName}
	if profile.AvatarUrl.Valid {
		result.AvatarUrl = &profile.AvatarUrl.String
	}
	writeJSON(w, http.StatusOK, result)
}

func writeDemoRuntimeError(w http.ResponseWriter, err error) {
	var quota *demo.RuntimeQuotaExceeded
	switch {
	case errors.Is(err, demo.ErrRuntimeToken):
		w.Header().Set("WWW-Authenticate", "Bearer")
		writeError(w, http.StatusUnauthorized, api.MissingToken, "需要有效的作品运行令牌")
	case errors.Is(err, demo.ErrRuntimeAudience):
		writeError(w, http.StatusForbidden, api.WrongAudience, "此令牌不适用于该作品")
	case errors.Is(err, demo.ErrRuntimeGrant):
		writeError(w, http.StatusForbidden, api.CapabilityNotGranted, "作品未获授所需能力")
	case errors.Is(err, demo.ErrRuntimeUnsupported):
		writeError(w, http.StatusForbidden, api.CapabilityNotGranted, "作品声明了尚未实现的能力")
	case errors.Is(err, demo.ErrRuntimeDemo):
		writeError(w, http.StatusNotFound, api.NotFound, "作品不存在或无法访问")
	case errors.As(err, &quota):
		seconds := max(1, int(math.Ceil(time.Until(quota.End).Seconds())))
		w.Header().Set("Retry-After", strconv.Itoa(seconds))
		window := "分钟"
		if quota.Kind == "day" {
			window = "日（UTC）"
		}
		writeError(w, http.StatusTooManyRequests, api.QuotaExceeded,
			fmt.Sprintf("每%s最多调用 %d 次，本窗口于 %s 结束", window, quota.Limit, quota.End.Format(time.RFC3339)))
	default:
		unavailable(w, err)
	}
}

func writeDemoRuntimeUnavailable(w http.ResponseWriter) {
	writeError(w, http.StatusServiceUnavailable, api.Unavailable, "作品运行令牌服务不可用")
}
