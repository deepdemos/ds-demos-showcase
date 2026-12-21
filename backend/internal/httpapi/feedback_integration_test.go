package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
)

// 站内反馈（#522）：登录可提交、管理端看得见 open、resolve / dismiss 落状态 + 审计 + 回执通知。
//
// 反例是这几条测试的主体：未登录 401、无 feedback.review 403、字数越界 400、
// 重复裁决 409、越界 decision 400。正向路径只证明「该给的给了」，
// 不证明「不该给的没给」——后者才是安全缺陷的形状（api/negative-cases.json 的判据）。

func feedbackReq(method, path, sid, body string) *http.Request {
	var req *http.Request
	if body == "" {
		req = httptest.NewRequest(method, path, nil)
	} else {
		req = httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
	}
	if sid != "" {
		req.AddCookie(&http.Cookie{Name: sessionCookie, Value: sid})
	}
	return req
}

// submitFeedback 走真实的 handler，返回反馈编号。
func submitFeedback(t *testing.T, h *Handler, sid, body string) int {
	t.Helper()
	rec := httptest.NewRecorder()
	h.SubmitFeedback(rec, feedbackReq(http.MethodPost, "/api/v1/feedback", sid,
		fmt.Sprintf(`{"body":%s}`, quoteJSON(t, body))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("提交反馈 = %d（body=%s）", rec.Code, rec.Body.String())
	}
	var receipt api.FeedbackReceipt
	if err := json.Unmarshal(rec.Body.Bytes(), &receipt); err != nil {
		t.Fatalf("回执不是合法 JSON: %v", err)
	}
	if receipt.Status != api.FeedbackReceiptStatusOpen {
		t.Fatalf("回执 status = %s，想要 open", receipt.Status)
	}
	return receipt.Id
}

func quoteJSON(t *testing.T, s string) string {
	t.Helper()
	raw, err := json.Marshal(s)
	if err != nil {
		t.Fatalf("序列化失败: %v", err)
	}
	return string(raw)
}

func TestIntegrationFeedbackSubmitAndResolve(t *testing.T) {
	h, _, idSvc := newIdempotencyHandler(t)
	pool := integrationPool(t)

	author, sid := registerVerified(t, pool, idSvc, identity.RegisterInput{
		Email:       "it-feedback-author@example.com",
		Password:    "correct-horse-battery",
		Username:    "it-feedback-author",
		DisplayName: "反馈者",
	})
	t.Cleanup(func() { cleanupAuthor(t, pool, author.Sub) })
	admin, adminSID := registerMismatchedAdmin(t, pool, idSvc, "fbkadm")

	id := submitFeedback(t, h, sid, "希望作品详情页能显示更新时间，谢谢。")

	// 管理端默认列表（open）能看见这条。
	rec := httptest.NewRecorder()
	h.ListAdminFeedback(rec, feedbackReq(http.MethodGet, "/api/v1/admin/feedback", adminSID, ""),
		api.ListAdminFeedbackParams{})
	if rec.Code != http.StatusOK {
		t.Fatalf("反馈列表 = %d（body=%s）", rec.Code, rec.Body.String())
	}
	var list api.AdminFeedbackList
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatalf("列表不是合法 JSON: %v", err)
	}
	found := false
	for _, item := range list.Items {
		if item.Id == id {
			found = true
			if item.Status != api.AdminFeedbackStatusOpen || item.AuthorName != "反馈者" {
				t.Fatalf("列表项 = %+v，想要 open / 反馈者", item)
			}
		}
	}
	if !found {
		t.Fatalf("列表里没有刚提交的反馈 %d：%+v", id, list.Items)
	}

	// resolve：走统一入口（真路由），落 resolved。
	rec = httptest.NewRecorder()
	NewRouter(h, nil, nil).ServeHTTP(rec, feedbackReq(http.MethodPost,
		fmt.Sprintf("/api/v1/admin/reviews/feedback/%d", id), adminSID,
		`{"decision":"resolve","reason":"已记录，下个版本处理"}`))
	if rec.Code != http.StatusOK {
		t.Fatalf("resolve 反馈 = %d（body=%s）", rec.Code, rec.Body.String())
	}
	var result api.ReviewResult
	if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
		t.Fatalf("裁决结果不是合法 JSON: %v", err)
	}
	if result.ModerationState != api.ReviewResultModerationStateResolved ||
		result.Kind == nil || *result.Kind != api.ReviewResultKindFeedback {
		t.Fatalf("裁决结果 = %+v，想要 resolved / feedback", result)
	}

	var status string
	var handledBy int64
	if err := pool.QueryRow(context.Background(), `
SELECT status, COALESCE(handled_by, 0) FROM feedbacks WHERE id = $1`, id).Scan(&status, &handledBy); err != nil {
		t.Fatalf("读反馈失败: %v", err)
	}
	if status != "resolved" || handledBy == 0 {
		t.Fatalf("落库结果 = %s / handled_by=%d，想要 resolved + 非空处理人", status, handledBy)
	}

	// 审计：entity_type=feedback、action=review、actor 是管理员账号。
	var auditActorID int64
	var afterStatus string
	if err := pool.QueryRow(context.Background(), `
SELECT actor_id, after->>'status' FROM audit_log
WHERE entity_type = 'feedback' AND action = 'review' AND entity_id = $1`, id).Scan(&auditActorID, &afterStatus); err != nil {
		t.Fatalf("读反馈审计失败: %v", err)
	}
	if auditActorID != admin.ID || afterStatus != "resolved" {
		t.Fatalf("审计 = actor %d / after %s，想要 %d / resolved", auditActorID, afterStatus, admin.ID)
	}

	// 回执：提交人收到 feedback.resolved。
	var notices int
	if err := pool.QueryRow(context.Background(), `
SELECT count(*) FROM notifications n
JOIN accounts ac ON ac.id = n.account_id
WHERE ac.sub = $1 AND n.kind = 'feedback.resolved'
  AND n.object_type = 'feedback' AND n.object_key = $2`, author.Sub, fmt.Sprint(id)).Scan(&notices); err != nil {
		t.Fatalf("读反馈通知失败: %v", err)
	}
	if notices != 1 {
		t.Fatalf("feedback.resolved 通知 = %d 条，想要 1 条", notices)
	}
	other := mkAdmin(t, pool, idSvc, "fbkprivacy")
	if _, err := pool.Exec(context.Background(), "UPDATE accounts SET status='deleted',closed_at=now() WHERE sub IN ($1,$2)", author.Sub, admin.Sub); err != nil {
		t.Fatal(err)
	}
	rec = httptest.NewRecorder()
	state := api.ListAdminFeedbackParamsStatus("resolved")
	h.ListAdminFeedback(rec, feedbackReq(http.MethodGet, "/api/v1/admin/feedback", other, ""), api.ListAdminFeedbackParams{Status: &state})
	var resolved api.AdminFeedbackList
	if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &resolved) != nil {
		t.Fatalf("已处理列表: %s", rec.Body.String())
	}
	for _, item := range resolved.Items {
		if item.Id == id {
			if item.AuthorName != "" || item.HandledByName != nil || item.HandledAt == nil {
				t.Fatalf("注销后列表: %+v", item)
			}
			return
		}
	}
	t.Fatal("注销后缺少反馈记录")

}

func TestIntegrationFeedbackDismissNotifiesSubmitter(t *testing.T) {
	h, _, idSvc := newIdempotencyHandler(t)
	pool := integrationPool(t)

	author, sid := registerVerified(t, pool, idSvc, identity.RegisterInput{
		Email:       "it-feedback-dismiss@example.com",
		Password:    "correct-horse-battery",
		Username:    "it-feedback-dismiss",
		DisplayName: "被忽略者",
	})
	t.Cleanup(func() { cleanupAuthor(t, pool, author.Sub) })
	adminSID := mkAdmin(t, pool, idSvc, "fbkdis")

	id := submitFeedback(t, h, sid, "这个功能也许可以不要，随便说说看。")

	rec := httptest.NewRecorder()
	NewRouter(h, nil, nil).ServeHTTP(rec, feedbackReq(http.MethodPost,
		fmt.Sprintf("/api/v1/admin/reviews/feedback/%d", id), adminSID,
		`{"decision":"dismiss","reason":"暂不在路线图上"}`))
	if rec.Code != http.StatusOK {
		t.Fatalf("dismiss 反馈 = %d（body=%s）", rec.Code, rec.Body.String())
	}

	var status string
	if err := pool.QueryRow(context.Background(), `SELECT status FROM feedbacks WHERE id = $1`, id).Scan(&status); err != nil {
		t.Fatalf("读反馈失败: %v", err)
	}
	if status != "dismissed" {
		t.Fatalf("落库结果 = %s，想要 dismissed", status)
	}

	var notices int
	if err := pool.QueryRow(context.Background(), `
SELECT count(*) FROM notifications n
JOIN accounts ac ON ac.id = n.account_id
WHERE ac.sub = $1 AND n.kind = 'feedback.dismissed'`, author.Sub).Scan(&notices); err != nil {
		t.Fatalf("读反馈通知失败: %v", err)
	}
	if notices != 1 {
		t.Fatalf("feedback.dismissed 通知 = %d 条，想要 1 条", notices)
	}

	// 已裁决的行不再出现在默认（open）列表里。
	rec = httptest.NewRecorder()
	h.ListAdminFeedback(rec, feedbackReq(http.MethodGet, "/api/v1/admin/feedback", adminSID, ""),
		api.ListAdminFeedbackParams{})
	var list api.AdminFeedbackList
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatalf("列表不是合法 JSON: %v", err)
	}
	for _, item := range list.Items {
		if item.Id == id {
			t.Fatalf("已 dismiss 的反馈仍出现在 open 列表：%+v", item)
		}
	}
}

func TestIntegrationFeedbackValidationAndAuth(t *testing.T) {
	h, _, idSvc := newIdempotencyHandler(t)
	pool := integrationPool(t)

	author, sid := registerVerified(t, pool, idSvc, identity.RegisterInput{
		Email:       "it-feedback-valid@example.com",
		Password:    "correct-horse-battery",
		Username:    "it-feedback-valid",
		DisplayName: "边界用户",
	})
	t.Cleanup(func() { cleanupAuthor(t, pool, author.Sub) })

	// 未登录：401。
	rec := httptest.NewRecorder()
	h.SubmitFeedback(rec, feedbackReq(http.MethodPost, "/api/v1/feedback", "",
		`{"body":"一段足够长的反馈正文"}`))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("未登录提交 = %d，想要 401", rec.Code)
	}

	// 字数越界：9 与 2001 都 400；10 与 2000 都能过。
	for _, tc := range []struct {
		name string
		body string
		want int
	}{
		{"9 字", strings.Repeat("反", 9), http.StatusBadRequest},
		{"空白包裹后不足 10 字", "   " + strings.Repeat("反", 9) + "   ", http.StatusBadRequest},
		{"全长空白", strings.Repeat(" ", 20), http.StatusBadRequest},
		{"2001 字", strings.Repeat("反", 2001), http.StatusBadRequest},
		{"10 字", strings.Repeat("反", 10), http.StatusCreated},
		{"2000 字", strings.Repeat("反", 2000), http.StatusCreated},
	} {
		rec := httptest.NewRecorder()
		h.SubmitFeedback(rec, feedbackReq(http.MethodPost, "/api/v1/feedback", sid,
			fmt.Sprintf(`{"body":%s}`, quoteJSON(t, tc.body))))
		if rec.Code != tc.want {
			t.Fatalf("%s：提交 = %d，想要 %d（body=%s）", tc.name, rec.Code, tc.want, rec.Body.String())
		}
	}

	// 形状不对：不是 JSON / 缺 body / 多一个字段（additionalProperties: false）。
	for _, raw := range []string{`not-json`, `{}`, `{"body":"一段足够长的反馈正文","extra":1}`} {
		rec := httptest.NewRecorder()
		h.SubmitFeedback(rec, feedbackReq(http.MethodPost, "/api/v1/feedback", sid, raw))
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("请求体 %s = %d，想要 400", raw, rec.Code)
		}
	}
	if _, err := pool.Exec(context.Background(), "UPDATE web_sessions SET expires_at=now()-interval '1 minute' WHERE id=$1", sid); err != nil {
		t.Fatal(err)
	}
	rec = httptest.NewRecorder()
	h.SubmitFeedback(rec, feedbackReq(http.MethodPost, "/api/v1/feedback", sid, `{"body":"一段足够长的反馈正文"}`))
	if rec.Code != 401 || !strings.Contains(rec.Body.String(), "请先登录") {
		t.Fatalf("过期会话: %d %s", rec.Code, rec.Body.String())
	}

}

func TestIntegrationFeedbackRequirePermission(t *testing.T) {
	h, _, idSvc := newIdempotencyHandler(t)
	pool := integrationPool(t)

	plain, plainSID := registerVerified(t, pool, idSvc, identity.RegisterInput{
		Email:       "it-feedback-plain@example.com",
		Password:    "correct-horse-battery",
		Username:    "it-feedback-plain",
		DisplayName: "普通用户",
	})
	t.Cleanup(func() { cleanupAuthor(t, pool, plain.Sub) })

	id := submitFeedback(t, h, plainSID, "普通用户给自己提的一条反馈内容。")

	// 没有 feedback.review 的用户：列表 403。
	rec := httptest.NewRecorder()
	h.ListAdminFeedback(rec, feedbackReq(http.MethodGet, "/api/v1/admin/feedback", plainSID, ""),
		api.ListAdminFeedbackParams{})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("普通用户列表 = %d，想要 403", rec.Code)
	}

	// 未登录：列表 401。
	rec = httptest.NewRecorder()
	h.ListAdminFeedback(rec, feedbackReq(http.MethodGet, "/api/v1/admin/feedback", "", ""),
		api.ListAdminFeedbackParams{})
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("未登录列表 = %d，想要 401", rec.Code)
	}

	// 没有 feedback.review 的用户：裁决 403，且状态没被改。
	rec = httptest.NewRecorder()
	NewRouter(h, nil, nil).ServeHTTP(rec, feedbackReq(http.MethodPost,
		fmt.Sprintf("/api/v1/admin/reviews/feedback/%d", id), plainSID,
		`{"decision":"resolve"}`))
	if rec.Code != http.StatusForbidden {
		t.Fatalf("普通用户裁决 = %d，想要 403（body=%s）", rec.Code, rec.Body.String())
	}
	var status string
	if err := pool.QueryRow(context.Background(), `SELECT status FROM feedbacks WHERE id = $1`, id).Scan(&status); err != nil {
		t.Fatalf("读反馈失败: %v", err)
	}
	if status != "open" {
		t.Fatalf("被拒后反馈状态 = %s，应仍为 open", status)
	}

	// 未登录：裁决 401。
	rec = httptest.NewRecorder()
	NewRouter(h, nil, nil).ServeHTTP(rec, feedbackReq(http.MethodPost,
		fmt.Sprintf("/api/v1/admin/reviews/feedback/%d", id), "", `{"decision":"resolve"}`))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("未登录裁决 = %d，想要 401", rec.Code)
	}
}

func TestIntegrationFeedbackReviewRejectsBadInput(t *testing.T) {
	h, _, idSvc := newIdempotencyHandler(t)
	pool := integrationPool(t)

	author, sid := registerVerified(t, pool, idSvc, identity.RegisterInput{
		Email:       "it-feedback-bad@example.com",
		Password:    "correct-horse-battery",
		Username:    "it-feedback-bad",
		DisplayName: "错例用户",
	})
	t.Cleanup(func() { cleanupAuthor(t, pool, author.Sub) })
	adminSID := mkAdmin(t, pool, idSvc, "fbkbad")

	id := submitFeedback(t, h, sid, "这条反馈用来测各种非法裁决路径。")

	// 不存在：404。
	rec := httptest.NewRecorder()
	NewRouter(h, nil, nil).ServeHTTP(rec, feedbackReq(http.MethodPost,
		"/api/v1/admin/reviews/feedback/99999999", adminSID, `{"decision":"resolve"}`))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("不存在反馈裁决 = %d，想要 404（body=%s）", rec.Code, rec.Body.String())
	}

	// decision 越界（approve 是作品/提案的取值）：400，不静默当成 resolve。
	rec = httptest.NewRecorder()
	NewRouter(h, nil, nil).ServeHTTP(rec, feedbackReq(http.MethodPost,
		fmt.Sprintf("/api/v1/admin/reviews/feedback/%d", id), adminSID, `{"decision":"approve"}`))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("越界 decision = %d，想要 400（body=%s）", rec.Code, rec.Body.String())
	}

	// id 不是正整数：400。
	rec = httptest.NewRecorder()
	NewRouter(h, nil, nil).ServeHTTP(rec, feedbackReq(http.MethodPost,
		"/api/v1/admin/reviews/feedback/abc", adminSID, `{"decision":"resolve"}`))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("非数字 id = %d，想要 400", rec.Code)
	}

	// 正常裁决一次，再裁决一次：409。
	rec = httptest.NewRecorder()
	NewRouter(h, nil, nil).ServeHTTP(rec, feedbackReq(http.MethodPost,
		fmt.Sprintf("/api/v1/admin/reviews/feedback/%d", id), adminSID, `{"decision":"resolve"}`))
	if rec.Code != http.StatusOK {
		t.Fatalf("首次裁决 = %d（body=%s）", rec.Code, rec.Body.String())
	}
	rec = httptest.NewRecorder()
	NewRouter(h, nil, nil).ServeHTTP(rec, feedbackReq(http.MethodPost,
		fmt.Sprintf("/api/v1/admin/reviews/feedback/%d", id), adminSID, `{"decision":"dismiss"}`))
	if rec.Code != http.StatusConflict {
		t.Fatalf("重复裁决 = %d，想要 409（body=%s）", rec.Code, rec.Body.String())
	}
}

func TestIntegrationFeedbackQuota(t *testing.T) {
	h, _, svc := newIdempotencyHandler(t)
	pool := integrationPool(t)
	a, sid := registerVerified(t, pool, svc, identity.RegisterInput{Email: "it-fbquota@example.com", Username: "it-fbquota", DisplayName: "额度用户", Password: "correct-horse-battery"})
	t.Cleanup(func() { cleanupAuthor(t, pool, a.Sub) })
	post := func() int {
		rec := httptest.NewRecorder()
		h.SubmitFeedback(rec, feedbackReq(http.MethodPost, "/api/v1/feedback", sid, `{"body":"这是一条用于测试额度的反馈"}`))
		return rec.Code
	}
	check := func(want int) {
		t.Helper()
		if got := post(); got != want {
			t.Fatalf("提交反馈 = %d, want %d", got, want)
		}
	}
	for range 4 {
		check(201)
	}
	results := make(chan int, 2)
	for range 2 {
		go func() { results <- post() }()
	}
	x, y := <-results, <-results
	if !(x == 201 && y == 429 || x == 429 && y == 201) {
		t.Fatalf("并发抢最后一个名额: %d %d", x, y)
	}
	check(429)
	other, otherSID := registerVerified(t, pool, svc, identity.RegisterInput{Email: "it-fbother@example.com", Username: "it-fbother", DisplayName: "另一用户", Password: "correct-horse-battery"})
	t.Cleanup(func() { cleanupAuthor(t, pool, other.Sub) })
	submitFeedback(t, h, otherSID, "另一个账号仍然可以正常反馈")
	age := func(hours int) {
		if _, err := pool.Exec(context.Background(), "UPDATE feedbacks SET created_at=created_at-$2::int*interval '1 hour' WHERE account_id=$1", a.ID, hours); err != nil {
			t.Fatal(err)
		}
	}
	for range 3 {
		age(2)
		for range 5 {
			check(201)
		}
	}
	age(2)
	check(429)
	age(24)
	check(201)
}
