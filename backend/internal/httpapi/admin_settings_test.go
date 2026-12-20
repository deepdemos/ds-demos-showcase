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
		"DELETE FROM login_attempts",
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
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), "DELETE FROM login_attempts")
		// 本用例写入的站点覆盖值包括停用键、活跃夹具（modelsdev.sync_enabled / demo.upload_package_mib）
		// 与 #799 的登录限流两键；统一清空 site_settings，避免把站点值带进同包后续用例
		// （测试库在用例之间应是「无覆盖 = 默认值」）。
		_, _ = pool.Exec(context.Background(), `DELETE FROM site_settings`)
	})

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

	// #800 / #798：迁移 0051、0054 停用了四个尚未接入业务消费的键。先给它们各造一条历史覆盖值，
	// 验证停用只影响展示与新写入，不删除保留的键与值行；#798 的两键存 true，用来钉住
	// 「遗留 true 值也不影响投稿」的上半段（投稿结果由投稿集成测试断言）。
	inactiveSettings := []struct{ key, valueType, value string }{
		{"demo.cover_max_megapixels", "number", "10"},
		{"modelsdev.search_official_only", "boolean", "false"},
		{"demo.auto_approve", "boolean", "true"},
		{"demo.anonymous_auto_approve", "boolean", "true"},
	}
	for _, s := range inactiveSettings {
		if _, err := pool.Exec(ctx, `
			INSERT INTO site_settings (key, value_type, value)
			VALUES ($1, $2, $3::jsonb)
			ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
			s.key, s.valueType, s.value); err != nil {
			t.Fatalf("写入停用键覆盖值 %s 失败: %v", s.key, err)
		}
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM site_settings WHERE key IN ('demo.cover_max_megapixels','modelsdev.search_official_only','demo.auto_approve','demo.anonymous_auto_approve')`)
	})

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

	// #800 / #798：四个停用键已不再返回—— GET 不含、注册行仍在且 is_active=false、覆盖值已保留。
	inactiveDefaults := map[string]string{
		"demo.cover_max_megapixels":      "40",
		"modelsdev.search_official_only": "true",
		"demo.auto_approve":              "false",
		"demo.anonymous_auto_approve":    "false",
	}
	for _, item := range list.Items {
		if _, inactive := inactiveDefaults[item.Key]; inactive {
			t.Fatalf("停用键 %s 不应出现在 GET /api/v1/admin/settings", item.Key)
		}
	}
	for _, s := range inactiveSettings {
		var active bool
		var defaultValue string
		if err := pool.QueryRow(ctx, `
			SELECT is_active, default_value::text
			FROM setting_keys WHERE key = $1 AND scope = 'site'`, s.key).Scan(&active, &defaultValue); err != nil {
			t.Fatalf("读停用键 %s 注册行失败: %v", s.key, err)
		}
		if active {
			t.Fatalf("停用键 %s 的 is_active 应为 false", s.key)
		}
		if defaultValue != inactiveDefaults[s.key] {
			t.Fatalf("停用键 %s 默认值 = %s，想要 %s", s.key, defaultValue, inactiveDefaults[s.key])
		}
	}

	putUserReq := httptest.NewRequest(http.MethodPut, "/api/v1/admin/settings", strings.NewReader(`{"demo.auto_approve":true}`))
	putUserReq.AddCookie(userCookie)
	rec = httptest.NewRecorder()
	h.UpdateAdminSettings(rec, putUserReq)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("user PUT: expected 403, got %d", rec.Code)
	}

	// 空对象 / 未知键 / 类型不匹配 / 上传上限非法值（非正数、非整数、溢出）/
	// 登录限流站点参数非法值（非正整数、小数、高精度小数、超注册表默认值、溢出）均返回 422。
	for _, body := range []string{
		`{}`,
		`{"no.such_key":true}`,
		`{"modelsdev.sync_enabled":"yes"}`,
		`{"demo.upload_package_mib":0}`,
		`{"demo.upload_package_mib":-5}`,
		`{"demo.upload_package_mib":12.5}`,
		`{"demo.upload_package_mib":1.0000000000000000001}`,
		`{"demo.upload_package_mib":1e30}`,
		`{"demo.upload_extracted_mib":0}`,
		`{"demo.upload_extracted_mib":0.99999999999999999}`,
		`{"demo.upload_extracted_mib":99999999999999999999}`,
		`{"auth.login_rate_account":0}`,
		`{"auth.login_rate_account":-1}`,
		`{"auth.login_rate_account":12.5}`,
		`{"auth.login_rate_account":1.0000000000000000001}`,
		`{"auth.login_rate_account":31}`,
		`{"auth.login_rate_account":99999999999999999999}`,
		`{"auth.login_rate_account":"10"}`,
		`{"auth.login_rate_network":0}`,
		`{"auth.login_rate_network":60.5}`,
		`{"auth.login_rate_network":61}`,
		`{"auth.login_rate_network":1e30}`,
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
	if err := pool.QueryRow(ctx, `
		SELECT count(*) FROM site_settings
		WHERE key IN ('demo.upload_package_mib','demo.upload_extracted_mib','auth.login_rate_account','auth.login_rate_network')`).Scan(&badRows); err != nil {
		t.Fatalf("count invalid setting rows: %v", err)
	}
	if badRows != 0 {
		t.Fatalf("非法设置值不应写入 site_settings，实际 %d 行", badRows)
	}

	// #800 / #798：对停用键发合法值也必须 422，且不能覆盖已有值行、不能落审计。
	// 每对提交值都故意不同于上面种下的覆盖值，才能证明拒绝发生在写入之前。
	for _, body := range []string{
		`{"demo.cover_max_megapixels":20}`,
		`{"modelsdev.search_official_only":true}`,
		`{"demo.auto_approve":false}`,
		`{"demo.anonymous_auto_approve":false}`,
	} {
		req := httptest.NewRequest(http.MethodPut, "/api/v1/admin/settings", strings.NewReader(body))
		req.AddCookie(adminCookie)
		rec = httptest.NewRecorder()
		h.UpdateAdminSettings(rec, req)
		if rec.Code != http.StatusUnprocessableEntity {
			t.Fatalf("PUT 停用键 %s：期望 422，实际 %d（%s）", body, rec.Code, rec.Body.String())
		}
		if !strings.Contains(rec.Body.String(), "设置项已停用") {
			t.Fatalf("PUT 停用键 %s：响应未说明已停用：%s", body, rec.Body.String())
		}
	}
	for _, s := range inactiveSettings {
		var got string
		if err := pool.QueryRow(ctx, `SELECT value::text FROM site_settings WHERE key = $1`, s.key).Scan(&got); err != nil {
			t.Fatalf("读停用键 %s 保留值失败: %v", s.key, err)
		}
		if got != s.value {
			t.Fatalf("停用键 %s 的覆盖值被改动：%s，想要 %s", s.key, got, s.value)
		}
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

	// 正向夹具改用活跃的 boolean 键：demo.auto_approve 已停用（#798），不能拿来证明 SET-002。
	putAdmin(`{"modelsdev.sync_enabled":false}`)
	afterSecond := putAdmin(`{"demo.upload_package_mib":300}`)

	byKey := map[string]api.SiteSettingItem{}
	for _, item := range afterSecond.Items {
		byKey[item.Key] = item
	}
	for key := range inactiveDefaults {
		if _, ok := byKey[key]; ok {
			t.Fatalf("停用键 %s 不应出现在 PUT 响应列表", key)
		}
	}
	if byKey["modelsdev.sync_enabled"].Value != false {
		t.Fatalf("SET-002 violated: modelsdev.sync_enabled = %v, want false", byKey["modelsdev.sync_enabled"].Value)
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
	putAdmin(`{"modelsdev.sync_enabled":false}`)
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM audit_log WHERE entity_type='setting' AND action='update'`).Scan(&auditCount); err != nil {
		t.Fatalf("re-count audit_log: %v", err)
	}
	if auditCount != 2 {
		t.Fatalf("unchanged PUT should not add audit row, got %d", auditCount)
	}

	// #799：两项登录限流参数在 1..注册表默认值内可收紧保存，响应返回新值并各落一条审计。
	lowered := putAdmin(`{"auth.login_rate_account":10,"auth.login_rate_network":20}`)
	loweredByKey := map[string]api.SiteSettingItem{}
	for _, item := range lowered.Items {
		if item.Key == "auth.login_rate_account" || item.Key == "auth.login_rate_network" {
			loweredByKey[item.Key] = item
		}
	}
	for key, want := range map[string]float64{
		"auth.login_rate_account": 10,
		"auth.login_rate_network": 20,
	} {
		item, ok := loweredByKey[key]
		if !ok {
			t.Fatalf("PUT 响应缺少 %s", key)
		}
		if item.Value != want {
			t.Fatalf("%s = %v，想要 %v", key, item.Value, want)
		}
		if item.IsOverridden != true {
			t.Fatalf("%s 保存后应标记为已覆盖", key)
		}
	}
	// #799 F2：保存后实际调用 GET /api/v1/admin/settings，验证两键可见且值、覆盖标记、默认值正确。
	getAfterReq := httptest.NewRequest(http.MethodGet, "/api/v1/admin/settings", nil)
	getAfterReq.AddCookie(adminCookie)
	rec = httptest.NewRecorder()
	h.ListAdminSettings(rec, getAfterReq)
	if rec.Code != http.StatusOK {
		t.Fatalf("保存后 GET /api/v1/admin/settings 应 200，实际 %d（%s）", rec.Code, rec.Body.String())
	}
	var afterList api.AdminSettingsList
	if err := json.Unmarshal(rec.Body.Bytes(), &afterList); err != nil {
		t.Fatalf("decode 保存后 GET 列表: %v", err)
	}
	afterByKey := map[string]api.SiteSettingItem{}
	for _, item := range afterList.Items {
		afterByKey[item.Key] = item
	}
	for key, want := range map[string][2]float64{
		"auth.login_rate_account": {10, 30},
		"auth.login_rate_network": {20, 60},
	} {
		item, ok := afterByKey[key]
		if !ok {
			t.Fatalf("保存后 GET 响应缺少 %s", key)
		}
		if item.Value != want[0] {
			t.Fatalf("保存后 GET %s.Value = %v，想要 %v", key, item.Value, want[0])
		}
		if item.IsOverridden != true {
			t.Fatalf("保存后 GET %s 应标记为已覆盖（IsOverridden=true）", key)
		}
		if item.DefaultValue != want[1] {
			t.Fatalf("保存后 GET %s.DefaultValue = %v，想要 %v", key, item.DefaultValue, want[1])
		}
	}
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM audit_log WHERE entity_type='setting' AND action='update'`).Scan(&auditCount); err != nil {
		t.Fatalf("count audit_log after login rate settings: %v", err)
	}
	if auditCount != 4 {
		t.Fatalf("登录限流两键各应新增一条审计，期望 4 条，实际 %d", auditCount)
	}

	// #799：管理端把网络附加阈值收紧为 1 后，同一 IP 下一次错误登录即被登录流程返回 429 + Retry-After 300，
	// 证明保存入口与身份域消费端已接通且立即生效。
	finalLower := putAdmin(`{"auth.login_rate_account":1,"auth.login_rate_network":1}`)
	finalByKey := map[string]api.SiteSettingItem{}
	for _, item := range finalLower.Items {
		finalByKey[item.Key] = item
	}
	if finalByKey["auth.login_rate_network"].Value != float64(1) {
		t.Fatalf("auth.login_rate_network = %v，想要 1", finalByKey["auth.login_rate_network"].Value)
	}
	postLogin := func() *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login",
			strings.NewReader(`{"identifier":"no-such-rate-user","password":"wrong-password-xx"}`))
		req.Header.Set("Content-Type", "application/json")
		req.RemoteAddr = "203.0.113.250:5555"
		rec := httptest.NewRecorder()
		h.PostAuthLogin(rec, req)
		return rec
	}
	if rec := postLogin(); rec.Code != http.StatusUnauthorized {
		t.Fatalf("收紧前第一次错误登录应 401，实际 %d（%s）", rec.Code, rec.Body.String())
	}
	blocked := postLogin()
	if blocked.Code != http.StatusTooManyRequests {
		t.Fatalf("网络附加阈值收紧为 1 后下一次错误登录应 429，实际 %d（%s）", blocked.Code, blocked.Body.String())
	}
	if blocked.Header().Get("Retry-After") != "300" {
		t.Fatalf("附加层 429 应带 Retry-After: 300，实际 %q", blocked.Header().Get("Retry-After"))
	}
}
