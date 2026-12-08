package httpapi

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestFrontendSwitchValidNextAndProdCookie(t *testing.T) {
	var logBuf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logBuf, nil))
	fixedNow := time.Date(2026, 12, 8, 12, 34, 56, 0, time.UTC)

	handler := WithFrontendSwitchOptions(
		NewRouter(&stub{}, nil, nil),
		FrontendSwitchOptions{
			Secure:         true,
			DefaultVariant: "classic",
			Logger:         logger,
			Now:            func() time.Time { return fixedNow },
		},
	)

	req := httptest.NewRequest(http.MethodGet, "/_frontend/ghost?next="+url.QueryEscape("/demos/hello?tab=1#top"), nil)
	req.Host = "127.0.0.1:8080"
	req.Header.Set("Referer", "https://deepdemos.example/demos/hello")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	res := rec.Result()
	defer res.Body.Close()

	if res.StatusCode != http.StatusFound {
		t.Fatalf("期望 302，收到 %d", res.StatusCode)
	}
	loc := res.Header.Get("Location")
	if loc != "/demos/hello?tab=1#top" {
		t.Fatalf("Location 期望相对路径 /demos/hello?tab=1#top，收到 %q", loc)
	}
	if strings.Contains(loc, "127.0.0.1") || strings.Contains(loc, "://") {
		t.Fatalf("Location 不得带协议或内部端口：%q", loc)
	}
	if got := res.Header.Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control 期望 no-store，收到 %q", got)
	}

	cookies := res.Cookies()
	if len(cookies) != 1 {
		t.Fatalf("期望恰好 1 个 Set-Cookie，收到 %d 个", len(cookies))
	}
	c := cookies[0]
	if c.Name != "__Host-dd_variant" {
		t.Fatalf("生产 Cookie 名期望 __Host-dd_variant，收到 %q", c.Name)
	}
	if c.Value != "ghost" {
		t.Fatalf("Cookie 值期望 ghost，收到 %q", c.Value)
	}
	if c.Path != "/" || c.Domain != "" {
		t.Fatalf("__Host- Cookie 必须 Path=/ 且无 Domain，收到 Path=%q Domain=%q", c.Path, c.Domain)
	}
	if !c.Secure || !c.HttpOnly || c.SameSite != http.SameSiteLaxMode {
		t.Fatalf("Cookie 属性不对：Secure=%v HttpOnly=%v SameSite=%v", c.Secure, c.HttpOnly, c.SameSite)
	}
	if c.MaxAge != variantCookieMaxAge {
		t.Fatalf("MaxAge 期望 %d，收到 %d", variantCookieMaxAge, c.MaxAge)
	}

	// 验证服务端按 docs/前端变种设计.md §5 记录了切换（id、时间、来源）。
	var entry map[string]any
	if err := json.Unmarshal(bytes.TrimSpace(logBuf.Bytes()), &entry); err != nil {
		t.Fatalf("期望输出一条结构化切换日志，解析失败：%v (raw=%q)", err, logBuf.String())
	}
	if entry["variant_id"] != "ghost" {
		t.Fatalf("日志 variant_id 期望 ghost，收到 %v", entry["variant_id"])
	}
	if entry["switched_at"] != "2026-12-08T12:34:56Z" {
		t.Fatalf("日志 switched_at 期望 2026-12-08T12:34:56Z，收到 %v", entry["switched_at"])
	}
	if entry["source"] != "https://deepdemos.example/demos/hello" {
		t.Fatalf("日志 source 期望 Referer，收到 %v", entry["source"])
	}
}

func TestFrontendSwitchRejectsUnsafeNext(t *testing.T) {
	router := NewRouter(&stub{}, nil, nil)

	cases := []struct {
		name string
		raw  string
	}{
		{name: "缺失 next", raw: ""},
		{name: "双斜杠协议相对", raw: "//evil.com"},
		{name: "反斜杠开头绕过", raw: `/\evil.com`},
		{name: "路径内含反斜杠", raw: `/demos\evil`},
		{name: "制表符绕过", raw: "/\t/evil.com"},
		{name: "换行注入", raw: "/demos\r\nSet-Cookie: evil=1"},
		{name: "绝对 HTTPS 地址", raw: "https://evil.com/demos"},
		{name: "绝对 HTTP 带端口", raw: "http://127.0.0.1:8080/demos"},
		{name: "javascript 伪协议", raw: "javascript:alert(1)"},
		{name: "无前导斜杠", raw: "demos/hello"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			target := "/_frontend/ghost"
			if tc.raw != "" {
				target += "?next=" + url.QueryEscape(tc.raw)
			}
			req := httptest.NewRequest(http.MethodGet, target, nil)
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, req)

			res := rec.Result()
			defer res.Body.Close()

			if res.StatusCode != http.StatusFound {
				t.Fatalf("期望 302，收到 %d", res.StatusCode)
			}
			if got := res.Header.Get("Location"); got != "/" {
				t.Fatalf("不合法或缺失的 next=%q 必须回落到 /，实际收到 %q", tc.raw, got)
			}
		})
	}
}

func TestFrontendSwitchDefaultAliasDoesNotWriteDefaultCookie(t *testing.T) {
	t.Run("默认指向 classic 且不写 cookie", func(t *testing.T) {
		router := NewRouter(&stub{}, nil, nil)
		req := httptest.NewRequest(http.MethodGet, "/_frontend/default?next="+url.QueryEscape("/demos/alpha"), nil)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)

		res := rec.Result()
		defer res.Body.Close()

		if res.StatusCode != http.StatusFound {
			t.Fatalf("期望 302，收到 %d", res.StatusCode)
		}
		if got := res.Header.Get("Cache-Control"); got != "no-store" {
			t.Fatalf("Cache-Control 期望 no-store，收到 %q", got)
		}
		if got := res.Header.Get("Location"); got != "/_frontend/classic?next=%2Fdemos%2Falpha" {
			t.Fatalf("Location 期望相对别名 /_frontend/classic?next=%%2Fdemos%%2Falpha，收到 %q", got)
		}
		if len(res.Cookies()) != 0 {
			t.Fatalf("保留字 default 别名不得写 Set-Cookie，收到 %+v", res.Cookies())
		}
	})

	t.Run("跟随配置中的 default 角色且仍校验 next", func(t *testing.T) {
		handler := WithFrontendSwitchOptions(
			NewRouter(&stub{}, nil, nil),
			FrontendSwitchOptions{Secure: true, DefaultVariant: "ghost"},
		)
		req := httptest.NewRequest(http.MethodGet, "/_frontend/default?next="+url.QueryEscape("//evil.com"), nil)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)

		res := rec.Result()
		defer res.Body.Close()

		if res.StatusCode != http.StatusFound {
			t.Fatalf("期望 302，收到 %d", res.StatusCode)
		}
		if got := res.Header.Get("Location"); got != "/_frontend/ghost?next=%2F" {
			t.Fatalf("不合法 next 经 default 别名也必须回落到 /，收到 %q", got)
		}
		if len(res.Cookies()) != 0 {
			t.Fatalf("保留字 default 别名不得写 Set-Cookie，收到 %+v", res.Cookies())
		}
	})
}

func TestFrontendSwitchAllowsUnknownVariantID(t *testing.T) {
	router := NewRouter(&stub{}, nil, nil)

	cases := []struct {
		id       string
		expected string
	}{
		{id: "nonexistent", expected: "nonexistent"},
		{id: "INVALID_ID", expected: "INVALID_ID"},
		{id: "ghost%3Bevil=1", expected: "ghost%3Bevil=1"},
	}

	for _, tc := range cases {
		t.Run(tc.id, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/_frontend/"+tc.id+"?next=/demos", nil)
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, req)

			res := rec.Result()
			defer res.Body.Close()

			if res.StatusCode != http.StatusFound {
				t.Fatalf("非法/未知变种 id 不应被 switch 端点拒掉，期望 302，收到 %d", res.StatusCode)
			}
			if got := res.Header.Get("Location"); got != "/demos" {
				t.Fatalf("Location 期望 /demos，收到 %q", got)
			}
			cookies := res.Cookies()
			if len(cookies) != 1 || cookies[0].Value != tc.expected {
				t.Fatalf("期望写入 Cookie=%q，实际收到 %+v", tc.expected, cookies)
			}
		})
	}

	if got := sanitizeVariantCookieValue("ghost; evil=1\r\n"); got != "ghostevil=1" {
		t.Fatalf("控制字符与分号应被剥离，收到 %q", got)
	}
}

func TestFrontendSwitchDevCookieMode(t *testing.T) {
	handler := WithFrontendSwitchOptions(
		NewRouter(&stub{}, nil, nil),
		FrontendSwitchOptions{Secure: false, DefaultVariant: "classic"},
	)

	req := httptest.NewRequest(http.MethodGet, "/_frontend/classic?next=/", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	res := rec.Result()
	defer res.Body.Close()

	if res.StatusCode != http.StatusFound {
		t.Fatalf("期望 302，收到 %d", res.StatusCode)
	}
	cookies := res.Cookies()
	if len(cookies) != 1 {
		t.Fatalf("期望 1 个 Cookie，收到 %d", len(cookies))
	}
	c := cookies[0]
	if c.Name != "dd_variant" {
		t.Fatalf("本地模式 Cookie 名期望 dd_variant，收到 %q", c.Name)
	}
	if c.Secure {
		t.Fatal("本地模式 Cookie 不应带 Secure 属性")
	}
	if !c.HttpOnly || c.SameSite != http.SameSiteLaxMode || c.Path != "/" {
		t.Fatalf("本地模式 Cookie 属性不对：%+v", c)
	}
}

func TestFrontendSwitchRejectsNonGetMethod(t *testing.T) {
	router := NewRouter(&stub{}, nil, nil)

	req := httptest.NewRequest(http.MethodPost, "/_frontend/ghost?next=/demos", nil)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST /_frontend/{id} 期望 405，收到 %d", rec.Code)
	}
	if len(rec.Result().Cookies()) != 0 {
		t.Fatal("被拒绝的非 GET 请求不得下发 Set-Cookie")
	}
}

func TestParseVariantCookieSecure(t *testing.T) {
	for _, raw := range []string{"", "1", "true", "TRUE", " true "} {
		got, err := ParseVariantCookieSecure(raw)
		if err != nil || !got {
			t.Fatalf("ParseVariantCookieSecure(%q) 期望 (true, nil)，收到 (%v, %v)", raw, got, err)
		}
	}
	for _, raw := range []string{"0", "false", "FALSE", " false "} {
		got, err := ParseVariantCookieSecure(raw)
		if err != nil || got {
			t.Fatalf("ParseVariantCookieSecure(%q) 期望 (false, nil)，收到 (%v, %v)", raw, got, err)
		}
	}
	if _, err := ParseVariantCookieSecure("maybe"); err == nil {
		t.Fatal("非法值 maybe 应返回错误而不是静默降级")
	}
}

func TestParseFrontendDefaultVariant(t *testing.T) {
	if got, err := ParseFrontendDefaultVariant(""); err != nil || got != "classic" {
		t.Fatalf("空串期望退回 classic，收到 (%q, %v)", got, err)
	}
	if got, err := ParseFrontendDefaultVariant("ghost"); err != nil || got != "ghost" {
		t.Fatalf("合法变种 id 期望原样返回，收到 (%q, %v)", got, err)
	}
	if _, err := ParseFrontendDefaultVariant("default"); err == nil {
		t.Fatal("保留字 default 必须被拒绝")
	}
	if _, err := ParseFrontendDefaultVariant("bad;id"); err == nil {
		t.Fatal("含非法 cookie 字符的 id 必须被拒绝")
	}
}
