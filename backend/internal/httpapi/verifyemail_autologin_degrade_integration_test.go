package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// 事故现场：首次激活事务提交、新会话写入成功后，s.Me 回读账号失败。
// 降级口径（#815 / #865）：保留邮箱已验证与账号 active，吊销本次新建但无法交付的新会话，
// 不影响该账号或其他账号的已有会话；响应为 204（无 cookie），前端提示“邮箱已验证，请手动登录”。
func TestIntegrationVerifyEmailAutoLoginReadbackFailureDegradesToManualLogin(t *testing.T) {
	pool := integrationPool(t)
	resetVerifyEmailTables(t, pool)
	ctx := context.Background()
	box := &captureMailer{}
	identitySvc := integrationIdentity(t, pool)
	h := New(pool, store.New(pool), identitySvc, box, nil)

	// 另一个账号 B 已有有效会话：清理 A 的新会话时不能误伤 B。
	const emailB = "it-degrade-b@example.com"
	codeB := registerPendingForTest(t, h, box, emailB, "it-degrade-b")
	recB := postVerifyForTest(t, h, `{"email":"`+emailB+`","code":"`+codeB+`","autoLogin":true}`)
	if recB.Code != http.StatusOK {
		t.Fatalf("账号 B 验证应 200，实际 %d（body=%s）", recB.Code, recB.Body.String())
	}
	cookieB := requireSessionCookie(t, recB)

	// 待验证账号 A，并预置一条 A 自己已有的会话（模拟该账号在别处已有会话）。
	const emailA = "it-degrade-a@example.com"
	codeA := registerPendingForTest(t, h, box, emailA, "it-degrade-a")
	const existingSessionA = "it-degrade-existing-a-session"
	if _, err := pool.Exec(ctx, `
INSERT INTO web_sessions (id, account_sub, username, display_name, role, status, verified_at)
SELECT $1, a.sub, p.username, p.display_name, a.role, a.status, now()
FROM accounts a
JOIN profiles p ON p.account_id = a.id
JOIN account_emails e ON e.account_id = a.id
WHERE lower(e.email) = lower($2)`, existingSessionA, emailA); err != nil {
		t.Fatalf("预置账号 A 已有会话失败: %v", err)
	}
	existingCookieA := &http.Cookie{Name: sessionCookie, Value: existingSessionA}

	// 模拟“新会话写入后回读失败”：回读被调用时会话行必须已经存在且未被吊销。
	var failedSessionID string
	readbackCalls := 0
	identitySvc.SetAutoLoginReadbackForTest(func(_ context.Context, sessionID string) (identity.Account, error) {
		readbackCalls++
		failedSessionID = sessionID
		var active int
		if err := pool.QueryRow(context.Background(),
			`SELECT count(*) FROM web_sessions WHERE id = $1 AND revoked_at IS NULL`,
			sessionID).Scan(&active); err != nil {
			t.Errorf("回读时查新会话失败: %v", err)
		} else if active != 1 {
			t.Errorf("回读时应看到刚写入的新会话，实际未吊销条数=%d", active)
		}
		return identity.Account{}, errors.New("模拟会话写入后回读失败")
	})
	t.Cleanup(func() { identitySvc.SetAutoLoginReadbackForTest(nil) })

	// 请求携带 A 自己的已有会话：不算跨账号冲突，仍走首次激活 + 自动登录。
	rec := postVerifyForTest(t, h, `{"email":"`+emailA+`","code":"`+codeA+`","autoLogin":true}`, existingCookieA)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("回读失败应降级为 204（需手动登录），实际 %d（body=%s）", rec.Code, rec.Body.String())
	}
	if rec.Body.Len() != 0 {
		t.Fatalf("降级 204 不应有响应体，实际 %q", rec.Body.String())
	}
	if cookies := rec.Result().Cookies(); len(cookies) != 0 {
		t.Fatalf("降级 204 不该下发 cookie，实际 %+v", cookies)
	}
	if readbackCalls != 1 {
		t.Fatalf("应调用一次回读，实际 %d", readbackCalls)
	}
	if failedSessionID == "" || failedSessionID == existingSessionA {
		t.Fatalf("自动登录应新建独立会话，实际 sessionID=%q", failedSessionID)
	}
	identitySvc.SetAutoLoginReadbackForTest(nil)

	// 激活结果保留：邮箱已验证、账号 active。
	var status string
	var verified bool
	if err := pool.QueryRow(ctx, `
SELECT a.status, e.verified_at IS NOT NULL FROM accounts a
JOIN account_emails e ON e.account_id = a.id
WHERE lower(e.email) = lower($1)`, emailA).Scan(&status, &verified); err != nil {
		t.Fatalf("查账号 A 状态失败: %v", err)
	}
	if status != "active" || !verified {
		t.Fatalf("降级后账号 A 应保留激活，实际 status=%q verified=%v", status, verified)
	}

	// 本次未交付的新会话已吊销；A 、B 的已有会话都不受影响且仍可用。
	var failedRevoked bool
	if err := pool.QueryRow(ctx, `
SELECT revoked_at IS NOT NULL FROM web_sessions WHERE id = $1`, failedSessionID).Scan(&failedRevoked); err != nil {
		t.Fatalf("查未交付新会话失败: %v", err)
	}
	if !failedRevoked {
		t.Fatalf("本次未交付的新会话应被吊销，实际仍未吊销")
	}
	if got := getMeWithCookie(t, h, existingCookieA); got.Email != emailA || got.Status != api.AccountStatusActive {
		t.Fatalf("账号 A 的已有会话不应被清理，实际 %+v", got)
	}
	if got := getMeWithCookie(t, h, cookieB); got.Email != emailB {
		t.Fatalf("账号 B 的已有会话不应被清理，实际 %+v", got)
	}
	var activeA int
	if err := pool.QueryRow(ctx, `
SELECT count(*) FROM web_sessions s
JOIN accounts a ON a.sub = s.account_sub
JOIN account_emails e ON e.account_id = a.id
WHERE lower(e.email) = lower($1) AND s.revoked_at IS NULL`, emailA).Scan(&activeA); err != nil {
		t.Fatalf("统计账号 A 活跃会话失败: %v", err)
	}
	if activeA != 1 {
		t.Fatalf("账号 A 降级后应只剩 1 条已有活跃会话，实际 %d", activeA)
	}
	if activeB := sessionCountForSub(t, pool, mustSubForEmail(t, pool, emailB)); activeB != 1 {
		t.Fatalf("账号 B 应保留 1 条活跃会话，实际 %d", activeB)
	}

	// 恢复路径 1：同码重试按已验证幂等返回 204，不新建会话，不再走自动登录。
	retry := postVerifyForTest(t, h, `{"email":"`+emailA+`","code":"`+codeA+`","autoLogin":true}`)
	if retry.Code != http.StatusNoContent {
		t.Fatalf("同码重试应幂等 204，实际 %d（body=%s）", retry.Code, retry.Body.String())
	}
	if cookies := retry.Result().Cookies(); len(cookies) != 0 {
		t.Fatalf("同码重试不该下发 cookie，实际 %+v", cookies)
	}
	var totalA, activeAfterRetry int
	if err := pool.QueryRow(ctx, `
SELECT count(*), count(*) FILTER (WHERE revoked_at IS NULL)
FROM web_sessions s
JOIN accounts a ON a.sub = s.account_sub
JOIN account_emails e ON e.account_id = a.id
WHERE lower(e.email) = lower($1)`, emailA).Scan(&totalA, &activeAfterRetry); err != nil {
		t.Fatalf("查账号 A 会话失败: %v", err)
	}
	if totalA != 2 || activeAfterRetry != 1 {
		t.Fatalf("同码重试不应新建会话：total=%d active=%d，想要 2 / 1", totalA, activeAfterRetry)
	}

	// 恢复路径 2：手动登录成功建立新会话，证明“邮箱已验证，请手动登录”可用。
	loginRec := httptest.NewRecorder()
	loginReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login",
		strings.NewReader(`{"identifier":"`+emailA+`","password":"correct-horse-battery"}`))
	loginReq.Header.Set("Content-Type", "application/json")
	h.PostAuthLogin(loginRec, loginReq)
	if loginRec.Code != http.StatusOK {
		t.Fatalf("手动登录应 200，实际 %d（body=%s）", loginRec.Code, loginRec.Body.String())
	}
	loginCookie := requireSessionCookie(t, loginRec)
	var meA api.Me
	if err := json.Unmarshal(loginRec.Body.Bytes(), &meA); err != nil {
		t.Fatalf("手动登录响应不是合法 Me: %v", err)
	}
	if meA.Email != emailA || meA.Status != api.AccountStatusActive {
		t.Fatalf("手动登录 Me 不对: %+v", meA)
	}
	if got := getMeWithCookie(t, h, loginCookie); got.Email != emailA {
		t.Fatalf("手动登录会话应可用，实际 %+v", got)
	}
}

// 事故现场：CreateWebSession 的写入已在服务端提交，但客户端超时/断连收到错误。
// 降级口径（#865 复审 F1）：仍保留邮箱已验证与账号 active，按本次新会话 ID 幂等吊销，
// 返回 204（无 cookie/body）；该账号或其他账号已有会话不受影响。
func TestIntegrationVerifyEmailAutoLoginCreateSessionErrorDegradesToManualLogin(t *testing.T) {
	pool := integrationPool(t)
	resetVerifyEmailTables(t, pool)
	ctx := context.Background()
	box := &captureMailer{}
	identitySvc := integrationIdentity(t, pool)
	h := New(pool, store.New(pool), identitySvc, box, nil)

	// 账号 B 已有有效会话。
	const emailB = "it-degrade-create-b@example.com"
	codeB := registerPendingForTest(t, h, box, emailB, "it-degrade-create-b")
	recB := postVerifyForTest(t, h, `{"email":"`+emailB+`","code":"`+codeB+`","autoLogin":true}`)
	if recB.Code != http.StatusOK {
		t.Fatalf("账号 B 验证应 200，实际 %d（body=%s）", recB.Code, recB.Body.String())
	}
	cookieB := requireSessionCookie(t, recB)

	// 待验证账号 A 并预置一条 A 自己已有的会话。
	const emailA = "it-degrade-create-a@example.com"
	codeA := registerPendingForTest(t, h, box, emailA, "it-degrade-create-a")
	const existingSessionA = "it-degrade-create-existing-a-session"
	if _, err := pool.Exec(ctx, `
INSERT INTO web_sessions (id, account_sub, username, display_name, role, status, verified_at)
SELECT $1, a.sub, p.username, p.display_name, a.role, a.status, now()
FROM accounts a
JOIN profiles p ON p.account_id = a.id
JOIN account_emails e ON e.account_id = a.id
WHERE lower(e.email) = lower($2)`, existingSessionA, emailA); err != nil {
		t.Fatalf("预置账号 A 已有会话失败: %v", err)
	}
	existingCookieA := &http.Cookie{Name: sessionCookie, Value: existingSessionA}

	// 模拟“写入已提交但客户端收到错误”：先真实写入 web_sessions，再返回错误。
	var failedSessionID string
	createCalls := 0
	identitySvc.SetAutoLoginCreateSessionForTest(func(ctx context.Context, params store.CreateWebSessionParams) error {
		createCalls++
		failedSessionID = params.ID
		if err := store.New(pool).CreateWebSession(ctx, params); err != nil {
			t.Errorf("模拟写入会话失败: %v", err)
			return err
		}
		var active int
		if err := pool.QueryRow(ctx,
			`SELECT count(*) FROM web_sessions WHERE id = $1 AND revoked_at IS NULL`,
			params.ID).Scan(&active); err != nil {
			t.Errorf("写入后查新会话失败: %v", err)
		} else if active != 1 {
			t.Errorf("写入后应看到 1 条未吊销新会话，实际 %d", active)
		}
		return errors.New("模拟会话写入已提交但客户端收到错误")
	})
	t.Cleanup(func() { identitySvc.SetAutoLoginCreateSessionForTest(nil) })

	rec := postVerifyForTest(t, h, `{"email":"`+emailA+`","code":"`+codeA+`","autoLogin":true}`, existingCookieA)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("写入报错应降级为 204（需手动登录），实际 %d（body=%s）", rec.Code, rec.Body.String())
	}
	if rec.Body.Len() != 0 {
		t.Fatalf("降级 204 不应有响应体，实际 %q", rec.Body.String())
	}
	if cookies := rec.Result().Cookies(); len(cookies) != 0 {
		t.Fatalf("降级 204 不该下发 cookie，实际 %+v", cookies)
	}
	if createCalls != 1 {
		t.Fatalf("应调用一次建会话，实际 %d", createCalls)
	}
	if failedSessionID == "" || failedSessionID == existingSessionA {
		t.Fatalf("自动登录应生成独立新会话，实际 sessionID=%q", failedSessionID)
	}
	identitySvc.SetAutoLoginCreateSessionForTest(nil)

	// 激活结果保留。
	var status string
	var verified bool
	if err := pool.QueryRow(ctx, `
SELECT a.status, e.verified_at IS NOT NULL FROM accounts a
JOIN account_emails e ON e.account_id = a.id
WHERE lower(e.email) = lower($1)`, emailA).Scan(&status, &verified); err != nil {
		t.Fatalf("查账号 A 状态失败: %v", err)
	}
	if status != "active" || !verified {
		t.Fatalf("降级后账号 A 应保留激活，实际 status=%q verified=%v", status, verified)
	}

	// 已写入但未交付的新会话被幂等吊销；该账号与 B 的已有会话仍可用。
	var stillActive int
	if err := pool.QueryRow(ctx, `
SELECT count(*) FROM web_sessions WHERE id = $1 AND revoked_at IS NULL`, failedSessionID).Scan(&stillActive); err != nil {
		t.Fatalf("查未交付新会话失败: %v", err)
	}
	if stillActive != 0 {
		t.Fatalf("本次新会话应已吊销，实际仍有 %d 条活跃行", stillActive)
	}
	var failedRevoked bool
	if err := pool.QueryRow(ctx, `
SELECT revoked_at IS NOT NULL FROM web_sessions WHERE id = $1`, failedSessionID).Scan(&failedRevoked); err != nil {
		t.Fatalf("查新会话吊销标记失败: %v", err)
	}
	if !failedRevoked {
		t.Fatalf("本次新会话应留有吊销标记")
	}
	if got := getMeWithCookie(t, h, existingCookieA); got.Email != emailA || got.Status != api.AccountStatusActive {
		t.Fatalf("账号 A 的已有会话不应被清理，实际 %+v", got)
	}
	if got := getMeWithCookie(t, h, cookieB); got.Email != emailB {
		t.Fatalf("账号 B 的已有会话不应被清理，实际 %+v", got)
	}
	var totalA, activeA int
	if err := pool.QueryRow(ctx, `
SELECT count(*), count(*) FILTER (WHERE revoked_at IS NULL)
FROM web_sessions s
JOIN accounts a ON a.sub = s.account_sub
JOIN account_emails e ON e.account_id = a.id
WHERE lower(e.email) = lower($1)`, emailA).Scan(&totalA, &activeA); err != nil {
		t.Fatalf("统计账号 A 会话失败: %v", err)
	}
	if totalA != 2 || activeA != 1 {
		t.Fatalf("账号 A 应只保留 1 条已有活跃会话，实际 total=%d active=%d", totalA, activeA)
	}
	if activeB := sessionCountForSub(t, pool, mustSubForEmail(t, pool, emailB)); activeB != 1 {
		t.Fatalf("账号 B 应保留 1 条活跃会话，实际 %d", activeB)
	}

	// 同码重试幂等 204，不新建会话；密码手动登录可恢复。
	retry := postVerifyForTest(t, h, `{"email":"`+emailA+`","code":"`+codeA+`","autoLogin":true}`)
	if retry.Code != http.StatusNoContent {
		t.Fatalf("同码重试应幂等 204，实际 %d（body=%s）", retry.Code, retry.Body.String())
	}
	if cookies := retry.Result().Cookies(); len(cookies) != 0 {
		t.Fatalf("同码重试不该下发 cookie，实际 %+v", cookies)
	}
	loginRec := httptest.NewRecorder()
	loginReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login",
		strings.NewReader(`{"identifier":"`+emailA+`","password":"correct-horse-battery"}`))
	loginReq.Header.Set("Content-Type", "application/json")
	h.PostAuthLogin(loginRec, loginReq)
	if loginRec.Code != http.StatusOK {
		t.Fatalf("手动登录应 200，实际 %d（body=%s）", loginRec.Code, loginRec.Body.String())
	}
	loginCookie := requireSessionCookie(t, loginRec)
	if got := getMeWithCookie(t, h, loginCookie); got.Email != emailA {
		t.Fatalf("手动登录会话应可用，实际 %+v", got)
	}
}

func mustSubForEmail(t *testing.T, pool *pgxpool.Pool, email string) string {
	t.Helper()
	var sub string
	if err := pool.QueryRow(context.Background(), `
SELECT a.sub FROM accounts a JOIN account_emails e ON e.account_id = a.id
WHERE lower(e.email) = lower($1)`, email).Scan(&sub); err != nil {
		t.Fatalf("查账号 sub 失败: %v", err)
	}
	return sub
}
