package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

func trialHTTPTag() string {
	return fmt.Sprintf("%08x", uint32(time.Now().UnixNano()))
}

func insertPublishedDemoForTrial(t *testing.T, pool *pgxpool.Pool, slug, title string, authorID *int64, guestName string) {
	t.Helper()
	ctx := context.Background()
	var demoID int64
	if err := pool.QueryRow(ctx, `
		INSERT INTO demos (slug, title, author_id, guest_name, moderation_state, lifecycle_state)
		VALUES ($1, $2, $3, NULLIF($4, ''), 'approved', 'published')
		RETURNING id`, slug, title, authorID, guestName).Scan(&demoID); err != nil {
		t.Fatalf("插入作品 %s 失败: %v", slug, err)
	}
	var revID int64
	if err := pool.QueryRow(ctx, `
		INSERT INTO demo_revisions (demo_id, rev_no, title, demo_type, source)
		VALUES ($1, 1, $2, 'web', 'upload')
		RETURNING id`, demoID, title).Scan(&revID); err != nil {
		t.Fatalf("插入作品 %s 版本失败: %v", slug, err)
	}
	if _, err := pool.Exec(ctx, `
		UPDATE demos SET current_revision_id = $1, published_revision_id = $1 WHERE id = $2`, revID, demoID); err != nil {
		t.Fatalf("关联作品 %s 版本失败: %v", slug, err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO demo_channels (demo_id, channel, visibility, lang)
		VALUES ($1, 'deep', 'listed', 'zh')`, demoID); err != nil {
		t.Fatalf("建作品 %s 渠道失败: %v", slug, err)
	}
}

func TestIntegrationTrialAuthorPublicAuthorPageAndAnonymousDemo(t *testing.T) {
	pool := integrationPool(t)
	h, q, _ := newIdempotencyHandler(t)
	ctx := context.Background()
	tag := trialHTTPTag()
	scope := identity.TrialAuthorScope{Env: "pre-" + tag, Source: "legacy-" + tag, Batch: "batch-" + tag}
	username, oldID := "t844u"+tag, "author-"+tag
	displayName := "试迁昵称" + tag
	sub := identity.TrialAuthorSub(scope.Env, scope.Source, oldID)
	t.Cleanup(func() { cleanupAuthor(t, pool, sub) })

	trialSvc := identity.NewTrialAuthorService(pool)
	imported, err := trialSvc.Import(ctx, scope, []identity.TrialAuthorInput{{
		OldID: oldID, Username: username, DisplayName: displayName,
	}})
	if err != nil || imported.Counts.Created != 1 || imported.Status != identity.TrialAuthorImportCompleted {
		t.Fatalf("导入试迁作者失败: %+v err=%v", imported, err)
	}
	rec, err := q.GetTrialAuthorBySourceOldID(ctx, store.GetTrialAuthorBySourceOldIDParams{
		Env: scope.Env, Source: scope.Source, OldID: oldID,
	})
	if err != nil {
		t.Fatalf("读取试迁作者失败: %v", err)
	}
	if rec.Sub != sub || rec.Status != "active" || rec.Role != "user" {
		t.Fatalf("试迁作者目标状态不对: %+v", rec)
	}

	slug1, slug2 := "it-844-a-"+tag, "it-844-b-"+tag
	insertPublishedDemoForTrial(t, pool, slug1, "试迁作品一", &rec.UserID, "")
	insertPublishedDemoForTrial(t, pool, slug2, "试迁作品二", &rec.UserID, "")
	// 匿名作品：guest_name 故意与试迁作者用户名/昵称相同，也不得被自动认领。
	anonSlug := "it-844-anon-" + tag
	insertPublishedDemoForTrial(t, pool, anonSlug, "匿名作品", nil, username)

	// 作者页：资料只保留公开昵称，作品计数与列表聚合到同一旧作者。
	recorder := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/v1/users/"+username, nil)
	h.GetUserProfile(recorder, req, strings.ToUpper(username))
	if recorder.Code != http.StatusOK {
		t.Fatalf("试迁作者页 = %d，想要 200（body=%s）", recorder.Code, recorder.Body.String())
	}
	var profile api.PublicProfile
	if err := json.Unmarshal(recorder.Body.Bytes(), &profile); err != nil {
		t.Fatalf("作者页响应不是 JSON: %v", err)
	}
	if profile.Username != username || profile.DisplayName != displayName || profile.DemoCount != 2 ||
		profile.Bio != "" || profile.AvatarUrl != nil {
		t.Fatalf("试迁作者页字段不对: %+v", profile)
	}

	recorder = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/v1/users/"+username+"/demos", nil)
	h.ListUserDemos(recorder, req, username, api.ListUserDemosParams{})
	if recorder.Code != http.StatusOK {
		t.Fatalf("试迁作者作品列表 = %d，想要 200（body=%s）", recorder.Code, recorder.Body.String())
	}
	var list api.ProfileDemoList
	if err := json.Unmarshal(recorder.Body.Bytes(), &list); err != nil {
		t.Fatalf("作者作品列表不是 JSON: %v", err)
	}
	if list.Total != 2 || len(list.Items) != 2 {
		t.Fatalf("试迁作者作品聚合 = total %d / items %d，想要 2", list.Total, len(list.Items))
	}
	seen := map[string]bool{}
	for _, item := range list.Items {
		seen[item.Slug] = true
		if item.Slug == anonSlug {
			t.Fatalf("匿名作品不得出现在试迁作者聚合里: %+v", item)
		}
	}
	if !seen[slug1] || !seen[slug2] {
		t.Fatalf("试迁作者公开作品缺失: %v", seen)
	}

	// 匿名作品保持 author_id=NULL、guest_name 原样，详情不把它归给任何账号。
	var anonAuthorID *int64
	var guestName string
	if err := pool.QueryRow(ctx, `SELECT author_id, guest_name FROM demos WHERE slug = $1`, anonSlug).Scan(&anonAuthorID, &guestName); err != nil {
		t.Fatalf("读取匿名作品失败: %v", err)
	}
	if anonAuthorID != nil || guestName != username {
		t.Fatalf("匿名作品归属被改动: author_id=%v guest_name=%q", anonAuthorID, guestName)
	}
	recorder = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/v1/demos/"+anonSlug, nil)
	h.GetDemo(recorder, req, anonSlug)
	if recorder.Code != http.StatusOK {
		t.Fatalf("匿名作品详情 = %d，想要 200（body=%s）", recorder.Code, recorder.Body.String())
	}
	var detail api.DemoDetail
	if err := json.Unmarshal(recorder.Body.Bytes(), &detail); err != nil {
		t.Fatalf("匿名作品详情不是 JSON: %v", err)
	}
	if detail.Author.Username != "" || detail.Author.DisplayName != "" {
		t.Fatalf("匿名作品不应显示为某个账号作者: %+v", detail.Author)
	}

	// 试迁作品详情显示公开昵称；公开列表同样按公开昵称聚合。
	recorder = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/v1/demos/"+slug1, nil)
	h.GetDemo(recorder, req, slug1)
	if recorder.Code != http.StatusOK {
		t.Fatalf("试迁作品详情 = %d，想要 200（body=%s）", recorder.Code, recorder.Body.String())
	}
	detail = api.DemoDetail{}
	if err := json.Unmarshal(recorder.Body.Bytes(), &detail); err != nil {
		t.Fatalf("试迁作品详情不是 JSON: %v", err)
	}
	if detail.Author.Username != username || detail.Author.DisplayName != displayName {
		t.Fatalf("试迁作品作者展示不对: %+v", detail.Author)
	}

	// HTTP 登录入口同样拒绝试迁用户名（没有凭据也不能被伪造登录）。
	recorder = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/v1/auth/login",
		strings.NewReader(fmt.Sprintf(`{"identifier":%q,"password":"anything-123"}`, username)))
	req.Header.Set("Content-Type", "application/json")
	h.PostAuthLogin(recorder, req)
	if recorder.Code != http.StatusUnauthorized {
		t.Fatalf("试迁用户名登录 = %d，想要 401（body=%s）", recorder.Code, recorder.Body.String())
	}
}
