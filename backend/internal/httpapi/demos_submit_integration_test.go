package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/demo"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/platform/storage"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// 单文件作品（.html / .svg）必须能真的提交成功。
//
// 这条测试存在的理由：落盘走的是 `os.CreateTemp("", "demo-upload-*")`，**临时文件没有
// 扩展名**。类型判断一旦读的是落盘路径而不是客户端文件名，`filepath.Ext` 恒为空串，
// 所有单文件投稿都会 415「不支持的作品包类型」——而 zip 走魔数嗅探不受影响，所以
// 只传 zip 的用例一路绿。用户是点着页面把它点出来的。
func TestIntegrationSubmitSingleFilePackage(t *testing.T) {
	pool := integrationPool(t)
	q := store.New(pool)
	idSvc := integrationIdentity(t, pool)

	files, err := storage.NewLocal(t.TempDir())
	if err != nil {
		t.Fatalf("初始化存储失败: %v", err)
	}
	demoSvc := demo.New(pool, q, files, storage.DefaultLimits(), 200<<20, nil)
	h := New(pool, q, idSvc, nil, demoSvc)

	acc, sid := registerVerified(t, pool, idSvc, identity.RegisterInput{
		Email:       "it-submit-single@example.com",
		Password:    "submittest123",
		Username:    "it-submit-single",
		DisplayName: "单文件作者",
	})
	if err != nil {
		t.Fatalf("注册失败: %v", err)
	}
	t.Cleanup(func() { cleanupAuthor(t, pool, acc.Sub) })

	cases := []struct {
		name     string
		filename string
		body     string
	}{
		{"svg", "作品.svg", `<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>`},
		{"html", "作品.html", `<!doctype html><p>hi</p>`},
		{"htm", "作品.htm", `<!doctype html><p>hi</p>`},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var buf bytes.Buffer
			mw := multipart.NewWriter(&buf)
			if err := mw.WriteField("title", "单文件投稿 "+tc.name); err != nil {
				t.Fatal(err)
			}
			if err := mw.WriteField("demoType", "web"); err != nil {
				t.Fatal(err)
			}
			part, err := mw.CreateFormFile("package", tc.filename)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := part.Write([]byte(tc.body)); err != nil {
				t.Fatal(err)
			}
			if err := mw.Close(); err != nil {
				t.Fatal(err)
			}

			req := httptest.NewRequest(http.MethodPost, "/api/v1/demos", &buf)
			req.Header.Set("Content-Type", mw.FormDataContentType())
			req.AddCookie(&http.Cookie{Name: sessionCookie, Value: sid})

			rec := httptest.NewRecorder()
			h.SubmitDemo(rec, req, api.SubmitDemoParams{})

			if rec.Code != http.StatusCreated {
				t.Fatalf("状态码 = %d，想要 201；响应体：%s", rec.Code, rec.Body.String())
			}
		})
	}
}

// 未登录投稿必须 401，且不能建出任何行。
//
// 这条以前没有：投稿用例只走成功路径，鉴权坏了也一路绿。反例矩阵把它逼出来了。
func TestIntegrationSubmitRequiresLogin(t *testing.T) {
	pool := integrationPool(t)
	q := store.New(pool)
	files, err := storage.NewLocal(t.TempDir())
	if err != nil {
		t.Fatalf("初始化存储失败: %v", err)
	}
	demoSvc := demo.New(pool, q, files, storage.DefaultLimits(), 200<<20, nil)
	h := New(pool, q, integrationIdentity(t, pool), nil, demoSvc)

	var before int64
	if err := pool.QueryRow(context.Background(), `SELECT count(*) FROM demos`).Scan(&before); err != nil {
		t.Fatalf("数作品失败: %v", err)
	}

	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	if err := mw.WriteField("title", "没有登录的投稿"); err != nil {
		t.Fatal(err)
	}
	if err := mw.WriteField("demoType", "web"); err != nil {
		t.Fatal(err)
	}
	part, err := mw.CreateFormFile("package", "index.html")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := part.Write([]byte(`<!doctype html><p>hi</p>`)); err != nil {
		t.Fatal(err)
	}
	if err := mw.Close(); err != nil {
		t.Fatal(err)
	}

	req := httptest.NewRequest(http.MethodPost, "/api/v1/demos", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	rec := httptest.NewRecorder()
	h.SubmitDemo(rec, req, api.SubmitDemoParams{})

	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("未登录投稿 = %d，想要 401；响应体：%s", rec.Code, rec.Body.String())
	}
	var after int64
	if err := pool.QueryRow(context.Background(), `SELECT count(*) FROM demos`).Scan(&after); err != nil {
		t.Fatalf("数作品失败: %v", err)
	}
	if after != before {
		t.Fatalf("被拒的投稿建出了行：%d → %d", before, after)
	}
}

// setAutoApproveSettingRows 直接写两条已停用站点参数的覆盖值。
//
// #798 停用之后 PUT /api/v1/admin/settings 对两键返回 422；集成测试要模拟迁移前
// 遗留的 site_settings 覆盖值（含 true），只能从库层种入——这正是要钉住的现场：
// 即使库里留着 true，投稿也必须仍是 pending + draft，不能绕过审核或自动公开。
func setAutoApproveSettingRows(t *testing.T, pool *pgxpool.Pool, global, anon bool) {
	t.Helper()
	ctx := context.Background()
	for _, kv := range []struct {
		key string
		val bool
	}{
		{"demo.auto_approve", global},
		{"demo.anonymous_auto_approve", anon},
	} {
		if _, err := pool.Exec(ctx, `
			INSERT INTO site_settings (key, value_type, value)
			VALUES ($1, 'boolean', to_jsonb($2::boolean))
			ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
			kv.key, kv.val); err != nil {
			t.Fatalf("种入停用参数 %s=%v 失败: %v", kv.key, kv.val, err)
		}
	}
}

// submitProbeMultipart 走真实路由 POST /api/v1/demos；sid 为空 = 未登录访客。
func submitProbeMultipart(t *testing.T, h *Handler, sid, title string) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	for _, kv := range [][2]string{
		{"title", title},
		{"description", "自动审核停用集成测试"},
		{"demoType", "web"},
	} {
		if err := mw.WriteField(kv[0], kv[1]); err != nil {
			t.Fatalf("写表单字段 %s 失败: %v", kv[0], err)
		}
	}
	part, err := mw.CreateFormFile("package", "index.html")
	if err != nil {
		t.Fatalf("建文件字段失败: %v", err)
	}
	if _, err := part.Write([]byte(`<!doctype html><p>auto approve probe</p>`)); err != nil {
		t.Fatalf("写作品内容失败: %v", err)
	}
	if err := mw.Close(); err != nil {
		t.Fatalf("收尾 multipart 失败: %v", err)
	}

	req := httptest.NewRequest(http.MethodPost, "/api/v1/demos", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	if sid != "" {
		req.AddCookie(&http.Cookie{Name: sessionCookie, Value: sid})
	}
	rec := httptest.NewRecorder()
	NewRouter(h, nil, nil).ServeHTTP(rec, req)
	return rec
}

// publicListHasSlug 匿名读公开列表（按标题关键词筛），判断 slug 是否可见。
func publicListHasSlug(t *testing.T, h *Handler, title, slug string) bool {
	t.Helper()
	rec := getWithSession(t, h, "/api/v1/demos?q="+url.QueryEscape(title)+"&pageSize=200", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("公开列表 = %d，想要 200；响应体：%s", rec.Code, rec.Body.String())
	}
	var list api.DemoList
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatalf("解析公开列表失败: %v", err)
	}
	for _, item := range list.Items {
		if item.Slug == slug {
			return true
		}
	}
	return false
}

// TestIntegrationAutoApproveKeysInactiveKeepTwoStepFlow 钉住 #798 的结论：
// 两键已停用（is_active=false），但即便 site_settings 遗留任意 true/false 组合，
// 登录投稿一律 pending + draft、没有渠道行/公开可见性/自动审核留痕；
// 未登录投稿仍 401 且不落行；已有 pending 不被改动；审核通过后仍须 publish 才公开。
func TestIntegrationAutoApproveKeysInactiveKeepTwoStepFlow(t *testing.T) {
	pool := integrationPool(t)
	ctx := context.Background()
	q := store.New(pool)
	idSvc := integrationIdentity(t, pool)
	files, err := storage.NewLocal(t.TempDir())
	if err != nil {
		t.Fatalf("初始化存储失败: %v", err)
	}
	demoSvc := demo.New(pool, q, files, storage.DefaultLimits(), 200<<20, nil)
	h := New(pool, q, idSvc, nil, demoSvc)

	const (
		autoKey    = "demo.auto_approve"
		anonKey    = "demo.anonymous_auto_approve"
		existingSl = "it-auto-approve-798-existing"
	)
	if _, err := pool.Exec(ctx, `DELETE FROM site_settings WHERE key IN ($1, $2)`, autoKey, anonKey); err != nil {
		t.Fatalf("清理自动审核参数失败: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM site_settings WHERE key IN ($1, $2)`, autoKey, anonKey)
	})

	author, sid := registerVerified(t, pool, idSvc, identity.RegisterInput{
		Email:       "it-auto798@example.com",
		Password:    "autotest1234",
		Username:    "it-auto798",
		DisplayName: "自动审核停用作者",
	})
	t.Cleanup(func() { cleanupAuthor(t, pool, author.Sub) })
	adminSID := mkAdmin(t, pool, idSvc, "auto798")

	// 先造一条已存在的 pending 作品（不经过两键），验证参数值任意遗留也不改写它。
	if _, err := pool.Exec(ctx, `DELETE FROM demos WHERE slug = $1`, existingSl); err != nil {
		t.Fatalf("清理已有待审作品失败: %v", err)
	}
	var existingID int64
	if err := pool.QueryRow(ctx, `
		INSERT INTO demos (slug, title, description, author_id, moderation_state, lifecycle_state)
		VALUES ($1, '已有待审作品', '简介', $2, 'pending', 'draft')
		RETURNING id`, existingSl, author.UserID).Scan(&existingID); err != nil {
		t.Fatalf("造已有待审作品失败: %v", err)
	}

	combos := []struct {
		name         string
		global, anon bool
	}{
		{"true_true", true, true},
		{"true_false", true, false},
		{"false_true", false, true},
		{"false_false", false, false},
	}
	for _, c := range combos {
		t.Run(c.name, func(t *testing.T) {
			setAutoApproveSettingRows(t, pool, c.global, c.anon)
			title := "自动审核停用-798-" + c.name

			rec := submitProbeMultipart(t, h, sid, title)
			if rec.Code != http.StatusCreated {
				t.Fatalf("登录投稿 = %d，想要 201；响应体：%s", rec.Code, rec.Body.String())
			}
			var out api.SubmissionResult
			if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
				t.Fatalf("解析投稿回执失败: %v", err)
			}
			if out.ModerationState != api.SubmissionResultModerationStatePending {
				t.Fatalf("回执 moderationState = %q，想要 pending（两键已停用）", out.ModerationState)
			}
			if out.LifecycleState != api.LifecycleStateDraft {
				t.Fatalf("回执 lifecycleState = %q，想要 draft", out.LifecycleState)
			}

			var demoID int64
			var mod, life string
			var pubNull bool
			if err := pool.QueryRow(ctx, `
				SELECT id, moderation_state, lifecycle_state, published_revision_id IS NULL
				FROM demos WHERE slug = $1`, out.Slug).Scan(&demoID, &mod, &life, &pubNull); err != nil {
				t.Fatalf("查投稿落库失败: %v", err)
			}
			if mod != "pending" || life != "draft" || !pubNull {
				t.Fatalf("落库 = %s / %s / published_revision_id 为空=%v，想要 pending / draft / true",
					mod, life, pubNull)
			}

			var channels, timelines, audits int
			if err := pool.QueryRow(ctx, `
				SELECT
					(SELECT count(*) FROM demo_channels WHERE demo_id = $1),
					(SELECT count(*) FROM demo_timeline WHERE demo_id = $1 AND kind IN ('approve', 'publish')),
					(SELECT count(*) FROM audit_log WHERE entity_type = 'demo' AND entity_id = $1
					   AND action IN ('review', 'status_set'))`, demoID).Scan(&channels, &timelines, &audits); err != nil {
				t.Fatalf("查渠道/留痕失败: %v", err)
			}
			if channels != 0 || timelines != 0 || audits != 0 {
				t.Fatalf("渠道行/approve-publish 时间线/review-status_set 审计 = %d/%d/%d，想要 0/0/0",
					channels, timelines, audits)
			}

			if detail := getDetailFrom(t, h, out.Slug, "", ""); detail.Code != http.StatusNotFound {
				t.Fatalf("匿名详情 = %d，想要 404；响应体：%s", detail.Code, detail.Body.String())
			}
			if publicListHasSlug(t, h, title, out.Slug) {
				t.Fatalf("待审作品 %s 不应出现在公开列表", out.Slug)
			}

			var before, after int
			if err := pool.QueryRow(ctx, `SELECT count(*) FROM demos`).Scan(&before); err != nil {
				t.Fatalf("数作品失败: %v", err)
			}
			anonRec := submitProbeMultipart(t, h, "", "未登录投稿-798-"+c.name)
			if anonRec.Code != http.StatusUnauthorized {
				t.Fatalf("未登录投稿 = %d，想要 401；响应体：%s", anonRec.Code, anonRec.Body.String())
			}
			if err := pool.QueryRow(ctx, `SELECT count(*) FROM demos`).Scan(&after); err != nil {
				t.Fatalf("数作品失败: %v", err)
			}
			if after != before {
				t.Fatalf("未登录投稿被拒后仍建了行：%d → %d", before, after)
			}
		})
	}

	// 已有 pending 作品不被两键的任意遗留值改动（SET-004）。
	var existingMod, existingLife string
	var existingPubNull bool
	if err := pool.QueryRow(ctx, `
		SELECT moderation_state, lifecycle_state, published_revision_id IS NULL
		FROM demos WHERE id = $1`, existingID).Scan(&existingMod, &existingLife, &existingPubNull); err != nil {
		t.Fatalf("查已有待审作品失败: %v", err)
	}
	if existingMod != "pending" || existingLife != "draft" || !existingPubNull {
		t.Fatalf("已有待审作品被改动：%s / %s / published_revision_id 为空=%v",
			existingMod, existingLife, existingPubNull)
	}
	var existingTimeline, existingAudit int
	if err := pool.QueryRow(ctx, `
		SELECT
			(SELECT count(*) FROM demo_timeline WHERE demo_id = $1 AND kind IN ('approve', 'publish')),
			(SELECT count(*) FROM audit_log WHERE entity_type = 'demo' AND entity_id = $1
			   AND action IN ('review', 'status_set'))`, existingID).Scan(&existingTimeline, &existingAudit); err != nil {
		t.Fatalf("查已有待审作品留痕失败: %v", err)
	}
	if existingTimeline != 0 || existingAudit != 0 {
		t.Fatalf("已有待审作品出现自动留痕：timeline %d / audit %d", existingTimeline, existingAudit)
	}

	// 两步流程未被绕过：即使两键遗留 true/true，审核通过也只到 approved + 对外版本指针
	// 且仍是 draft，必须再经管理员 publish 才公开可见。
	setAutoApproveSettingRows(t, pool, true, true)
	title := "自动审核停用-798-两步流"
	rec := submitProbeMultipart(t, h, sid, title)
	if rec.Code != http.StatusCreated {
		t.Fatalf("投稿两步流用例 = %d，想要 201；响应体：%s", rec.Code, rec.Body.String())
	}
	var out api.SubmissionResult
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("解析投稿回执失败: %v", err)
	}
	if out.ModerationState != api.SubmissionResultModerationStatePending || out.LifecycleState != api.LifecycleStateDraft {
		t.Fatalf("两键 true/true 下投稿回执 = %s / %s，想要 pending / draft", out.ModerationState, out.LifecycleState)
	}

	reviewDemo(t, h, adminSID, out.Slug, "approve", "人工审核通过")
	var mod, life string
	var pubNull bool
	if err := pool.QueryRow(ctx, `
		SELECT moderation_state, lifecycle_state, published_revision_id IS NULL
		FROM demos WHERE slug = $1`, out.Slug).Scan(&mod, &life, &pubNull); err != nil {
		t.Fatalf("查审核后状态失败: %v", err)
	}
	if mod != "approved" || life != "draft" || pubNull {
		t.Fatalf("审核通过后 = %s / %s / published_revision_id 为空=%v，想要 approved / draft / false",
			mod, life, pubNull)
	}
	if detail := getDetailFrom(t, h, out.Slug, "", ""); detail.Code != http.StatusNotFound {
		t.Fatalf("审核通过未发布匿名详情 = %d，想要 404；响应体：%s", detail.Code, detail.Body.String())
	}
	if publicListHasSlug(t, h, title, out.Slug) {
		t.Fatalf("审核通过未发布作品 %s 不应出现在公开列表", out.Slug)
	}

	pubRec := postJSONWithSession(t, h, "/api/v1/admin/demos/"+out.Slug+"/publish", adminSID,
		`{"channel":"deep","visibility":"listed"}`)
	if pubRec.Code != http.StatusOK {
		t.Fatalf("发布 = %d，想要 200；响应体：%s", pubRec.Code, pubRec.Body.String())
	}
	if err := pool.QueryRow(ctx, `
		SELECT moderation_state, lifecycle_state FROM demos WHERE slug = $1`, out.Slug).Scan(&mod, &life); err != nil {
		t.Fatalf("查发布后状态失败: %v", err)
	}
	if mod != "approved" || life != "published" {
		t.Fatalf("发布后 = %s / %s，想要 approved / published", mod, life)
	}
	if detail := getDetailFrom(t, h, out.Slug, "", ""); detail.Code != http.StatusOK {
		t.Fatalf("发布后匿名详情 = %d，想要 200；响应体：%s", detail.Code, detail.Body.String())
	}
	if !publicListHasSlug(t, h, title, out.Slug) {
		t.Fatalf("发布后作品 %s 应出现在公开列表", out.Slug)
	}
}
