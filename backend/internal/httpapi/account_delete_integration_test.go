package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

func selfDeleteHandler(t *testing.T) (*Handler, *pgxpool.Pool, *identity.Service) {
	t.Helper()
	pool := integrationPool(t)
	svc := integrationIdentity(t, pool)
	return New(pool, store.New(pool), svc, nil, nil), pool, svc
}

func registerSelfDeleteUser(t *testing.T, pool *pgxpool.Pool, svc *identity.Service, tag string) (identity.Account, string) {
	t.Helper()
	acc, sessionID := registerVerified(t, pool, svc, identity.RegisterInput{
		Email:       "it-del-" + tag + "@example.com",
		Password:    "correct-horse-battery",
		Username:    "it-del-" + tag,
		DisplayName: "注销测试",
	})
	t.Cleanup(func() { cleanupAuthor(t, pool, acc.Sub) })
	return acc, sessionID
}

func callDeleteMe(h *Handler, sessionID, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodPost, "/api/v1/me/delete", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	if sessionID != "" {
		req.AddCookie(&http.Cookie{Name: sessionCookie, Value: sessionID})
	}
	rec := httptest.NewRecorder()
	h.DeleteMe(rec, req)
	return rec
}

func decodeDeleteError(t *testing.T, rec *httptest.ResponseRecorder) api.Error {
	t.Helper()
	var body api.Error
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("错误响应不是合法 Error: %v（body=%s）", err, rec.Body.String())
	}
	return body
}

// assertSessionCookieCleared 断言响应把会话 cookie 清掉了。
// 只查服务端会话行是不够的：浏览器手里那枚 cookie 不清，之后每个请求都带着
// 一个永远 401 的凭据，用户看不到「已经退干净」。
func assertSessionCookieCleared(t *testing.T, rec *httptest.ResponseRecorder) {
	t.Helper()
	for _, c := range rec.Result().Cookies() {
		if c.Name != sessionCookie {
			continue
		}
		if c.Value != "" || c.MaxAge >= 0 {
			t.Fatalf("注销后应清 Cookie：value=%q maxAge=%d", c.Value, c.MaxAge)
		}
		return
	}
	t.Fatalf("注销响应没有下发 %s 的清除指令", sessionCookie)
}

// 二次确认缺失或写错都必须 422 confirm_required：400 会让前端以为是请求体坏了，
// 403 又会被误读成权限不足。治理域 §7.5 把这一类单独叫「危险动作」。
func TestIntegrationSelfDeleteRejectsBadConfirm(t *testing.T) {
	h, pool, svc := selfDeleteHandler(t)
	acc, sessionID := registerSelfDeleteUser(t, pool, svc, "confirm")
	ctx := context.Background()

	for name, body := range map[string]string{
		"缺失":  `{}`,
		"小写":  `{"confirm":"delete"}`,
		"多字符": `{"confirm":"DELETE "}`,
	} {
		t.Run(name, func(t *testing.T) {
			rec := callDeleteMe(h, sessionID, body)
			if rec.Code != http.StatusUnprocessableEntity {
				t.Fatalf("应 422，实际 %d（body=%s）", rec.Code, rec.Body.String())
			}
			if got := decodeDeleteError(t, rec).Code; got != api.ConfirmRequired {
				t.Fatalf("错误码 = %q，想要 confirm_required", got)
			}
		})
	}

	// 失败路径不能留下半个注销：账号仍是 active，邮箱还在。
	var status string
	var emails int
	if err := pool.QueryRow(ctx, `SELECT status FROM accounts WHERE sub = $1`, acc.Sub).Scan(&status); err != nil {
		t.Fatalf("查账号状态失败: %v", err)
	}
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM account_emails WHERE account_id = (SELECT id FROM accounts WHERE sub = $1)`, acc.Sub).Scan(&emails); err != nil {
		t.Fatalf("查邮箱失败: %v", err)
	}
	if status != "active" || emails != 1 {
		t.Fatalf("确认失败后账号应原样保留：status=%q emails=%d", status, emails)
	}
}

// TestDeleteMeRejectsAnonymousBeforeDecoding 不需要真库：会话判断排在解码与域调用之前，
// 所以匿名请求不管 body 是空、坏 JSON 还是合法 JSON，都只该拿到 401。
// 用 nil pool 组装服务——顺序一旦被改回「先解码 / 先查库」，这条用例会当场红（400 或 panic），
// 而不是像集成测试那样在没库的环境里静默跳过。
func TestDeleteMeRejectsAnonymousBeforeDecoding(t *testing.T) {
	h := New(nil, store.New(nil), identity.New(nil, nil, nil, nil), nil, nil)
	for name, body := range map[string]string{
		"正常":     `{"confirm":"DELETE"}`,
		"空 body": ``,
		"坏 JSON": `{`,
	} {
		t.Run(name, func(t *testing.T) {
			rec := callDeleteMe(h, "", body)
			if rec.Code != http.StatusUnauthorized {
				t.Fatalf("未登录应 401，实际 %d（body=%s）", rec.Code, rec.Body.String())
			}
			if got := decodeDeleteError(t, rec).Code; got != api.Unauthorized {
				t.Fatalf("错误码 = %q，想要 unauthorized", got)
			}
		})
	}
}

// 未登录是 401，且与请求体是否合法无关：解码在会话判断之后。
// 反过来先解码，匿名请求带一个空 body 或坏 JSON 就会拿到 400，
// 等于用错误码泄露「这里先校验 JSON」。
func TestIntegrationSelfDeleteRequiresLogin(t *testing.T) {
	h, _, _ := selfDeleteHandler(t)
	for name, body := range map[string]string{
		"正常":     `{"confirm":"DELETE"}`,
		"空 body": ``,
		"坏 JSON": `{`,
	} {
		t.Run(name, func(t *testing.T) {
			rec := callDeleteMe(h, "", body)
			if rec.Code != http.StatusUnauthorized {
				t.Fatalf("未登录应 401，实际 %d（body=%s）", rec.Code, rec.Body.String())
			}
			if got := decodeDeleteError(t, rec).Code; got != api.Unauthorized {
				t.Fatalf("错误码 = %q，想要 unauthorized", got)
			}
		})
	}
}

// 封禁账号不能自助注销：否则等于给违规者一条「把处置对象从视野里抹掉」的路。
// IDN-017 要求文案明确指路管理员；暂停态同样拒绝，但不套封禁专用文案。
func TestIntegrationSelfDeleteRejectsRestrictedAccounts(t *testing.T) {
	h, pool, svc := selfDeleteHandler(t)
	ctx := context.Background()

	cases := []struct {
		name     string
		tag      string
		status   string
		previous any
		want     string
	}{
		{name: "banned", tag: "rb", status: "banned", previous: "active", want: "请先联系管理员"},
		{name: "suspended", tag: "rs", status: "suspended", previous: "active", want: "当前账号状态不能注销"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			acc, sessionID := registerSelfDeleteUser(t, pool, svc, tc.tag)
			if _, err := pool.Exec(ctx, `
UPDATE accounts SET status = $2, previous_status = $3 WHERE sub = $1`,
				acc.Sub, tc.status, tc.previous); err != nil {
				t.Fatalf("改账号状态失败: %v", err)
			}

			rec := callDeleteMe(h, sessionID, `{"confirm":"DELETE"}`)
			if rec.Code != http.StatusForbidden {
				t.Fatalf("应 403，实际 %d（body=%s）", rec.Code, rec.Body.String())
			}
			body := decodeDeleteError(t, rec)
			if body.Code != api.Forbidden {
				t.Fatalf("错误码 = %q，想要 forbidden", body.Code)
			}
			if !strings.Contains(body.Message, tc.want) {
				t.Fatalf("文案 = %q，应包含 %q", body.Message, tc.want)
			}

			var status string
			if err := pool.QueryRow(ctx, `SELECT status FROM accounts WHERE sub = $1`, acc.Sub).Scan(&status); err != nil {
				t.Fatalf("查账号状态失败: %v", err)
			}
			if status != tc.status {
				t.Fatalf("拒绝注销后状态被改成了 %q", status)
			}
		})
	}
}

// 成功路径一次把 15 张表的可观察结果抽查一遍；只断 HTTP 200 会漏掉「账号标了
// deleted，但邮箱/会话还在」这种最难发现的半注销。
func TestIntegrationSelfDeleteSucceeds(t *testing.T) {
	h, pool, svc := selfDeleteHandler(t)
	acc, sessionID := registerSelfDeleteUser(t, pool, svc, "success")
	ctx := context.Background()
	tag := "it-del-success"

	var accountID int64
	if err := pool.QueryRow(ctx, `SELECT id FROM accounts WHERE sub = $1`, acc.Sub).Scan(&accountID); err != nil {
		t.Fatalf("查账号 id 失败: %v", err)
	}

	// 造齐可观察的副作用：头像文件、两份会话、头衔、授权、下游映射、组关系。
	avatarURL := "oss://it-avatars/" + tag + ".png"
	mustExec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("造数据失败（%s）: %v", sql, err)
		}
	}
	mustExec(`UPDATE profiles SET bio = '旧简介', locale = 'en-US', timezone = 'UTC' WHERE account_id = $1`, accountID)
	mustExec(`INSERT INTO avatars (account_id, url, content_hash) VALUES ($1, $2, 'abcdef0123456789')`, accountID, avatarURL)
	mustExec(`INSERT INTO sessions (account_id, client_id, expires_at) VALUES ($1, 'it-del-web', now() + interval '1 day')`, accountID)
	mustExec(`INSERT INTO account_marks (account_id, kind, label) VALUES ($1, 'title', '测试头衔')`, accountID)
	clientID := "it-del-client-" + tag
	mustExec(`INSERT INTO clients (client_id, name, kind) VALUES ($1, '注销测试下游', 'oidc')`, clientID)
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM clients WHERE client_id = $1`, clientID)
	})
	mustExec(`INSERT INTO consents (account_id, client_id, scopes) VALUES ($1, $2, '{email}')`, accountID, clientID)
	mustExec(`INSERT INTO external_links (account_id, client_id, external_id, external_email) VALUES ($1, $2, $3, $4)`, accountID, clientID, tag, acc.Email)
	var groupID int64
	if err := pool.QueryRow(ctx, `INSERT INTO groups (name) VALUES ($1) RETURNING id`, "g-"+tag).Scan(&groupID); err != nil {
		t.Fatalf("建组失败: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(context.Background(), `DELETE FROM groups WHERE id = $1`, groupID) })
	mustExec(`INSERT INTO group_members (group_id, account_id) VALUES ($1, $2)`, groupID, accountID)

	rec := callDeleteMe(h, sessionID, `{"confirm":"DELETE"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("注销应 200，实际 %d（body=%s）", rec.Code, rec.Body.String())
	}
	// 服务端的 web_sessions 删了，浏览器那枚 cookie 也必须当场清掉。
	assertSessionCookieCleared(t, rec)
	var result api.MeDeletionResult
	if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
		t.Fatalf("响应不是合法 MeDeletionResult: %v", err)
	}
	if result.Status != api.Deleted {
		t.Fatalf("status = %q，想要 deleted", result.Status)
	}

	// accounts / profiles / users 投影。
	var status, username, displayName, bio, locale, timezone string
	var closedAt, userDeletedAt pgtype.Timestamptz
	var emailHMAC pgtype.Text
	if err := pool.QueryRow(ctx, `
SELECT a.status, a.closed_at, a.email_hmac,
       p.username, p.display_name, p.bio, p.locale, p.timezone,
       u.deleted_at
FROM accounts a
JOIN profiles p ON p.account_id = a.id
JOIN users u ON u.sub = a.sub
WHERE a.id = $1`, accountID).Scan(
		&status, &closedAt, &emailHMAC,
		&username, &displayName, &bio, &locale, &timezone,
		&userDeletedAt,
	); err != nil {
		t.Fatalf("查注销后账号失败: %v", err)
	}
	if status != "deleted" || !closedAt.Valid {
		t.Fatalf("账号未正确注销：status=%q closed_at=%v", status, closedAt)
	}
	if !emailHMAC.Valid || emailHMAC.String == "" {
		t.Fatal("注销后 email_hmac 应有值")
	}
	if username != acc.Username || displayName != "已注销用户" || bio != "" {
		t.Fatalf("档案未按口径匿名化：username=%q display=%q bio=%q", username, displayName, bio)
	}
	if locale != "en-US" || timezone != "UTC" {
		t.Fatalf("偏好不该被清空：locale=%q timezone=%q", locale, timezone)
	}
	if !userDeletedAt.Valid {
		t.Fatal("users.deleted_at 应同步写入")
	}

	// 身份凭据与邮箱必须全删，会话必须失效。
	for name, query := range map[string]string{
		"account_emails":  `SELECT count(*) FROM account_emails WHERE account_id = $1`,
		"credentials":     `SELECT count(*) FROM credentials WHERE account_id = $1`,
		"web_sessions":    `SELECT count(*) FROM web_sessions WHERE account_sub = $1`,
		"active_sessions": `SELECT count(*) FROM sessions WHERE account_id = $1 AND revoked_at IS NULL`,
		"account_marks":   `SELECT count(*) FROM account_marks WHERE account_id = $1`,
		"avatars":         `SELECT count(*) FROM avatars WHERE account_id = $1`,
		"active_consents": `SELECT count(*) FROM consents WHERE account_id = $1 AND revoked_at IS NULL`,
		"group_members":   `SELECT count(*) FROM group_members WHERE account_id = $1`,
	} {
		var n int
		args := []any{accountID}
		if name == "web_sessions" {
			args = []any{acc.Sub}
		}
		if err := pool.QueryRow(ctx, query, args...).Scan(&n); err != nil {
			t.Fatalf("%s 计数失败: %v", name, err)
		}
		if n != 0 {
			t.Fatalf("%s 应清空，实际 %d 行", name, n)
		}
	}

	// 下游映射保留，但邮箱快照清空。
	var externalEmail string
	var externalLinks int
	if err := pool.QueryRow(ctx, `
SELECT count(*), coalesce(max(external_email), '') FROM external_links WHERE account_id = $1`, accountID).
		Scan(&externalLinks, &externalEmail); err != nil {
		t.Fatalf("查下游映射失败: %v", err)
	}
	if externalLinks != 1 || externalEmail != "" {
		t.Fatalf("external_links 应保留 1 行且邮箱清空：rows=%d email=%q", externalLinks, externalEmail)
	}

	// outbox / 审计 / 头像 GC。
	var outbox, audits, gcRows int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM outbox_events WHERE account_id = $1 AND event_type = 'account.deleted'`, accountID).Scan(&outbox); err != nil {
		t.Fatalf("查 outbox 失败: %v", err)
	}
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM audit_log WHERE actor_id = $1 AND action = 'status_set' AND entity_id = $1`, accountID).Scan(&audits); err != nil {
		t.Fatalf("查审计失败: %v", err)
	}
	if err := pool.QueryRow(ctx, `
SELECT count(*) FROM gc_queue
WHERE kind = 'oss_object' AND object_key = $1 AND entity_type = 'account' AND entity_id = $2
  AND purge_after > now()`, avatarURL, accountID).Scan(&gcRows); err != nil {
		t.Fatalf("查 GC 队列失败: %v", err)
	}
	if outbox != 1 || audits != 1 || gcRows != 1 {
		t.Fatalf("副作用不完整：outbox=%d audit=%d gc=%d", outbox, audits, gcRows)
	}

	// 旧 cookie 立刻失效。
	meReq := httptest.NewRequest(http.MethodGet, "/api/v1/me", nil)
	meReq.AddCookie(&http.Cookie{Name: sessionCookie, Value: sessionID})
	meRec := httptest.NewRecorder()
	h.GetMe(meRec, meReq)
	if meRec.Code != http.StatusUnauthorized {
		t.Fatalf("注销后旧会话应 401，实际 %d（body=%s）", meRec.Code, meRec.Body.String())
	}

	// IDN-018：同邮箱再注册被拒，且不会留下半个新账号。
	rec = httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/register",
		strings.NewReader(`{"email":"`+acc.Email+`","password":"correct-horse-battery","username":"it-del-reuse","displayName":"复用"}`))
	req.Header.Set("Content-Type", "application/json")
	h.PostAuthRegister(rec, req)
	if rec.Code != http.StatusConflict {
		t.Fatalf("已注销邮箱再注册应 409，实际 %d（body=%s）", rec.Code, rec.Body.String())
	}
	var reusedProfiles int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM profiles WHERE lower(username) = 'it-del-reuse'`).Scan(&reusedProfiles); err != nil {
		t.Fatalf("查复用账号失败: %v", err)
	}
	if reusedProfiles != 0 {
		t.Fatalf("被拒的注册留下了档案行：%d", reusedProfiles)
	}
}

// 同邮箱第二次注销：说明「擦除核验后清空哈希」这条路径可以让同邮箱重建账号，
// 且第二次注销会先释放旧哈希再写新哈希，不会撞 uq_accounts_email_hmac。
func TestIntegrationSelfDeleteReusesEmailAfterErase(t *testing.T) {
	h, pool, svc := selfDeleteHandler(t)
	first, firstSession := registerSelfDeleteUser(t, pool, svc, "reuse-one")
	ctx := context.Background()

	if rec := callDeleteMe(h, firstSession, `{"confirm":"DELETE"}`); rec.Code != http.StatusOK {
		t.Fatalf("第一次注销应 200，实际 %d（body=%s）", rec.Code, rec.Body.String())
	}
	// 模拟擦除核验通过后清空一次性凭据（生命周期 §5.5）。
	if _, err := pool.Exec(ctx, `UPDATE accounts SET email_hmac = NULL WHERE sub = $1`, first.Sub); err != nil {
		t.Fatalf("清空旧指纹失败: %v", err)
	}

	second, secondSession := registerVerified(t, pool, svc, identity.RegisterInput{
		Email:       first.Email,
		Password:    "correct-horse-battery",
		Username:    "it-del-reuse-two",
		DisplayName: "同邮箱复用",
	})
	t.Cleanup(func() { cleanupAuthor(t, pool, second.Sub) })
	if rec := callDeleteMe(h, secondSession, `{"confirm":"DELETE"}`); rec.Code != http.StatusOK {
		t.Fatalf("第二次注销应 200，实际 %d（body=%s）", rec.Code, rec.Body.String())
	}

	var firstHMAC, secondHMAC pgtype.Text
	if err := pool.QueryRow(ctx, `SELECT email_hmac FROM accounts WHERE sub = $1`, first.Sub).Scan(&firstHMAC); err != nil {
		t.Fatalf("查旧账号指纹失败: %v", err)
	}
	if err := pool.QueryRow(ctx, `SELECT email_hmac FROM accounts WHERE sub = $1`, second.Sub).Scan(&secondHMAC); err != nil {
		t.Fatalf("查新账号指纹失败: %v", err)
	}
	if firstHMAC.Valid || !secondHMAC.Valid {
		t.Fatalf("第二次注销应只让新账号持有指纹：first_valid=%v second_valid=%v", firstHMAC.Valid, secondHMAC.Valid)
	}
}
