package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

func TestValidateSettingValue(t *testing.T) {
	cases := []struct {
		name      string
		valueType string
		raw       string
		wantOK    bool
	}{
		{"boolean true", "boolean", `true`, true},
		{"boolean string rejected", "boolean", `"true"`, false},
		{"number int", "number", `200`, true},
		{"number float", "number", `12.5`, true},
		{"number string rejected", "number", `"200"`, false},
		{"number null rejected", "number", `null`, false},
		{"string ok", "string", `"hello"`, true},
		{"string number rejected", "string", `123`, false},
		{"json object ok", "json", `{"a":1}`, true},
		{"json array ok", "json", `[1,2]`, true},
		{"json primitive rejected", "json", `"text"`, false},
		{"json null rejected", "json", `null`, false},
		{"unknown type rejected", "unknown", `true`, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, ok := validateSettingValue(tc.valueType, json.RawMessage(tc.raw))
			if ok != tc.wantOK {
				t.Fatalf("validateSettingValue(%q, %s) = %v, want %v", tc.valueType, tc.raw, ok, tc.wantOK)
			}
		})
	}
}

func TestAdminSettingsUnwiredReturns503(t *testing.T) {
	h := newTestHandler(nil, nil, nil)

	rec := httptest.NewRecorder()
	h.ListAdminSettings(rec, httptest.NewRequest(http.MethodGet, "/api/v1/admin/settings", nil))
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("GET unwired: expected 503, got %d", rec.Code)
	}

	rec = httptest.NewRecorder()
	h.UpdateAdminSettings(rec, httptest.NewRequest(http.MethodPut, "/api/v1/admin/settings", strings.NewReader(`{"demo.auto_approve":true}`)))
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("PUT unwired: expected 503, got %d", rec.Code)
	}
}

func TestIntegrationAdminSettingsPermissionsAndAudit(t *testing.T) {
	pool := integrationPool(t)
	ctx := context.Background()
	for _, q := range []string{
		"DELETE FROM audit_log",
		"DELETE FROM site_settings",
		"DELETE FROM demo_stats",
		"DELETE FROM demo_channels",
		"DELETE FROM demo_revisions",
		"DELETE FROM demos",
		"DELETE FROM web_sessions",
		"DELETE FROM users",
		"DELETE FROM accounts",
	} {
		if _, err := pool.Exec(ctx, q); err != nil {
			t.Fatalf("%s failed: %v", q, err)
		}
	}

	h := New(pool, store.New(pool), integrationIdentity(t, pool), nil, nil).WithPool(pool)

	// 未登录访问 GET / PUT 均返回 401。
	rec := httptest.NewRecorder()
	h.ListAdminSettings(rec, httptest.NewRequest(http.MethodGet, "/api/v1/admin/settings", nil))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("anon GET: expected 401, got %d", rec.Code)
	}
	rec = httptest.NewRecorder()
	h.UpdateAdminSettings(rec, httptest.NewRequest(http.MethodPut, "/api/v1/admin/settings", strings.NewReader(`{"demo.auto_approve":true}`)))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("anon PUT: expected 401, got %d", rec.Code)
	}

	// 注册普通用户与管理员。
	registerAndLogin := func(email, username string, admin bool) *http.Cookie {
		regRec := httptest.NewRecorder()
		regReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/register", strings.NewReader(
			`{"email":"`+email+`","password":"correct-horse-battery","username":"`+username+`","displayName":"`+username+`"}`,
		))
		regReq.Header.Set("Content-Type", "application/json")
		h.PostAuthRegister(regRec, regReq)
		if regRec.Code != http.StatusCreated {
			t.Fatalf("register %s: expected 201, got %d (%s)", username, regRec.Code, regRec.Body.String())
		}
		verifyEmailForTest(t, pool, h, email)
		if admin {
			if _, err := pool.Exec(ctx, `UPDATE accounts SET role='admin' WHERE id IN (SELECT account_id FROM profiles WHERE lower(username)=$1)`, username); err != nil {
				t.Fatalf("grant admin: %v", err)
			}
		}
		loginRec := httptest.NewRecorder()
		loginReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", strings.NewReader(
			`{"identifier":"`+username+`","password":"correct-horse-battery"}`,
		))
		loginReq.Header.Set("Content-Type", "application/json")
		h.PostAuthLogin(loginRec, loginReq)
		if loginRec.Code != http.StatusOK || len(loginRec.Result().Cookies()) != 1 {
			t.Fatalf("login %s: expected 200 with cookie, got %d", username, loginRec.Code)
		}
		return loginRec.Result().Cookies()[0]
	}

	userCookie := registerAndLogin("set-user@example.com", "set-user", false)
	adminCookie := registerAndLogin("set-admin@example.com", "set-admin", true)

	// SET-005：普通登录用户 GET 200、PUT 403。
	getReq := httptest.NewRequest(http.MethodGet, "/api/v1/admin/settings", nil)
	getReq.AddCookie(userCookie)
	rec = httptest.NewRecorder()
	h.ListAdminSettings(rec, getReq)
	if rec.Code != http.StatusOK {
		t.Fatalf("user GET: expected 200, got %d (%s)", rec.Code, rec.Body.String())
	}
	var list api.AdminSettingsList
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatalf("decode GET list: %v", err)
	}
	if len(list.Items) < 2 {
		t.Fatalf("expected seeded site settings, got %d", len(list.Items))
	}

	putUserReq := httptest.NewRequest(http.MethodPut, "/api/v1/admin/settings", strings.NewReader(`{"demo.auto_approve":true}`))
	putUserReq.AddCookie(userCookie)
	rec = httptest.NewRecorder()
	h.UpdateAdminSettings(rec, putUserReq)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("user PUT: expected 403, got %d", rec.Code)
	}

	// 空对象 / 未知键 / 类型不匹配 / 上传上限非法值（非正数、非整数、溢出）均返回 422。
	for _, body := range []string{
		`{}`,
		`{"no.such_key":true}`,
		`{"demo.auto_approve":"yes"}`,
		`{"demo.upload_package_mib":0}`,
		`{"demo.upload_package_mib":-5}`,
		`{"demo.upload_package_mib":12.5}`,
		`{"demo.upload_package_mib":1.0000000000000000001}`,
		`{"demo.upload_package_mib":1e30}`,
		`{"demo.upload_extracted_mib":0}`,
		`{"demo.upload_extracted_mib":0.99999999999999999}`,
		`{"demo.upload_extracted_mib":99999999999999999999}`,
	} {
		badReq := httptest.NewRequest(http.MethodPut, "/api/v1/admin/settings", strings.NewReader(body))
		badReq.AddCookie(adminCookie)
		rec = httptest.NewRecorder()
		h.UpdateAdminSettings(rec, badReq)
		if rec.Code != http.StatusUnprocessableEntity {
			t.Fatalf("PUT %s: expected 422, got %d (%s)", body, rec.Code, rec.Body.String())
		}
	}
	var badRows int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM site_settings WHERE key IN ('demo.upload_package_mib','demo.upload_extracted_mib')`).Scan(&badRows); err != nil {
		t.Fatalf("count invalid setting rows: %v", err)
	}
	if badRows != 0 {
		t.Fatalf("非法上传上限不应写入 site_settings，实际 %d 行", badRows)
	}

	// SET-002：先改 A，再只改 B，事后 A 仍是第一次的值；SET-003：每次修改落一条审计。
	putAdmin := func(body string) api.AdminSettingsList {
		req := httptest.NewRequest(http.MethodPut, "/api/v1/admin/settings", strings.NewReader(body))
		req.AddCookie(adminCookie)
		r := httptest.NewRecorder()
		h.UpdateAdminSettings(r, req)
		if r.Code != http.StatusOK {
			t.Fatalf("admin PUT %s: expected 200, got %d (%s)", body, r.Code, r.Body.String())
		}
		var out api.AdminSettingsList
		if err := json.Unmarshal(r.Body.Bytes(), &out); err != nil {
			t.Fatalf("decode PUT response: %v", err)
		}
		return out
	}

	putAdmin(`{"demo.auto_approve":true}`)
	afterSecond := putAdmin(`{"demo.upload_package_mib":300}`)

	byKey := map[string]api.SiteSettingItem{}
	for _, item := range afterSecond.Items {
		byKey[item.Key] = item
	}
	if byKey["demo.auto_approve"].Value != true {
		t.Fatalf("SET-002 violated: demo.auto_approve = %v, want true", byKey["demo.auto_approve"].Value)
	}
	if byKey["demo.upload_package_mib"].Value != float64(300) {
		t.Fatalf("demo.upload_package_mib = %v, want 300", byKey["demo.upload_package_mib"].Value)
	}

	var auditCount int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM audit_log WHERE entity_type='setting' AND action='update'`).Scan(&auditCount); err != nil {
		t.Fatalf("count audit_log: %v", err)
	}
	if auditCount != 2 {
		t.Fatalf("expected 2 setting audit rows, got %d", auditCount)
	}

	// 值未变化时不新增审计行。
	putAdmin(`{"demo.auto_approve":true}`)
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM audit_log WHERE entity_type='setting' AND action='update'`).Scan(&auditCount); err != nil {
		t.Fatalf("re-count audit_log: %v", err)
	}
	if auditCount != 2 {
		t.Fatalf("unchanged PUT should not add audit row, got %d", auditCount)
	}
}
