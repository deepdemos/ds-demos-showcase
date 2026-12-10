// 前端变种切换端点：在首字节之外的唯一写 cookie 入口。
//
// 为什么不在 OpenAPI 契约里：它下发 Set-Cookie + 302 重定向到站内 HTML 页面，
// 不返回 JSON（与 /preview、/download 同一类契约外端点）。
package httpapi

import (
	"context"
	"fmt"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
)

// 变种 Cookie 的唯一 Go 定义处；与 deploy/variants/cookie.json 由仓库门禁断言一致。
const (
	variantCookieProdName = "__Host-dd_variant"
	variantCookieDevName  = "dd_variant"
	variantCookiePath     = "/"
	variantCookieMaxAge   = 30 * 24 * 60 * 60
	// 与 deploy/variants/cookie.json 的 valueMaxLength 由 check-variants-cookie 门禁断言。
	variantCookieValueMaxLength = 64
)

type variantCookieSecureKey struct{}

// ParseVariantCookieSecure 解析 VARIANT_COOKIE_SECURE 环境变量。
//
// 空串按 true 处理（安全优先，防止生产漏配时降级为明文 cookie）；
// 拼错的字面值报错而不是静默降级。
func ParseVariantCookieSecure(raw string) (bool, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", "1", "true":
		return true, nil
	case "0", "false":
		return false, nil
	default:
		return true, fmt.Errorf(`VARIANT_COOKIE_SECURE 只能是 true / false / 1 / 0，收到的是 %q`, raw)
	}
}

// WithVariantCookieSecure 为路由树注入变种 Cookie 的安全模式开关。
// 放在装配层（与 WithCSRF 同理），避免修改被几十处测试直接调用的 NewRouter 签名。
func WithVariantCookieSecure(next http.Handler, secure bool) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx := context.WithValue(r.Context(), variantCookieSecureKey{}, secure)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func variantCookieSecureFromContext(ctx context.Context) (bool, bool) {
	v, ok := ctx.Value(variantCookieSecureKey{}).(bool)
	return v, ok
}

// FrontendSwitch 托管 `GET /_frontend/{id}?next=<站内相对路径>`。
//
// 只负责写变种选择 cookie 并 302 到站内相对路径；不校验变种 id 是否存在，
// 非法/已下线变种由边缘判定表落回默认版。
type FrontendSwitch struct {
	secure bool
}

// NewFrontendSwitch 创建前端变种切换处理器。
func NewFrontendSwitch(secure bool) *FrontendSwitch {
	return &FrontendSwitch{secure: secure}
}

// ServeHTTP 处理 `GET/HEAD /_frontend/{id}`。
func (f *FrontendSwitch) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "只支持 GET", http.StatusMethodNotAllowed)
		return
	}

	secure := f.secure
	if override, ok := variantCookieSecureFromContext(r.Context()); ok {
		secure = override
	}

	cookieName := variantCookieDevName
	if secure {
		cookieName = variantCookieProdName
	}

	variantID := sanitizeVariantCookieValue(chi.URLParam(r, "id"))
	target := sanitizeNextPath(r.URL.Query().Get("next"))

	http.SetCookie(w, &http.Cookie{
		Name:     cookieName,
		Value:    variantID,
		Path:     variantCookiePath,
		MaxAge:   variantCookieMaxAge,
		HttpOnly: true,
		Secure:   secure,
		SameSite: http.SameSiteLaxMode,
	})
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Location", target)
	w.WriteHeader(http.StatusFound)
}

// sanitizeNextPath 只放行站内相对路径（以 `/` 开头且第二字符不是 `/` 或 `\`，
// 且不含控制字符），其余一律落回 `/`——这是本端点的开放重定向防线。
func sanitizeNextPath(raw string) string {
	if raw == "" || raw[0] != '/' {
		return "/"
	}
	if len(raw) >= 2 && (raw[1] == '/' || raw[1] == '\\') {
		return "/"
	}
	// WHATWG URL 解析器会忽略 ASCII 制表符与换行（如 `/\t/evil.com` → `//evil.com`），
	// 因此拒绝任何控制字符以防绕过。
	for i := 0; i < len(raw); i++ {
		if raw[i] < 0x20 || raw[i] == 0x7f {
			return "/"
		}
	}
	return raw
}

// sanitizeVariantCookieValue 仅保留 RFC 6265 cookie-octet 字符并截断到 valueMaxLength，
// 防止分号、空格或换行污染 Set-Cookie 头，也防止超长 id 撑大请求头。
// 不校验变种是否存在：未知 id 照常写入 cookie，交由边缘判定表回退默认版。
func sanitizeVariantCookieValue(raw string) string {
	var b strings.Builder
	b.Grow(min(len(raw), variantCookieValueMaxLength))
	for i := 0; i < len(raw); i++ {
		if b.Len() >= variantCookieValueMaxLength {
			break
		}
		c := raw[i]
		if c == 0x21 || (c >= 0x23 && c <= 0x2b) || (c >= 0x2d && c <= 0x3a) || (c >= 0x3c && c <= 0x5b) || (c >= 0x5d && c <= 0x7e) {
			b.WriteByte(c)
		}
	}
	return b.String()
}
