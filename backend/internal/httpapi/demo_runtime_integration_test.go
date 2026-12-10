package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/demo"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

func TestIntegrationDemoRuntime(t *testing.T) {
	pool := integrationPool(t)
	ctx := context.Background()
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	const slug, other = "it-runtime-public", "it-runtime-unlisted"
	const sub, session = "ITRUNTIMEACCOUNT000000001A", "it-runtime-session"
	mkAccount(t, pool, sub, session, "it-runtime", "user")
	t.Cleanup(func() {
		exec("DELETE FROM web_sessions WHERE id = $1", session)
		exec("DELETE FROM users WHERE sub = $1", sub)
		exec("DELETE FROM accounts WHERE sub = $1", sub)
	})
	mkPlainPublished(t, pool, slug)
	mkPlainPublished(t, pool, other)
	exec("UPDATE demo_channels SET visibility = 'unlisted' WHERE demo_id = (SELECT id FROM demos WHERE slug = $1)", other)
	exec("INSERT INTO demos (slug, title, description) VALUES ('it-runtime-draft', '草稿', '草稿')")
	t.Cleanup(func() { exec("DELETE FROM demos WHERE slug = 'it-runtime-draft'") })

	runtime, err := demo.NewRuntime(pool, []byte(strings.Repeat("k", 32)))
	if err != nil {
		t.Fatal(err)
	}
	h := New(pool, store.New(pool), integrationIdentity(t, pool), nil, nil).WithDemoRuntime(runtime)
	router := NewRouter(h, nil, nil)
	const base = "/api/v1/demo-runtime/"
	request := func(handler http.Handler, method, path, cookie, bearer, origin string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "https://deepdemos.top"+base+path, nil)
		if cookie != "" {
			r.AddCookie(&http.Cookie{Name: sessionCookie, Value: cookie})
		}
		if bearer != "" {
			r.Header.Set("Authorization", "Bearer "+bearer)
		}
		if origin != "" {
			r.Header.Set("Origin", origin)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w
	}
	checkError := func(w *httptest.ResponseRecorder, status int, code api.ErrorCode) {
		t.Helper()
		var body api.Error
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || w.Code != status || body.Code != code {
			t.Fatalf("got %d %s, want %d %s", w.Code, w.Body.String(), status, code)
		}
	}
	issue := func(slug string) api.DemoRuntimeToken {
		t.Helper()
		w := request(router, http.MethodPost, slug+"/token", session, "", "https://deepdemos.top")
		var body api.DemoRuntimeToken
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || w.Code != http.StatusOK ||
			body.Token == nil || body.ExpiresAt == nil || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("签发响应无效: %d %s", w.Code, w.Body.String())
		}
		return body
	}
	anonymous := request(router, http.MethodPost, slug+"/token", "", "", "")
	if anonymous.Code != http.StatusOK || strings.TrimSpace(anonymous.Body.String()) != `{"expiresAt":null,"token":null}` {
		t.Fatalf("游客响应: %d %s", anonymous.Code, anonymous.Body.String())
	}
	checkError(request(router, http.MethodPost, slug+"/token", session, "", "null"), http.StatusForbidden, api.Forbidden)
	checkError(request(router, http.MethodPost, "it-runtime-draft/token", session, "", ""), http.StatusNotFound, api.NotFound)
	checkError(request(router, http.MethodPost, slug+"/token", session, "", ""), http.StatusForbidden, api.CapabilityNotGranted)
	checkError(request(router, http.MethodGet, slug+"/identity", session, "", ""), http.StatusUnauthorized, api.MissingToken)
	checkError(request(router, http.MethodGet, slug+"/identity", "", "invalid", ""), http.StatusUnauthorized, api.MissingToken)

	grant := func(slug, capability string) {
		exec("INSERT INTO demo_grants (demo_id, capability) SELECT id, $2 FROM demos WHERE slug = $1", slug, capability)
	}
	grant(slug, demo.RuntimeIdentityRead)
	grant(other, demo.RuntimeIdentityRead)
	issue(other)
	token := issue(slug)
	now := time.Now()
	claims, err := runtime.Verify(*token.Token, slug, demo.RuntimeIdentityRead, now)
	if err != nil || claims.Subject != sub || claims.Audience != "demo:"+slug ||
		claims.ExpiresAt != *token.ExpiresAt || claims.ExpiresAt-claims.IssuedAt != 3600 {
		t.Fatalf("签发 claims 不匹配: %+v %v", claims, err)
	}

	// 暂停不切断会话（#498），但运行时不为它签发令牌：与游客同一种空令牌响应。
	// 封禁同此，两者都以账号状态为闸，不依赖能力声明。
	for _, status := range []string{"suspended", "banned"} {
		// ck_accounts_previous_status：suspended 要求 previous_status = 'active'，banned 要求非空。
		exec("UPDATE accounts SET status = $2, previous_status = 'active' WHERE sub = $1", sub, status)
		w := request(router, http.MethodPost, slug+"/token", session, "", "")
		if w.Code != http.StatusOK || strings.TrimSpace(w.Body.String()) != `{"expiresAt":null,"token":null}` {
			t.Fatalf("%s 账号签发响应: %d %s", status, w.Code, w.Body.String())
		}
	}
	exec("UPDATE accounts SET status = 'active', previous_status = NULL WHERE sub = $1", sub)
	identityPath := slug + "/identity?sub=ignored"
	w := request(router, http.MethodGet, identityPath, "", *token.Token, "")
	var public map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &public); err != nil || w.Code != http.StatusOK ||
		len(public) != 4 || public["username"] != "it-runtime" || public["sub"] != sub ||
		public["displayName"] != "it-runtime" || public["avatarUrl"] != nil {
		t.Fatalf("公开身份响应: %d %s", w.Code, w.Body.String())
	}
	checkError(request(router, http.MethodGet, other+"/identity", "", *token.Token, ""), http.StatusForbidden, api.WrongAudience)
	missingCapability := h.requireDemoRuntime(slug, "leaderboard.read", http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		t.Error("未授权请求到达业务端点")
	}))
	checkError(request(missingCapability, http.MethodGet, identityPath, "", *token.Token, ""), http.StatusForbidden, api.CapabilityNotGranted)
	// 两条声明同时存在时也必须拒签，不能丢掉尚未实现的声明后签发。
	grant(slug, "net.proxy")
	checkError(request(router, http.MethodPost, slug+"/token", session, "", ""), http.StatusForbidden, api.CapabilityNotGranted)
	exec("DELETE FROM demo_grants WHERE demo_id = $1 AND capability = 'net.proxy'", claims.DemoID)

	exec(`UPDATE demo_capabilities SET quota_default = '{"per_minute": 1}' WHERE key = 'identity.read'`)
	t.Cleanup(func() { exec(`UPDATE demo_capabilities SET quota_default = '{}' WHERE key = 'identity.read'`) })
	limited := issue(slug)
	limitedClaims, err := runtime.Verify(*limited.Token, slug, demo.RuntimeIdentityRead, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	// 固定并发调用的时间，避免用例跨窗口；并占满下个窗口，确保 HTTP 断言也不受分钟边界影响。
	windowTime := time.Now()
	results := make(chan error, 8)
	for range cap(results) {
		go func() { results <- runtime.Consume(ctx, limitedClaims, demo.RuntimeIdentityRead, windowTime) }()
	}
	successes := 0
	for range cap(results) {
		var quota *demo.RuntimeQuotaExceeded
		switch err := <-results; {
		case err == nil:
			successes++
		case !errors.As(err, &quota) || quota.Kind != "minute" || quota.Limit != 1:
			t.Errorf("并发配额调用: %v", err)
		}
	}
	if successes != 1 {
		t.Fatalf("配额为 1，共放行 %d 次", successes)
	}
	exec(`INSERT INTO demo_usage (demo_id, capability, window_kind, window_start, count)
	VALUES ($1, 'identity.read', 'minute', $2, 1) ON CONFLICT DO NOTHING`,
		claims.DemoID, windowTime.UTC().Truncate(time.Minute).Add(time.Minute))
	w = request(router, http.MethodGet, identityPath, "", *limited.Token, "")
	checkError(w, http.StatusTooManyRequests, api.QuotaExceeded)
	if w.Header().Get("Retry-After") == "" || !strings.Contains(w.Body.String(), "每分钟最多调用 1 次") {
		t.Fatalf("响应缺少配额及窗口信息: %s", w.Body.String())
	}

	exec("UPDATE demo_grants SET revoked_at = now() WHERE demo_id = $1", claims.DemoID)
	checkError(request(router, http.MethodPost, slug+"/token", session, "", ""), http.StatusForbidden, api.CapabilityNotGranted)
	if w := request(router, http.MethodGet, identityPath, "", *token.Token, ""); w.Code != http.StatusOK {
		t.Fatalf("撤销前签发的令牌提前失效: %d %s", w.Code, w.Body.String())
	}
	exec("UPDATE demo_channels SET visibility = 'hidden' WHERE demo_id = $1", claims.DemoID)
	checkError(request(router, http.MethodGet, identityPath, "", *token.Token, ""), http.StatusNotFound, api.NotFound)
}
