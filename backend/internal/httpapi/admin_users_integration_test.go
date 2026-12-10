package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

func TestIntegrationAdminUsers(t *testing.T) {
	pool := integrationPool(t)
	ctx := context.Background()
	idSvc := integrationIdentity(t, pool)
	router := NewRouter(New(pool, store.New(pool), idSvc, nil, nil).WithPool(pool), nil, nil)

	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	// 保留其他集成测试的账号，只隔离其管理员角色以验证最后一人保护。
	var otherAdmins []int64
	rows, err := pool.Query(ctx, `SELECT id FROM accounts WHERE role = 'admin' AND status = 'active'`)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			t.Fatal(err)
		}
		otherAdmins = append(otherAdmins, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	exec(`UPDATE accounts SET role = 'user' WHERE id = ANY($1)`, otherAdmins)
	t.Cleanup(func() { exec(`UPDATE accounts SET role = 'admin' WHERE id = ANY($1)`, otherAdmins) })
	exec(`INSERT INTO roles (key, name) VALUES ('it-user-role-432', '测试角色') ON CONFLICT DO NOTHING`)
	t.Cleanup(func() { exec(`DELETE FROM roles WHERE key = 'it-user-role-432'`) })
	exec(`INSERT INTO role_permissions (role_key, permission_key) VALUES ('it-user-role-432', 'user.role') ON CONFLICT DO NOTHING`)

	const password = "correct-horse-battery"
	register := func(username, displayName, role string) (identity.Account, string) {
		t.Helper()
		account, sid := registerVerified(t, pool, idSvc, identity.RegisterInput{
			Email: username + "@example.com", Username: username, Password: password, DisplayName: displayName,
		})
		t.Cleanup(func() {
			exec(`DELETE FROM audit_log WHERE entity_type = 'account' AND (entity_id = $1 OR actor_id = $1)`, account.ID)
			exec(`DELETE FROM login_attempts WHERE account_id = $1`, account.ID)
			cleanupAuthor(t, pool, account.Sub)
		})
		exec(`UPDATE accounts SET role = $1 WHERE id = $2`, role, account.ID)
		return account, sid
	}
	admin, adminSID := register("it432-admin", "432账号甲", "admin")
	target, targetSID := register("it432-target", "432账号乙", "user")
	_, delegateSID := register("it432-delegate", "角色代办甲", "it-user-role-432")
	_, delegate2SID := register("it432-delegate-b", "角色代办乙", "it-user-role-432")

	const base = "/api/v1/admin/users"
	path := func(id int64, operation string) string { return fmt.Sprintf("%s/%d/%s", base, id, operation) }
	request := func(method, path, sid, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		if sid != "" {
			req.AddCookie(&http.Cookie{Name: sessionCookie, Value: sid})
		}
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec
	}
	require := func(t *testing.T, rec *httptest.ResponseRecorder, status int, code api.ErrorCode) {
		t.Helper()
		if rec.Code != status {
			t.Fatalf("应返回 %d，得到 %d (%s)", status, rec.Code, rec.Body)
		}
		if code != "" {
			var body api.Error
			if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || body.Code != code {
				t.Fatalf("应返回错误码 %s，得到 %s (%v)", code, rec.Body, err)
			}
		}
	}

	t.Run("列表与按键授权", func(t *testing.T) {
		for _, tc := range []struct {
			sid    string
			status int
			code   api.ErrorCode
		}{{"", 401, api.Unauthorized}, {targetSID, 403, api.Forbidden}, {delegateSID, 403, api.Forbidden}} {
			require(t, request(http.MethodGet, base, tc.sid, ""), tc.status, tc.code)
		}
		require(t, request(http.MethodPost, path(target.ID, "role"), targetSID, `{"role":"admin","confirm":true,"reason":"越权"}`), 403, api.Forbidden)
		require(t, request(http.MethodPost, path(target.ID, "status"), delegateSID, `{"status":"banned","confirm":true,"reason":"缺少状态权限"}`), 403, api.Forbidden)
		require(t, request(http.MethodGet, base+"?page=9223372036854775807&pageSize=2", adminSID, ""), 400, api.InvalidParam)
		for _, tc := range []struct {
			q     string
			page  int
			total int64
			want  int64
		}{{" 432账号 ", 1, 2, target.ID}, {"432账号", 2, 2, admin.ID}, {"432账号", 3, 2, 0}, {"IT432-TaRgEt", 1, 1, target.ID}, {"it432%target", 1, 0, 0}} {
			rec := request(http.MethodGet, fmt.Sprintf("%s?q=%s&page=%d&pageSize=1", base, url.QueryEscape(tc.q), tc.page), adminSID, "")
			require(t, rec, 200, "")
			var list api.AdminUserList
			if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil || list.Page != tc.page || list.PageSize != 1 || list.Total != tc.total || list.Items == nil {
				t.Fatalf("分页数据错误: %s (%v)", rec.Body, err)
			}
			if tc.want == 0 && len(list.Items) != 0 || tc.want != 0 && (len(list.Items) != 1 || list.Items[0].Id != tc.want) {
				t.Fatalf("分页顺序或搜索结果错误: %s", rec.Body)
			}
		}
	})

	t.Run("二次确认与自保护", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, path(target.ID, "status"), strings.NewReader(`{"status":"banned","confirm":true,"reason":"测试"}`))
		req.Header.Set("Content-Type", "text/plain")
		req.AddCookie(&http.Cookie{Name: sessionCookie, Value: adminSID})
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		require(t, rec, 400, api.InvalidParam)

		for _, tc := range []struct {
			path, sid, body string
			status          int
			code            api.ErrorCode
		}{
			{path(target.ID, "status"), adminSID, `{"status":"banned","reason":"测试"}`, 422, api.ConfirmRequired},
			{path(target.ID, "status"), adminSID, `{"status":"banned","reason":"测试","confirm":false}`, 422, api.ConfirmRequired},
			{path(target.ID, "role"), adminSID, `{"role":"moderator","reason":"测试","confirm":"true"}`, 422, api.ConfirmRequired},
			{path(target.ID, "role"), adminSID, `{"role":"moderator","confirm":true}`, 422, api.InvalidParam},
			{path(target.ID, "status"), adminSID, `{"status":"banned","confirm":true,"reason":"　 "}`, 422, api.InvalidParam},
			{path(admin.ID, "role"), adminSID, `{"role":"user","confirm":true,"reason":"测试"}`, 403, api.Forbidden},
			{path(admin.ID, "status"), adminSID, `{"status":"banned","confirm":true,"reason":"测试"}`, 403, api.Forbidden},
			{path(admin.ID, "role"), delegateSID, `{"role":"user","confirm":true,"reason":"测试"}`, 409, api.Conflict},
			{path(target.ID, "status"), adminSID, `{"status":"deleted","confirm":true,"reason":"测试"}`, 422, api.InvalidParam},
			{path(target.ID, "role"), adminSID, `{"role":"unknown","confirm":true,"reason":"测试"}`, 422, api.InvalidParam},
			{path(9223372036854775807, "role"), adminSID, `{"role":"moderator","confirm":true,"reason":"测试"}`, 404, api.NotFound},
		} {
			require(t, request(http.MethodPost, tc.path, tc.sid, tc.body), tc.status, tc.code)
		}
		var count int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM audit_log WHERE entity_type = 'account' AND entity_id IN ($1, $2)`, admin.ID, target.ID).Scan(&count); err != nil || count != 0 {
			t.Fatalf("被拒绝的变更写入审计: %d (%v)", count, err)
		}
	})

	if !t.Run("暂停、封禁、逐层恢复与审计", func(t *testing.T) {
		login := func() *httptest.ResponseRecorder {
			return request(http.MethodPost, "/api/v1/auth/login", "", `{"identifier":"it432-target","password":"`+password+`"}`)
		}
		setStatus := func(input, expected, restoreTo string, denied bool) {
			t.Helper()
			rec := request(http.MethodPost, path(target.ID, "status"), adminSID,
				fmt.Sprintf(`{"status":%q,"reason":"  状态测试  ","confirm":true}`, input))
			require(t, rec, 200, "")
			var result api.AdminUser
			if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil || string(result.Status) != expected ||
				(result.PreviousStatus == nil && restoreTo != "") || (result.PreviousStatus != nil && *result.PreviousStatus != restoreTo) ||
				result.StatusReason == nil || *result.StatusReason != "状态测试" {
				t.Fatalf("状态及恢复信息错误: %s (%v)", rec.Body, err)
			}
			// 暂停放行、封禁拒绝（#498 的接口保证，身份服务模型设计 §8.3.1）：
			// 暂停只停新增动作，登录与读取照常；只有封禁让登录与旧 cookie 立刻拿到 403。
			if denied {
				require(t, login(), 403, api.Forbidden)
				require(t, request(http.MethodGet, "/api/v1/me", targetSID, ""), 403, api.Forbidden)
			} else {
				require(t, login(), 200, "")
				require(t, request(http.MethodGet, "/api/v1/me", targetSID, ""), 200, "")
			}
		}
		setStatus("suspended", "suspended", "active", false)
		setStatus("banned", "banned", "suspended", true)
		setStatus("active", "suspended", "active", false)
		setStatus("active", "active", "", false)

		roleBody := `{"role":"admin","confirm":true,"reason":"增加管理员"}`
		require(t, request(http.MethodPost, path(target.ID, "role"), adminSID, roleBody), 200, "")
		require(t, request(http.MethodPost, path(target.ID, "role"), adminSID, roleBody), 200, "")
		require(t, request(http.MethodPost, path(target.ID, "status"), adminSID, `{"status":"banned","confirm":true,"reason":"测试"}`), 409, api.Conflict)
		var changes, validSnapshots int
		if err := pool.QueryRow(ctx, `
			SELECT count(*), count(*) FILTER (WHERE
				NOT (before ? 'confirm' OR after ? 'confirm')
				AND ((action = 'status_set' AND reason = '状态测试' AND before ? 'status' AND after ? 'previous_status')
				OR (action = 'role_set' AND reason = '增加管理员' AND before->>'role' = 'user' AND after->>'role' = 'admin')))
			FROM audit_log
			WHERE entity_type = 'account' AND entity_id = $1 AND actor_id = $2 AND actor_role = 'admin'`,
			target.ID, admin.ID).Scan(&changes, &validSnapshots); err != nil || changes != 5 || validSnapshots != 5 {
			t.Fatalf("审计变更总数/有效快照 = %d/%d (%v)", changes, validSnapshots, err)
		}
	}) {
		return
	}

	t.Run("并发降级保留最后一个管理员", func(t *testing.T) {
		start := make(chan struct{})
		results := make(chan *httptest.ResponseRecorder, 2)
		for _, tc := range []struct {
			id  int64
			sid string
		}{{admin.ID, delegateSID}, {target.ID, delegate2SID}} {
			go func() {
				<-start
				results <- request(http.MethodPost, path(tc.id, "role"), tc.sid, `{"role":"user","confirm":true,"reason":"并发测试"}`)
			}()
		}
		close(start)
		first, second := <-results, <-results
		if first.Code == 409 {
			first, second = second, first
		}
		require(t, first, 200, "")
		require(t, second, 409, api.Conflict)
		var admins int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM accounts WHERE role = 'admin' AND status = 'active'`).Scan(&admins); err != nil || admins != 1 {
			t.Fatalf("并发变更后正常管理员数 = %d (%v)", admins, err)
		}
	})
}
