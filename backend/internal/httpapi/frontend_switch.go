// 前端变种切换端点：在首字节之外的唯一写 cookie 入口。
//
// 为什么不在 OpenAPI 契约里：它下发 Set-Cookie + 302 相对重定向到站内 HTML 页面，
// 不返回 JSON（与 /preview、/download 同一类契约外端点）。
// 角色与别名口径以 #687（docs/前端变种设计.md §1、§4、§5）为准：
//   - 正常变种 id：写变种选择 cookie + 302 相对 Location + Cache-Control: no-store，并记切换日志；
//   - 保留字 `default`：不写 cookie，302 相对跳转到 `/_frontend/<当前 default>?next=...` + no-store，
//     让本地 Vite 开发代理或未经过边缘别名的请求也遵循同一口径。
package httpapi

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
)

// 变种 Cookie 的唯一 Go 定义处；与 deploy/variants/cookie.json 由仓库门禁断言一致。
const (
	variantCookieProdName = "__Host-dd_variant"
	variantCookieDevName  = "dd_variant"
	variantCookiePath     = "/"
	variantCookieMaxAge   = 30 * 24 * 60 * 60

	variantDefaultAlias    = "default"
	defaultFallbackVariant = "classic"
)

// FrontendSwitchOptions 描述切换端点的运行期装配参数。
type FrontendSwitchOptions struct {
	Secure         bool
	DefaultVariant string
	Logger         *slog.Logger
	Now            func() time.Time
}

type frontendSwitchOptionsKey struct{}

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

// ParseFrontendDefaultVariant 校验 `/_frontend/default` 别名指向的默认变种 id。
//
// `default` 是保留字（docs/前端变种设计.md §1），绝不能作为默认变种 id，否则会形成自跳转环。
func ParseFrontendDefaultVariant(raw string) (string, error) {
	v := strings.TrimSpace(raw)
	if v == "" {
		return defaultFallbackVariant, nil
	}
	if v == variantDefaultAlias {
		return "", fmt.Errorf(`默认变种 id 不能使用保留字 %q`, variantDefaultAlias)
	}
	if sanitizeVariantCookieValue(v) != v {
		return "", fmt.Errorf(`默认变种 id 含有非法字符：%q`, raw)
	}
	return v, nil
}

// WithFrontendSwitchOptions 在装配层注入切换端点配置（与 WithCSRF 同理），
// 避免修改被几十处测试直接调用的 NewRouter 签名。
func WithFrontendSwitchOptions(next http.Handler, opts FrontendSwitchOptions) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx := context.WithValue(r.Context(), frontendSwitchOptionsKey{}, opts)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func frontendSwitchOptionsFromContext(ctx context.Context) (FrontendSwitchOptions, bool) {
	v, ok := ctx.Value(frontendSwitchOptionsKey{}).(FrontendSwitchOptions)
	return v, ok
}

// FrontendSwitch 托管 `GET /_frontend/{id}?next=<站内相对路径>`。
//
// 对普通 id 只负责写变种选择 cookie 并 302 到站内相对路径（不校验变种是否存在，
// 非法/已下线变种由边缘判定表落回默认版）；对保留字 `default` 不写 cookie，
// 302 到 `/_frontend/<当前 default>?next=...`。
type FrontendSwitch struct {
	defaults FrontendSwitchOptions
}

// NewFrontendSwitch 创建前端变种切换处理器。
func NewFrontendSwitch(secure bool) *FrontendSwitch {
	return &FrontendSwitch{
		defaults: FrontendSwitchOptions{
			Secure:         secure,
			DefaultVariant: defaultFallbackVariant,
		},
	}
}

// ServeHTTP 处理 `GET/HEAD /_frontend/{id}`。
func (f *FrontendSwitch) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "只支持 GET", http.StatusMethodNotAllowed)
		return
	}

	opts := f.defaults
	if override, ok := frontendSwitchOptionsFromContext(r.Context()); ok {
		opts = override
	}
	if opts.DefaultVariant == "" || opts.DefaultVariant == variantDefaultAlias {
		opts.DefaultVariant = defaultFallbackVariant
	}
	logger := opts.Logger
	if logger == nil {
		logger = slog.Default()
	}
	nowFn := opts.Now
	if nowFn == nil {
		nowFn = time.Now
	}

	rawID := chi.URLParam(r, "id")
	target := sanitizeNextPath(r.URL.Query().Get("next"))
	switchedAt := nowFn().UTC().Format(time.RFC3339)
	source := sanitizeLogHeader(r.Referer())

	// `default` 是稳定别名保留字（docs/前端变种设计.md §1、§5）：
	// 生产边缘配置会直接拦下并 302；若请求直达 Go（如本地 Vite 代理），同样 302 到当前 default 且不写 cookie。
	if rawID == variantDefaultAlias {
		aliasLocation := "/_frontend/" + opts.DefaultVariant + "?next=" + url.QueryEscape(target)
		logger.Info(
			"前端变种默认别名跳转",
			"default_variant", opts.DefaultVariant,
			"switched_at", switchedAt,
			"source", source,
			"next", target,
			"method", r.Method,
		)
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Location", aliasLocation)
		w.WriteHeader(http.StatusFound)
		return
	}

	cookieName := variantCookieDevName
	if opts.Secure {
		cookieName = variantCookieProdName
	}

	variantID := sanitizeVariantCookieValue(rawID)

	http.SetCookie(w, &http.Cookie{
		Name:     cookieName,
		Value:    variantID,
		Path:     variantCookiePath,
		MaxAge:   variantCookieMaxAge,
		HttpOnly: true,
		Secure:   opts.Secure,
		SameSite: http.SameSiteLaxMode,
	})
	logger.Info(
		"前端变种切换",
		"variant_id", variantID,
		"switched_at", switchedAt,
		"source", source,
		"next", target,
		"method", r.Method,
	)
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Location", target)
	w.WriteHeader(http.StatusFound)
}

// sanitizeNextPath 只放行站内相对路径：以单个 `/` 开头，禁止 `//`、反斜杠与任何控制字符，
// 其余（含缺失、`http://`、`https://`）一律落回 `/`——这是本端点的开放重定向防线。
func sanitizeNextPath(raw string) string {
	if raw == "" || raw[0] != '/' {
		return "/"
	}
	if len(raw) >= 2 && raw[1] == '/' {
		return "/"
	}
	// WHATWG URL 解析器会忽略 ASCII 制表符与换行（如 `/\t/evil.com` → `//evil.com`），
	// 且浏览器会把反斜杠规范化成斜杠（`/\evil.com`），因此拒绝所有反斜杠与控制字符。
	for i := 0; i < len(raw); i++ {
		if raw[i] == '\\' || raw[i] < 0x20 || raw[i] == 0x7f {
			return "/"
		}
	}
	return raw
}

// sanitizeVariantCookieValue 仅保留 RFC 6265 cookie-octet 字符，防止分号、空格或换行污染 Set-Cookie 头。
// 不校验变种是否存在：未知 id 照常写入 cookie，交由边缘判定表回退默认版。
func sanitizeVariantCookieValue(raw string) string {
	var b strings.Builder
	b.Grow(len(raw))
	for i := 0; i < len(raw); i++ {
		c := raw[i]
		if c == 0x21 || (c >= 0x23 && c <= 0x2b) || (c >= 0x2d && c <= 0x3a) || (c >= 0x3c && c <= 0x5b) || (c >= 0x5d && c <= 0x7e) {
			b.WriteByte(c)
		}
	}
	return b.String()
}

// sanitizeLogHeader 去掉控制字符并限制长度，避免把异常 Referer 原样打进日志。
func sanitizeLogHeader(raw string) string {
	const maxLen = 256
	var b strings.Builder
	for i := 0; i < len(raw) && b.Len() < maxLen; i++ {
		c := raw[i]
		if c >= 0x20 && c != 0x7f {
			b.WriteByte(c)
		}
	}
	return b.String()
}
