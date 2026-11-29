package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/demo"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
)

func TestIntegrationPublishedModelCountSurvivesRevisionReview(t *testing.T) {
	h, idSvc, pool := newModelTestHandler(t)
	insertModel(t, pool, "it-model-review-count", "复审计数模型", "active")
	author, sid := registerVerified(t, pool, idSvc, identity.RegisterInput{
		Email: "it-model-rc@example.com", Password: "modelcount1234",
		Username: "it-model-rc", DisplayName: "复审计数作者",
	})
	t.Cleanup(func() { cleanupAuthor(t, pool, author.Sub) })
	rec := submitHTMLWithModels(t, h, sid, "复审期仍公开-"+uniq(), "<!doctype html><p>old</p>", []string{"it-model-review-count"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("投稿 = %d，想要 201；响应体：%s", rec.Code, rec.Body.String())
	}
	var created struct {
		Slug string `json:"slug"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("解析投稿回执失败: %v", err)
	}
	var current int64
	if err := pool.QueryRow(t.Context(), "SELECT current_revision_id FROM demos WHERE slug = $1", created.Slug).
		Scan(&current); err != nil {
		t.Fatalf("读取首次待审版本失败: %v", err)
	}
	var visible int
	if err := pool.QueryRow(t.Context(), `
		SELECT count(*) FROM demo_public_demos WHERE demo_id = $1`, current).Scan(&visible); err != nil {
		t.Fatalf("读取首次待审公开性失败: %v", err)
	}
	if visible != 0 {
		t.Fatal("首次待审版本不能因已有指针提前公开")
	}
	// 先经服务层审核通过并发布，再产生新的待审核 revision。
	adminSid := mkAdmin(t, pool, idSvc, "review-count")
	admin, err := idSvc.Me(t.Context(), adminSid)
	if err != nil {
		t.Fatalf("读取审核员身份失败: %v", err)
	}
	actor := demo.Actor{AccountID: admin.ID, UserID: admin.UserID, Role: admin.Role}
	if _, err := h.demos.Review(t.Context(), actor,
		demo.ReviewInput{Slug: created.Slug, Approve: true}); err != nil {
		t.Fatalf("首次审核通过失败: %v", err)
	}
	if _, err := h.demos.Publish(t.Context(), actor,
		demo.PublishInput{Slug: created.Slug, Channel: "deep", Visibility: "listed"}); err != nil {
		t.Fatalf("首次发布失败: %v", err)
	}
	var published int64
	if err := pool.QueryRow(t.Context(),
		"SELECT current_revision_id, published_revision_id FROM demos WHERE slug = $1", created.Slug).
		Scan(&current, &published); err != nil {
		t.Fatalf("读取已发布版本失败: %v", err)
	}
	// 真实更新必须新建 revision；不能只把同一个 revision 标成 pending 来模拟复审。
	if _, err := pool.Exec(t.Context(), `
		INSERT INTO demo_revisions (demo_id, rev_no, demo_type, source, entry_path)
		SELECT d.id, r.rev_no + 1, r.demo_type, r.source, r.entry_path
		FROM demos d JOIN demo_revisions r ON r.id = d.current_revision_id WHERE d.slug = $1`, created.Slug); err != nil {
		t.Fatalf("准备复审版本失败: %v", err)
	}
	if _, err := pool.Exec(t.Context(), `
		UPDATE demos SET current_revision_id = (
			SELECT r.id FROM demo_revisions r WHERE r.demo_id = demos.id ORDER BY rev_no DESC LIMIT 1
		), moderation_state = 'pending' WHERE slug = $1`, created.Slug); err != nil {
		t.Fatalf("模拟复审失败: %v", err)
	}
	var currentAfter int64
	if err := pool.QueryRow(t.Context(),
		"SELECT current_revision_id, published_revision_id FROM demos WHERE slug = $1", created.Slug).
		Scan(&currentAfter, &published); err != nil {
		t.Fatalf("读取复审版本失败: %v", err)
	}
	if currentAfter == published {
		t.Fatalf("新 revision 应与已发布版本分离，二者都是 %d", currentAfter)
	}

	rec = httptest.NewRecorder()
	h.GetModel(rec, httptest.NewRequest(http.MethodGet, "/api/v1/models/it-model-review-count", nil), "it-model-review-count")
	var page api.ModelProfile
	if err := json.Unmarshal(rec.Body.Bytes(), &page); err != nil {
		t.Fatalf("模型页响应不是合法 JSON: %v", err)
	}
	if rec.Code != http.StatusOK || page.Site.DemoCount != 1 {
		var modelState string
		if err := pool.QueryRow(t.Context(), `
			SELECT d.slug || ' public=' || count(p.demo_id) || ' links=' ||
				(SELECT count(*) FROM demo_revision_models rm WHERE rm.revision_id = d.published_revision_id)
			FROM demos d LEFT JOIN demo_public_demos p ON p.demo_id = d.id
			WHERE d.slug = $1 GROUP BY d.slug, d.published_revision_id`, created.Slug).Scan(&modelState); err != nil {
			t.Logf("读取复审现场失败: %v", err)
		}
		t.Fatalf("复审期应继续统计已发布旧版，状态=%d，计数=%d，slug=%q，现场=%s，响应=%s", rec.Code, page.Site.DemoCount, created.Slug, modelState, rec.Body.String())
	}
}
