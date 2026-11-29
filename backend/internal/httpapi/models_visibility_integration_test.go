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
	ctx := t.Context()
	tag := uniq()
	modelA := "it-review-a-" + tag
	modelB := "it-review-b-" + tag
	insertModel(t, pool, modelA, "复审旧模型 "+tag, "active")
	insertModel(t, pool, modelB, "复审新模型 "+tag, "active")
	author, sid := registerVerified(t, pool, idSvc, identity.RegisterInput{
		Email: "it-model-rc@example.com", Password: "modelcount1234",
		Username: "it-model-rc", DisplayName: "复审计数作者",
	})
	t.Cleanup(func() { cleanupAuthor(t, pool, author.Sub) })
	title := "复审期仍公开-" + tag
	rec := submitHTMLWithModels(t, h, sid, title, "<!doctype html><p>old</p>", []string{modelA})
	if rec.Code != http.StatusCreated {
		t.Fatalf("投稿 = %d，想要 201；响应体：%s", rec.Code, rec.Body.String())
	}
	var created struct {
		Slug string `json:"slug"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("解析投稿回执失败: %v", err)
	}

	// 首次待审既没有对外版本，也不能因 current_revision_id 存在就提前公开。
	var demoID int64
	if err := pool.QueryRow(ctx, "SELECT id FROM demos WHERE slug=$1", created.Slug).Scan(&demoID); err != nil {
		t.Fatalf("读取作品 id 失败: %v", err)
	}
	var visible int
	if err := pool.QueryRow(ctx,
		"SELECT count(*) FROM demo_public_demos WHERE demo_id=$1", demoID).Scan(&visible); err != nil {
		t.Fatalf("读取首次待审公开性失败: %v", err)
	}
	if visible != 0 {
		t.Fatal("首次待审作品不能进入公开集合")
	}
	if rec := getDetailFrom(t, h, created.Slug, "", ""); rec.Code != http.StatusNotFound {
		t.Fatalf("首次待审匿名详情 = %d，想要 404", rec.Code)
	}

	adminSid := mkAdmin(t, pool, idSvc, "review-count")
	admin, err := idSvc.Me(ctx, adminSid)
	if err != nil {
		t.Fatalf("读取审核员身份失败: %v", err)
	}
	actor := demo.Actor{AccountID: admin.ID, UserID: admin.UserID, Role: admin.Role}
	if _, err := h.demos.Review(ctx, actor,
		demo.ReviewInput{Slug: created.Slug, Approve: true}); err != nil {
		t.Fatalf("首次审核通过失败: %v", err)
	}
	if _, err := h.demos.Publish(ctx, actor,
		demo.PublishInput{Slug: created.Slug, Channel: "deep", Visibility: "listed"}); err != nil {
		t.Fatalf("首次发布失败: %v", err)
	}
	var published int64
	if err := pool.QueryRow(ctx,
		"SELECT published_revision_id FROM demos WHERE slug=$1", created.Slug).Scan(&published); err != nil {
		t.Fatalf("读取首次发布版本失败: %v", err)
	}

	// 另造公开的同模型候选，避免“同作者 +1”掩盖模型信号错误。
	peerAuthor, peerSid := registerVerified(t, pool, idSvc, registerInputFor(t, "复审候选作者"))
	t.Cleanup(func() { cleanupAuthor(t, pool, peerAuthor.Sub) })
	peerA := submitHTMLWithModels(t, h, peerSid, "公开候选 A-"+tag, "<!doctype html><p>A</p>", []string{modelA})
	peerB := submitHTMLWithModels(t, h, peerSid, "公开候选 B-"+tag, "<!doctype html><p>B</p>", []string{modelB})
	var peers struct{ A, B string }
	for _, pair := range []struct {
		rec  *httptest.ResponseRecorder
		name *string
	}{{peerA, &peers.A}, {peerB, &peers.B}} {
		if pair.rec.Code != http.StatusCreated {
			t.Fatalf("公开候选投稿 = %d body=%s", pair.rec.Code, pair.rec.Body.String())
		}
		var submitted struct {
			Slug string `json:"slug"`
		}
		if err := json.Unmarshal(pair.rec.Body.Bytes(), &submitted); err != nil {
			t.Fatal(err)
		}
		*pair.name = submitted.Slug
		publishNow(t, pool, submitted.Slug)
	}
	viewer, viewerSid := registerVerified(t, pool, idSvc, registerInputFor(t, "公开推荐读者"))
	t.Cleanup(func() { cleanupAuthor(t, pool, viewer.Sub) })
	seedView(t, h, created.Slug, viewerSid)

	// 真实改稿：新 revision 改挂模型 B，旧版仍对外服务 A。
	if _, err := h.demos.Update(ctx, demo.UpdateInput{
		Slug: created.Slug, AuthorID: author.UserID, Title: title + "（新稿）",
		Description: "复审新稿", DemoType: "web", ModelSlugs: []string{modelB},
	}); err != nil {
		t.Fatalf("真实改稿失败: %v", err)
	}
	var current int64
	if err := pool.QueryRow(ctx, `SELECT current_revision_id, moderation_state
		FROM demos WHERE slug=$1`, created.Slug).Scan(&current, new(string)); err != nil {
		t.Fatalf("读取复审版本失败: %v", err)
	}
	if current == published {
		t.Fatal("改稿后当前 revision 与已发布版本仍相同")
	}

	// 候选 B 自己也改稿到 A：公开候选必须仍读它已发布的 B，不读未审 A。
	if _, err := h.demos.Update(ctx, demo.UpdateInput{
		Slug: peers.B, AuthorID: peerAuthor.UserID, Title: "公开候选 B（复审）-" + tag,
		Description: "候选复审", DemoType: "web", ModelSlugs: []string{modelA},
	}); err != nil {
		t.Fatalf("候选自身复审失败: %v", err)
	}
	assertPublicState(t, h, created.Slug, modelA, modelB, 2, 1, true)
	assertPublicSignals(t, h, created.Slug, peers.A, peers.B, viewerSid)

	// 对外版本与当前稿解耦：即使 current 指针暂时为空，也不能移除已发布旧版。
	if _, err := pool.Exec(ctx,
		"UPDATE demos SET current_revision_id=NULL WHERE slug=$1", created.Slug); err != nil {
		t.Fatalf("构造 current_revision_id=NULL 失败: %v", err)
	}
	if err := pool.QueryRow(ctx,
		"SELECT count(*) FROM demo_public_demos WHERE demo_id=$1", demoID).Scan(&visible); err != nil || visible != 1 {
		t.Fatalf("current=NULL 时旧版不应从公开集合消失: visible=%d err=%v", visible, err)
	}
	assertPublicState(t, h, created.Slug, modelA, modelB, 2, 1, true)
	assertPublicSignals(t, h, created.Slug, peers.A, peers.B, viewerSid)
	if _, err := pool.Exec(ctx,
		"UPDATE demos SET current_revision_id=$2 WHERE slug=$1", created.Slug, current); err != nil {
		t.Fatalf("恢复当前版本指针失败: %v", err)
	}
	if _, err := h.demos.Review(ctx, actor,
		demo.ReviewInput{Slug: created.Slug, Approve: true}); err != nil {
		t.Fatalf("复审通过失败: %v", err)
	}
	var switched bool
	if err := pool.QueryRow(ctx,
		"SELECT published_revision_id = current_revision_id FROM demos WHERE slug=$1", created.Slug).
		Scan(&switched); err != nil || !switched {
		t.Fatalf("复审通过未切换对外版本: switched=%v err=%v", switched, err)
	}
	assertPublicState(t, h, created.Slug, modelB, modelA, 2, 1, true)
	assertPublicSignals(t, h, created.Slug, peers.B, peers.A, viewerSid)
}

func assertPublicSignals(t *testing.T, h *Handler, source, want, notWant, viewerSid string) {
	t.Helper()
	related := relatedSlugs(t, h, source, "")
	recommended := recommendedSlugs(t, h, viewerSid, "")
	for _, tc := range []struct {
		name string
		got  []string
	}{{"相关", related}, {"推荐", recommended}} {
		found, leaked := false, false
		for _, slug := range tc.got {
			if slug == want {
				found = true
			}
			if slug == notWant {
				leaked = true
			}
		}
		if !found || leaked {
			t.Fatalf("%s信号=%v，应含 %s 且不含未发布模型候选 %s", tc.name, tc.got, want, notWant)
		}
	}
}

// 匿名详情、模型页、作品筛选必须同源：old 为当前对外模型，pending 为未发布新模型。
func assertPublicState(t *testing.T, h *Handler, slug, old, pending string, oldCount, pendingCount int, wantOld bool) {
	t.Helper()
	if !wantOld {
		t.Fatal("断言模式无效")
	}
	detailRec := getDetailFrom(t, h, slug, "", "")
	if detailRec.Code != http.StatusOK {
		t.Fatalf("匿名详情 = %d，想要 200；body=%s", detailRec.Code, detailRec.Body.String())
	}
	detail := decodeDetail(t, detailRec)
	if len(detail.Models) != 1 || detail.Models[0].Slug != old {
		t.Fatalf("匿名详情模型 = %+v，想要 %s", detail.Models, old)
	}
	for _, tc := range []struct {
		model string
		count int
		want  bool
	}{{old, oldCount, true}, {pending, pendingCount, false}} {
		rec := httptest.NewRecorder()
		h.GetModel(rec, httptest.NewRequest(http.MethodGet, "/api/v1/models/"+tc.model, nil), tc.model)
		if rec.Code != http.StatusOK {
			t.Fatalf("模型页 %s = %d", tc.model, rec.Code)
		}
		var page api.ModelProfile
		if err := json.Unmarshal(rec.Body.Bytes(), &page); err != nil {
			t.Fatalf("解析模型页失败: %v", err)
		}
		if page.Site.DemoCount != tc.count {
			t.Fatalf("模型页 %s 计数=%d，想要 %d", tc.model, page.Site.DemoCount, tc.count)
		}
		if len(page.Providers) != 1 || page.Providers[0].DemoCount != tc.count {
			t.Fatalf("模型页 %s provider 分布=%+v，想要计数 %d", tc.model, page.Providers, tc.count)
		}
		listing := getWithSession(t, h, "/api/v1/demos?model="+tc.model, "")
		var summary struct {
			Total int `json:"total"`
		}
		if err := json.Unmarshal(listing.Body.Bytes(), &summary); err != nil || summary.Total != tc.count {
			t.Fatalf("公开筛选 %s total=%d err=%v，想要 %d", tc.model, summary.Total, err, tc.count)
		}
		found := false
		for _, item := range page.Demos {
			if item.Slug == slug {
				found = true
			}
		}
		if found != tc.want {
			t.Fatalf("模型页 %s 是否包含当前作品 = %v，想要 %v；demos=%+v", tc.model, found, tc.want, page.Demos)
		}
		got := ownSlugs(t, listSlugs(t, h, "?model="+tc.model), map[string]bool{slug: true})
		if (len(got) == 1) != tc.want {
			t.Fatalf("公开筛选 %s = %v，作品存在应为 %v", tc.model, got, tc.want)
		}
	}
}
