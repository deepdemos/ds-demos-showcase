package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// resetVerifyEmailTables 清掉身份相关表，保证每个用例从干净状态开始。
// 验证码按用途清：同一邮箱在 rate limit 窗口内重发会被 kernel 拦。
func resetVerifyEmailTables(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()
	ctx := context.Background()
	for _, q := range []string{
		"DELETE FROM verification_codes",
		"DELETE FROM login_attempts",
		"DELETE FROM web_sessions",
		"DELETE FROM users",
		"DELETE FROM accounts",
	} {
		if _, err := pool.Exec(ctx, q); err != nil {
			t.Fatalf("%s 失败: %v", q, err)
		}
	}
}

func registerPendingForTest(t *testing.T, h *Handler, box *captureMailer, email, username string) string {
	t.Helper()
	rec := httptest.NewRecorder()
	body := `{"email":"` + email + `","password":"correct-horse-battery","username":"` + username + `","displayName":"自动登录测试"}`
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/register", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	h.PostAuthRegister(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("注册应 201，实际 %d（body=%s）", rec.Code, rec.Body.String())
	}
	return extractCode(t, box.lastTo(t, email).Body)
}

func postVerifyForTest(t *testing.T, h *Handler, body string, cookies ...*http.Cookie) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/verify-email", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	for _, c := range cookies {
		req.AddCookie(c)
	}
	h.PostAuthVerifyEmail(rec, req)
	return rec
}

func requireSessionCookie(t *testing.T, rec *httptest.ResponseRecorder) *http.Cookie {
	t.Helper()
	cookies := rec.Result().Cookies()
	var found *http.Cookie
	for _, c := range cookies {
		if c.Name == sessionCookie {
			if found != nil {
				t.Fatalf("响应下发了多个会话 cookie: %+v", cookies)
			}
			found = c
		}
	}
	if found == nil {
		t.Fatalf("响应没有下发 %s，实际 cookies=%+v", sessionCookie, cookies)
	}
	if found.Value == "" || found.Path != "/" || !found.Secure || !found.HttpOnly ||
		found.SameSite != http.SameSiteLaxMode || found.MaxAge != sessionMaxAgeSeconds {
		t.Fatalf("会话 cookie 属性不对: %+v", found)
	}
	return found
}

func getMeWithCookie(t *testing.T, h *Handler, cookie *http.Cookie) api.Me {
	t.Helper()
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/v1/me", nil)
	req.AddCookie(cookie)
	h.GetMe(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /me 应 200，实际 %d（body=%s）", rec.Code, rec.Body.String())
	}
	var me api.Me
	if err := json.Unmarshal(rec.Body.Bytes(), &me); err != nil {
		t.Fatalf("GET /me 响应不合法: %v", err)
	}
	return me
}

func sessionCountForSub(t *testing.T, pool *pgxpool.Pool, sub string) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(context.Background(),
		"SELECT count(*) FROM web_sessions WHERE account_sub = $1", sub).Scan(&n); err != nil {
		t.Fatalf("查会话数失败: %v", err)
	}
	return n
}

// 首次注册后带 autoLogin:true 验证：建立会话、返回 200 Me、cookie 能直接访问 /me（刷新语义）。
func TestIntegrationVerifyEmailAutoLoginCreatesSession(t *testing.T) {
	pool := integrationPool(t)
	resetVerifyEmailTables(t, pool)
	box := &captureMailer{}
	h := New(pool, store.New(pool), integrationIdentity(t, pool), box, nil)

	const email = "it-auto-ok@example.com"
	code := registerPendingForTest(t, h, box, email, "it-auto-ok")

	rec := postVerifyForTest(t, h, `{"email":"`+email+`","code":"`+code+`","autoLogin":true}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("autoLogin 首次验证应 200，实际 %d（body=%s）", rec.Code, rec.Body.String())
	}
	cookie := requireSessionCookie(t, rec)

	var me api.Me
	if err := json.Unmarshal(rec.Body.Bytes(), &me); err != nil {
		t.Fatalf("验证响应不是合法 Me: %v", err)
	}
	if me.Email != email || me.Username != "it-auto-ok" || me.Status != api.AccountStatusActive {
		t.Fatalf("验证响应的 Me 字段不对: %+v", me)
	}
	if me.Permissions == nil || len(me.Permissions) != 0 {
		t.Fatalf("新账号权限应为空数组，实际 %#v", me.Permissions)
	}

	// 用同一 cookie 读 /me：模拟刷新页面后仍处于登录态。
	got := getMeWithCookie(t, h, cookie)
	if got.Sub != me.Sub || got.Email != email {
		t.Fatalf("cookie 对应的 /me 不对: %+v（想要 %+v）", got, me)
	}

	var status string
	var verified bool
	if err := pool.QueryRow(context.Background(), `
SELECT a.status, e.verified_at IS NOT NULL FROM accounts a
JOIN account_emails e ON e.account_id = a.id
WHERE lower(e.email) = lower($1)`, email).Scan(&status, &verified); err != nil {
		t.Fatalf("查账号状态失败: %v", err)
	}
	if status != "active" || !verified {
		t.Fatalf("验证后 status=%q verified=%v，想要 active / true", status, verified)
	}
	if n := sessionCountForSub(t, pool, me.Sub); n != 1 {
		t.Fatalf("应只建 1 条会话，实际 %d", n)
	}
}

// 旧客户端不传 autoLogin（或显式 false）保持 204 且不发会话。
func TestIntegrationVerifyEmailWithoutAutoLoginKeeps204(t *testing.T) {
	pool := integrationPool(t)
	resetVerifyEmailTables(t, pool)
	box := &captureMailer{}
	h := New(pool, store.New(pool), integrationIdentity(t, pool), box, nil)

	for i, suffix := range []string{"omitted", "false"} {
		email := "it-legacy-" + suffix + "@example.com"
		username := "it-legacy-" + suffix
		code := registerPendingForTest(t, h, box, email, username)
		body := `{"email":"` + email + `","code":"` + code + `"`
		if i == 1 {
			body += `,"autoLogin":false`
		}
		body += `}`
		rec := postVerifyForTest(t, h, body)
		if rec.Code != http.StatusNoContent {
			t.Fatalf("%s 应 204，实际 %d（body=%s）", suffix, rec.Code, rec.Body.String())
		}
		if cookies := rec.Result().Cookies(); len(cookies) != 0 {
			t.Fatalf("%s 不该下发 cookie，实际 %+v", suffix, cookies)
		}
		var sessions int
		if err := pool.QueryRow(context.Background(),
			`SELECT count(*) FROM web_sessions s JOIN accounts a ON a.sub = s.account_sub
			 JOIN account_emails e ON e.account_id = a.id WHERE lower(e.email) = lower($1)`,
			email).Scan(&sessions); err != nil {
			t.Fatalf("查会话失败: %v", err)
		}
		if sessions != 0 {
			t.Fatalf("%s 不该建会话，实际 %d", suffix, sessions)
		}
	}
}

// 重复使用验证码（账号已验证）与拿任意错误码重放已验证账号：都不新建会话。
func TestIntegrationVerifyEmailAutoLoginRejectsReplayAndVerifiedAccount(t *testing.T) {
	pool := integrationPool(t)
	resetVerifyEmailTables(t, pool)
	box := &captureMailer{}
	h := New(pool, store.New(pool), integrationIdentity(t, pool), box, nil)

	const email = "it-replay@example.com"
	code := registerPendingForTest(t, h, box, email, "it-replay")
	first := postVerifyForTest(t, h, `{"email":"`+email+`","code":"`+code+`","autoLogin":true}`)
	if first.Code != http.StatusOK {
		t.Fatalf("首次验证应 200，实际 %d（body=%s）", first.Code, first.Body.String())
	}
	firstCookie := requireSessionCookie(t, first)
	var me api.Me
	if err := json.Unmarshal(first.Body.Bytes(), &me); err != nil {
		t.Fatalf("响应不是合法 Me: %v", err)
	}

	// 重复提交同一条码：幂等 204，不新建会话、不覆盖已有会话。
	replay := postVerifyForTest(t, h, `{"email":"`+email+`","code":"`+code+`","autoLogin":true}`)
	if replay.Code != http.StatusNoContent {
		t.Fatalf("重复验证应 204，实际 %d（body=%s）", replay.Code, replay.Body.String())
	}
	if cookies := replay.Result().Cookies(); len(cookies) != 0 {
		t.Fatalf("重复验证不该下发 cookie，实际 %+v", cookies)
	}
	if n := sessionCountForSub(t, pool, me.Sub); n != 1 {
		t.Fatalf("重复验证后会话数应仍为 1，实际 %d", n)
	}

	// 关键安全回归：已验证账号 + 任意错误码 + autoLogin:true 绝不能登录。
	const verifiedEmail = "it-already@example.com"
	verifiedCode := registerPendingForTest(t, h, box, verifiedEmail, "it-already")
	if rec := postVerifyForTest(t, h, `{"email":"`+verifiedEmail+`","code":"`+verifiedCode+`"}`); rec.Code != http.StatusNoContent {
		t.Fatalf("旧流程验证应 204，实际 %d", rec.Code)
	}
	attack := postVerifyForTest(t, h, `{"email":"`+verifiedEmail+`","code":"000000","autoLogin":true}`)
	if attack.Code != http.StatusNoContent {
		t.Fatalf("已验证账号重放应 204，实际 %d（body=%s）", attack.Code, attack.Body.String())
	}
	if cookies := attack.Result().Cookies(); len(cookies) != 0 {
		t.Fatalf("已验证账号重放不该下发 cookie，实际 %+v", cookies)
	}
	var verifiedSub string
	if err := pool.QueryRow(context.Background(), `
SELECT a.sub FROM accounts a JOIN account_emails e ON e.account_id = a.id
WHERE lower(e.email) = lower($1)`, verifiedEmail).Scan(&verifiedSub); err != nil {
		t.Fatalf("查账号失败: %v", err)
	}
	if n := sessionCountForSub(t, pool, verifiedSub); n != 0 {
		t.Fatalf("已验证账号重放不该建会话，实际 %d", n)
	}
	if got := getMeWithCookie(t, h, firstCookie); got.Email != email {
		t.Fatalf("原会话应保持有效，实际 %+v", got)
	}
}

// 已有其他账号的有效会话时自动登录返回 409：不消费码、不激活账号、不覆盖原会话，
// 且冲突判定先于目标账号状态分流——不存在/已注销/已验证邮箱都得到同一 409，不能拿状态码枚举邮箱。
func TestIntegrationVerifyEmailAutoLoginConflictWithExistingSession(t *testing.T) {
	pool := integrationPool(t)
	resetVerifyEmailTables(t, pool)
	box := &captureMailer{}
	h := New(pool, store.New(pool), integrationIdentity(t, pool), box, nil)

	const emailA = "it-conflict-a@example.com"
	codeA := registerPendingForTest(t, h, box, emailA, "it-conflict-a")
	recA := postVerifyForTest(t, h, `{"email":"`+emailA+`","code":"`+codeA+`","autoLogin":true}`)
	if recA.Code != http.StatusOK {
		t.Fatalf("账号 A 验证应 200，实际 %d", recA.Code)
	}
	cookieA := requireSessionCookie(t, recA)

	assertConflict := func(t *testing.T, email, code string) *httptest.ResponseRecorder {
		t.Helper()
		rec := postVerifyForTest(t, h,
			`{"email":"`+email+`","code":"`+code+`","autoLogin":true}`, cookieA)
		if rec.Code != http.StatusConflict {
			t.Fatalf("其他账号会话下验证 %s 应 409，实际 %d（body=%s）", email, rec.Code, rec.Body.String())
		}
		if cookies := rec.Result().Cookies(); len(cookies) != 0 {
			t.Fatalf("冲突响应不该下发 cookie，实际 %+v", cookies)
		}
		var errBody api.Error
		if err := json.Unmarshal(rec.Body.Bytes(), &errBody); err != nil {
			t.Fatalf("409 响应不是合法 Error: %v", err)
		}
		if errBody.Code != api.Conflict {
			t.Fatalf("409 错误码 = %q，想要 conflict", errBody.Code)
		}
		return rec
	}

	// 目标 B 是已注册待验证账号。
	const emailB = "it-conflict-b@example.com"
	codeB := registerPendingForTest(t, h, box, emailB, "it-conflict-b")
	assertConflict(t, emailB, codeB)

	// 目标 C 是已经验证过的另一个账号：有会话时也必须 409，不能先走幂等 204 泄露“已验证”。
	const emailC = "it-conflict-c@example.com"
	codeC := registerPendingForTest(t, h, box, emailC, "it-conflict-c")
	if rec := postVerifyForTest(t, h, `{"email":"`+emailC+`","code":"`+codeC+`"}`); rec.Code != http.StatusNoContent {
		t.Fatalf("旧流程验证 C 应 204，实际 %d", rec.Code)
	}
	assertConflict(t, emailC, "000000")

	// 目标 D 已注销：有会话时也必须 409，不能落入“账号不存在/已注销”的 401。
	const emailD = "it-conflict-d@example.com"
	registerPendingForTest(t, h, box, emailD, "it-conflict-d")
	if _, err := pool.Exec(context.Background(), `
UPDATE accounts SET status = 'deleted', closed_at = now()
WHERE id IN (SELECT account_id FROM account_emails WHERE lower(email) = lower($1))`, emailD); err != nil {
		t.Fatalf("置已注销失败: %v", err)
	}
	assertConflict(t, emailD, "000000")

	// 目标邮箱根本不存在：有会话时同样 409，而不是 401。
	assertConflict(t, "it-conflict-missing@example.com", "000000")

	// B 仍为 pending、邮箱未验证，且验证码未被消费（退出 A 后同一码仍可用）。
	var status string
	var verified bool
	if err := pool.QueryRow(context.Background(), `
SELECT a.status, e.verified_at IS NOT NULL FROM accounts a
JOIN account_emails e ON e.account_id = a.id
WHERE lower(e.email) = lower($1)`, emailB).Scan(&status, &verified); err != nil {
		t.Fatalf("查账号 B 失败: %v", err)
	}
	if status != "pending" || verified {
		t.Fatalf("冲突不应改变账号 B: status=%q verified=%v", status, verified)
	}
	var activeCodes int
	if err := pool.QueryRow(context.Background(), `
SELECT count(*) FROM verification_codes v
JOIN accounts a ON a.id = v.account_id
JOIN account_emails e ON e.account_id = a.id
WHERE v.purpose = 'verify_email' AND v.consumed_at IS NULL
  AND lower(e.email) = lower($1)`, emailB).Scan(&activeCodes); err != nil {
		t.Fatalf("查验证码失败: %v", err)
	}
	if activeCodes != 1 {
		t.Fatalf("冲突不应消费账号 B 的验证码，未消费条数=%d 想要 1", activeCodes)
	}

	// 原账号 A 的会话不受影响。
	if got := getMeWithCookie(t, h, cookieA); got.Email != emailA {
		t.Fatalf("账号 A 会话不应被影响，实际 %+v", got)
	}

	// 退出 A 后（不再带 cookie）同一验证码可正常完成自动登录。
	retry := postVerifyForTest(t, h, `{"email":"`+emailB+`","code":"`+codeB+`","autoLogin":true}`)
	if retry.Code != http.StatusOK {
		t.Fatalf("退出后重试验证应 200，实际 %d（body=%s）", retry.Code, retry.Body.String())
	}
	cookieB := requireSessionCookie(t, retry)
	if got := getMeWithCookie(t, h, cookieB); got.Email != emailB {
		t.Fatalf("新会话应属于账号 B，实际 %+v", got)
	}
}

// 验证码错误、过期、账号不存在、非 pending（banned）都不创建会话。
func TestIntegrationVerifyEmailAutoLoginFailuresCreateNoSession(t *testing.T) {
	pool := integrationPool(t)
	resetVerifyEmailTables(t, pool)
	box := &captureMailer{}
	h := New(pool, store.New(pool), integrationIdentity(t, pool), box, nil)

	assertNoSessionAndPending := func(t *testing.T, email string, wantStatus int, body string, wantCode string) *httptest.ResponseRecorder {
		t.Helper()
		rec := postVerifyForTest(t, h, body)
		if rec.Code != wantStatus {
			t.Fatalf("状态码 = %d，想要 %d（body=%s）", rec.Code, wantStatus, rec.Body.String())
		}
		if cookies := rec.Result().Cookies(); len(cookies) != 0 {
			t.Fatalf("失败路径不该下发 cookie，实际 %+v", cookies)
		}
		var status string
		var verified bool
		if err := pool.QueryRow(context.Background(), `
SELECT a.status, e.verified_at IS NOT NULL FROM accounts a
JOIN account_emails e ON e.account_id = a.id
WHERE lower(e.email) = lower($1)`, email).Scan(&status, &verified); err != nil {
			t.Fatalf("查账号失败: %v", err)
		}
		if status != wantCode || verified {
			t.Fatalf("失败路径不应改变账号: status=%q verified=%v，想要 %q / false", status, verified, wantCode)
		}
		var sub string
		if err := pool.QueryRow(context.Background(), `
SELECT a.sub FROM accounts a JOIN account_emails e ON e.account_id = a.id
WHERE lower(e.email) = lower($1)`, email).Scan(&sub); err != nil {
			t.Fatalf("查 sub 失败: %v", err)
		}
		if n := sessionCountForSub(t, pool, sub); n != 0 {
			t.Fatalf("失败路径不该建会话，实际 %d", n)
		}
		return rec
	}

	// 错误验证码 → 401，不建会话、不激活。
	const emailWrong = "it-fail-wrong@example.com"
	registerPendingForTest(t, h, box, emailWrong, "it-fail-wrong")
	assertNoSessionAndPending(t, emailWrong, http.StatusUnauthorized,
		`{"email":"`+emailWrong+`","code":"000000","autoLogin":true}`, "pending")

	// 过期验证码 → 401，不建会话、不激活。
	const emailExpired = "it-fail-expired@example.com"
	codeExpired := registerPendingForTest(t, h, box, emailExpired, "it-fail-expired")
	if _, err := pool.Exec(context.Background(), `
UPDATE verification_codes SET expires_at = now() - interval '1 minute'
WHERE purpose = 'verify_email' AND consumed_at IS NULL`); err != nil {
		t.Fatalf("过期验证码失败: %v", err)
	}
	assertNoSessionAndPending(t, emailExpired, http.StatusUnauthorized,
		`{"email":"`+emailExpired+`","code":"`+codeExpired+`","autoLogin":true}`, "pending")

	// 不存在的邮箱 → 与错码同样的 401，不下发 cookie。
	missing := postVerifyForTest(t, h,
		`{"email":"nobody-auto@example.com","code":"123456","autoLogin":true}`)
	if missing.Code != http.StatusUnauthorized {
		t.Fatalf("不存在邮箱应 401，实际 %d", missing.Code)
	}
	if cookies := missing.Result().Cookies(); len(cookies) != 0 {
		t.Fatalf("不存在邮箱不该下发 cookie，实际 %+v", cookies)
	}

	// 非 pending（banned）即使验码正确也不建会话。
	const emailBanned = "it-fail-banned@example.com"
	codeBanned := registerPendingForTest(t, h, box, emailBanned, "it-fail-banned")
	if _, err := pool.Exec(context.Background(), `
UPDATE accounts SET status = 'banned', previous_status = 'active'
WHERE id IN (SELECT account_id FROM account_emails WHERE lower(email) = lower($1))`, emailBanned); err != nil {
		t.Fatalf("置 banned 失败: %v", err)
	}
	banned := postVerifyForTest(t, h,
		`{"email":"`+emailBanned+`","code":"`+codeBanned+`","autoLogin":true}`)
	if banned.Code != http.StatusNoContent {
		t.Fatalf("banned 账号验证应 204（不建会话），实际 %d（body=%s）", banned.Code, banned.Body.String())
	}
	if cookies := banned.Result().Cookies(); len(cookies) != 0 {
		t.Fatalf("banned 账号不该下发 cookie，实际 %+v", cookies)
	}
	var bannedStatus string
	var bannedSub string
	if err := pool.QueryRow(context.Background(), `
SELECT a.status, a.sub FROM accounts a JOIN account_emails e ON e.account_id = a.id
WHERE lower(e.email) = lower($1)`, emailBanned).Scan(&bannedStatus, &bannedSub); err != nil {
		t.Fatalf("查 banned 账号失败: %v", err)
	}
	if bannedStatus != "banned" {
		t.Fatalf("banned 账号状态被改成 %q", bannedStatus)
	}
	if n := sessionCountForSub(t, pool, bannedSub); n != 0 {
		t.Fatalf("banned 账号不该建会话，实际 %d", n)
	}
}
