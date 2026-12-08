package httpapi

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestFrontendSwitchValidNextAndProdCookie(t *testing.T) {
	router := NewRouter(&stub{}, nil, nil)

	req := httptest.NewRequest(http.MethodGet, "/_frontend/ghost?next="+url.QueryEscape("/demos/hello?tab=1#top"), nil)
	req.Host = "127.0.0.1:8080"
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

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
}

func TestFrontendSwitchRejectsUnsafeNext(t *testing.T) {
	router := NewRouter(&stub{}, nil, nil)

	cases := []struct {
		name string
		raw  string
	}{
		{name: "缺失 next", raw: ""},
		{name: "双斜杠协议相对", raw: "//evil.com"},
		{name: "反斜杠绕过", raw: `/\evil.com`},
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

func TestSanitizeVariantCookieValueCapsLength(t *testing.T) {
	long := strings.Repeat("a", variantCookieValueMaxLength+16)
	if got := sanitizeVariantCookieValue(long); got != strings.Repeat("a", variantCookieValueMaxLength) {
		t.Fatalf("超长 id 必须截断到 %d 字节，收到 %d 字节", variantCookieValueMaxLength, len(got))
	}

	longWithJunk := strings.Repeat(";", 8) + strings.Repeat("b", variantCookieValueMaxLength+16)
	if got := sanitizeVariantCookieValue(longWithJunk); got != strings.Repeat("b", variantCookieValueMaxLength) {
		t.Fatalf("先过滤再截断，期望 %d 个 b，收到 %d 字节", variantCookieValueMaxLength, len(got))
	}
}

func TestFrontendSwitchDevCookieMode(t *testing.T) {
	handler := WithVariantCookieSecure(NewRouter(&stub{}, nil, nil), false)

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
