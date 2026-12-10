package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
)

// 列表条目的六个摘要字段（契约 DemoSummary：no / author / rating / demoType /
// viewCount / descriptionExcerpt）。
//
// 这批字段的口径全部写在「同详情一致」上，所以断言都对着**库里的事实**核：
// no 对 demos.id、author 对 profiles 的两列、rating 对 demo_stats（走真实的打分
// 端点写进去）、viewCount 对 demo_stats（走真实的浏览端点）、descriptionExcerpt
// 对 demos.description（详情访客视角展示的那一份）。
// 相关作品 / 榜单 / 推荐三处产出同一种卡片（同一个 summaryCard），在
// TestIntegrationSummaryCardEndpoints 里各验一遍。

func summaryOfSlug(t *testing.T, items []api.DemoSummary, slug string) api.DemoSummary {
	t.Helper()
	for _, it := range items {
		if it.Slug == slug {
			return it
		}
	}
	t.Fatalf("列表里没有 %s", slug)
	return api.DemoSummary{}
}

func TestIntegrationListSummaryFields(t *testing.T) {
	h, idSvc, pool := newSortHandler(t)
	author, sid := registerVerified(t, pool, idSvc, registerInputFor(t, "摘要作者"))
	t.Cleanup(func() { cleanupAuthor(t, pool, author.Sub) })

	// 甲：投稿 + 发布，简介改成 130 个字——比上限多，摘要必须停在 120 且是合法前缀。
	withDesc := submitHTML(t, h, sid, "摘要甲", `<!doctype html><p>a</p>`)
	publishNow(t, pool, withDesc)
	if _, err := pool.Exec(context.Background(),
		`UPDATE demos SET description = $1 WHERE slug = $2`, strings.Repeat("汉", 130), withDesc); err != nil {
		t.Fatalf("改简介失败: %v", err)
	}

	// 乙：清空简介——「没写简介」的摘要是 null，其余摘要字段照样恒返回。
	noDesc := submitHTML(t, h, sid, "摘要乙", `<!doctype html><p>b</p>`)
	publishNow(t, pool, noDesc)
	if _, err := pool.Exec(context.Background(),
		`UPDATE demos SET description = NULL WHERE slug = $1`, noDesc); err != nil {
		t.Fatalf("清简介失败: %v", err)
	}

	// 打分走真实端点：登录作者 4 分、匿名访客（换 IP）5 分 → 平均 4.50、2 票。
	putRating := func(cookie, ip, score string) {
		t.Helper()
		req := httptest.NewRequest(http.MethodPut, "/api/v1/demos/"+withDesc+"/rating",
			strings.NewReader(`{"score":`+score+`}`))
		req.Header.Set("Content-Type", "application/json")
		req.RemoteAddr = ip + ":4444"
		if cookie != "" {
			req.AddCookie(&http.Cookie{Name: sessionCookie, Value: cookie})
		}
		rec := httptest.NewRecorder()
		h.PutDemoRating(rec, req, withDesc)
		if rec.Code != http.StatusOK {
			t.Fatalf("打分 = %d，想要 200（body=%s）", rec.Code, rec.Body.String())
		}
	}
	putRating(sid, "203.0.113.10", "4")
	putRating("", "198.51.100.10", "5")

	// 浏览走真实端点：两个不同的匿名 IP 各一次 → 2。
	for _, ip := range []string{"203.0.113.11", "198.51.100.11"} {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/demos/"+withDesc+"/view", nil)
		req.RemoteAddr = ip + ":4445"
		rec := httptest.NewRecorder()
		h.PostDemoView(rec, req, withDesc)
	}

	// no 的口径是 demos.id：直接从库里取事实来对。
	var demoID int64
	if err := pool.QueryRow(context.Background(),
		`SELECT id FROM demos WHERE slug = $1`, withDesc).Scan(&demoID); err != nil {
		t.Fatalf("查作品 id 失败: %v", err)
	}

	rec := getWithSession(t, h, "/api/v1/demos?sort=latest", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("列表 = %d，想要 200（body=%s）", rec.Code, rec.Body.String())
	}
	var list struct {
		Items []api.DemoSummary `json:"items"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatalf("解析列表失败: %v", err)
	}

	// ——— 甲：每个字段都对上事实 ———
	a := summaryOfSlug(t, list.Items, withDesc)
	if a.No == nil || *a.No != demoID {
		t.Fatalf("no = %v，想要 demos.id = %d", a.No, demoID)
	}
	if a.Author == nil || a.Author.Username != author.Username || a.Author.DisplayName != author.DisplayName {
		t.Fatalf("author = %+v，想要 username=%s displayName=%s", a.Author, author.Username, author.DisplayName)
	}
	if a.Rating == nil {
		t.Fatal("rating 不该缺——服务端恒返回")
	}
	if a.Rating.Count != 2 {
		t.Fatalf("rating.count = %d，想要 2（一人一票，改分不追加）", a.Rating.Count)
	}
	if a.Rating.Average != 4.5 {
		t.Fatalf("rating.average = %v，想要 4.5（4 与 5 的均值，两位小数口径）", a.Rating.Average)
	}
	if a.Rating.Mine != nil {
		t.Fatal("列表的 rating 不该带 mine——「我打了几分」只在详情里回显")
	}
	if a.DemoType == nil || *a.DemoType != "web" {
		t.Fatalf("demoType = %v，想要对外版本的 web", a.DemoType)
	}
	if a.ViewCount == nil || *a.ViewCount != 2 {
		t.Fatalf("viewCount = %v，想要 2（两个不同 IP，同 IP 当天只算一次）", a.ViewCount)
	}
	if a.DescriptionExcerpt == nil {
		t.Fatal("有简介时摘要不该是 null")
	}
	if n := len([]rune(*a.DescriptionExcerpt)); n != 120 {
		t.Fatalf("摘要 %d rune，想要 120（按字符截，不截半个字）", n)
	}
	if !strings.HasPrefix(strings.Repeat("汉", 130), *a.DescriptionExcerpt) {
		t.Fatal("摘要不是简介的前缀——截断之外加了东西（比如省略号）")
	}

	// ——— 乙：没写简介 → null；数值字段输出 0 而不是缺字段 ———
	b := summaryOfSlug(t, list.Items, noDesc)
	if b.DescriptionExcerpt != nil {
		t.Fatalf("没写简介的摘要应输出 null，实际 %q", *b.DescriptionExcerpt)
	}
	if b.No == nil || *b.No == demoID {
		t.Fatalf("no = %v，应等于自己的 demos.id（与甲不同）", b.No)
	}
	if b.ViewCount == nil || *b.ViewCount != 0 {
		t.Fatalf("viewCount = %v，想要 0（demo_stats 没有行也是 0，不是缺字段）", b.ViewCount)
	}
	if b.Rating == nil || b.Rating.Count != 0 || b.Rating.Average != 0 {
		t.Fatalf("rating = %+v，想要 0 分 0 票（与详情同一口径：没票 average=0、count=0）", b.Rating)
	}
	if b.Author == nil || b.Author.Username != author.Username {
		t.Fatalf("author = %+v，想要同一作者 %s", b.Author, author.Username)
	}
}

// 相关作品 / 榜单 / 推荐产出同一种卡片（summaryCard），三处的 SQL 又是各自改的，
// 所以各走一遍真实端点，核摘要字段在非列表端点上同样填得对。
func TestIntegrationSummaryCardEndpoints(t *testing.T) {
	h, idSvc, pool := newSortHandler(t)
	author, sid := registerVerified(t, pool, idSvc, registerInputFor(t, "卡片作者"))
	t.Cleanup(func() { cleanupAuthor(t, pool, author.Sub) })
	viewer, viewerSID := registerVerified(t, pool, idSvc, registerInputFor(t, "卡片访客"))
	t.Cleanup(func() { cleanupAuthor(t, pool, viewer.Sub) })

	// 甲先发、先入库（id 更小）；给甲 2 分 1 票。乙与甲同作者——相关与推荐的内容信号。
	first := submitHTML(t, h, sid, "卡片甲", `<!doctype html><p>a</p>`)
	publishNow(t, pool, first)
	second := submitHTML(t, h, sid, "卡片乙", `<!doctype html><p>b</p>`)
	publishNow(t, pool, second)

	rateRec := httptest.NewRecorder()
	rateReq := httptest.NewRequest(http.MethodPut, "/api/v1/demos/"+first+"/rating",
		strings.NewReader(`{"score":2}`))
	rateReq.Header.Set("Content-Type", "application/json")
	rateReq.RemoteAddr = "203.0.113.20:4446"
	rateReq.AddCookie(&http.Cookie{Name: sessionCookie, Value: viewerSID})
	h.PutDemoRating(rateRec, rateReq, first)
	if rateRec.Code != http.StatusOK {
		t.Fatalf("打分 = %d，想要 200（body=%s）", rateRec.Code, rateRec.Body.String())
	}

	var firstID int64
	if err := pool.QueryRow(context.Background(), `SELECT id FROM demos WHERE slug = $1`, first).Scan(&firstID); err != nil {
		t.Fatalf("查作品 id 失败: %v", err)
	}

	// 卡片字段的公共断言：no = id、作者、评分、类型齐。
	checkCard := func(where string, item api.DemoSummary, slug string) {
		t.Helper()
		if item.No == nil || *item.No != firstID || item.Slug != slug {
			t.Fatalf("%s：no = %v（slug=%s），想要 demos.id = %d（slug=%s）", where, item.No, item.Slug, firstID, slug)
		}
		if item.Author == nil || item.Author.Username != author.Username {
			t.Fatalf("%s：author = %+v，想要 %s", where, item.Author, author.Username)
		}
		if item.Rating == nil || item.Rating.Count != 1 || item.Rating.Average != 2 {
			t.Fatalf("%s：rating = %+v，想要 2 分 1 票", where, item.Rating)
		}
		if item.DemoType == nil || *item.DemoType != "web" {
			t.Fatalf("%s：demoType = %v，想要 web", where, item.DemoType)
		}
	}

	// 相关作品：与甲相关的列表里应有乙（同作者 +1 分，score>0 才返回），
	// 且乙的卡片字段与列表同口径。
	relRec := getWithSession(t, h, "/api/v1/demos/"+first+"/related", "")
	if relRec.Code != http.StatusOK {
		t.Fatalf("相关作品 = %d，想要 200（body=%s）", relRec.Code, relRec.Body.String())
	}
	var rel struct {
		Items []api.DemoSummary `json:"items"`
	}
	if err := json.Unmarshal(relRec.Body.Bytes(), &rel); err != nil {
		t.Fatalf("解析相关作品失败: %v", err)
	}
	foundSecond := false
	for _, it := range rel.Items {
		if it.Slug == second {
			foundSecond = true
			// 乙没有评分行：0 分 0 票。
			if it.Rating == nil || it.Rating.Count != 0 {
				t.Fatalf("相关作品里乙的 rating = %+v，想要 0 票", it.Rating)
			}
			if it.Author == nil || it.Author.Username != author.Username {
				t.Fatalf("相关作品里乙的 author = %+v，想要 %s", it.Author, author.Username)
			}
		}
	}
	if !foundSecond {
		t.Fatalf("相关作品里没有乙（同作者应得分）：%v", rel.Items)
	}

	// 反向：与乙相关的是甲。挑一件有评分的核完整口径。
	relRec2 := getWithSession(t, h, "/api/v1/demos/"+second+"/related", "")
	var rel2 struct {
		Items []api.DemoSummary `json:"items"`
	}
	if err := json.Unmarshal(relRec2.Body.Bytes(), &rel2); err != nil {
		t.Fatalf("解析相关作品失败: %v", err)
	}
	foundFirst := false
	for _, it := range rel2.Items {
		if it.Slug == first {
			foundFirst = true
			checkCard("相关作品", it, first)
		}
	}
	if !foundFirst {
		t.Fatalf("乙的相关作品里没有甲：%v", rel2.Items)
	}

	// 榜单（count 榜含零票作品）：甲凭 1 票入榜，卡片字段同口径。
	rankRec := getWithSession(t, h, "/api/v1/rankings?board=count&limit=100", "")
	if rankRec.Code != http.StatusOK {
		t.Fatalf("榜单 = %d，想要 200（body=%s）", rankRec.Code, rankRec.Body.String())
	}
	var rank struct {
		Items []api.RankingEntry `json:"items"`
	}
	if err := json.Unmarshal(rankRec.Body.Bytes(), &rank); err != nil {
		t.Fatalf("解析榜单失败: %v", err)
	}
	foundRank := false
	for _, it := range rank.Items {
		if it.Demo.Slug == first {
			foundRank = true
			checkCard("榜单", it.Demo, first)
		}
	}
	if !foundRank {
		t.Fatalf("count 榜里没有甲：%v", rank.Items)
	}

	// 推荐：访客看过甲（甲进种子、被排除），乙与甲同作者 +1 分 → 乙应出现。
	viewReq := httptest.NewRequest(http.MethodPost, "/api/v1/demos/"+first+"/view", nil)
	viewReq.RemoteAddr = "203.0.113.21:4447"
	viewReq.AddCookie(&http.Cookie{Name: sessionCookie, Value: viewerSID})
	viewRec := httptest.NewRecorder()
	h.PostDemoView(viewRec, viewReq, first)

	recRec := getWithSession(t, h, "/api/v1/recommendations", viewerSID)
	if recRec.Code != http.StatusOK {
		t.Fatalf("推荐 = %d，想要 200（body=%s）", recRec.Code, recRec.Body.String())
	}
	var recs struct {
		Items []api.DemoSummary `json:"items"`
	}
	if err := json.Unmarshal(recRec.Body.Bytes(), &recs); err != nil {
		t.Fatalf("解析推荐失败: %v", err)
	}
	foundRec := false
	for _, it := range recs.Items {
		if it.Slug == first {
			t.Fatal("推荐里不该出现刚看过的甲")
		}
		if it.Slug == second {
			foundRec = true
			if it.Author == nil || it.Author.Username != author.Username {
				t.Fatalf("推荐里乙的 author = %+v，想要 %s", it.Author, author.Username)
			}
		}
	}
	if !foundRec {
		t.Fatalf("推荐里没有乙（同作者信号应得分）：%v", recs.Items)
	}
}

// 详情同样带档案编号：详情页的耳签与编号水印读的是它。
// 契约里 DemoDetail = DemoSummary + 详情字段，列表卡片有的编号，详情没有理由缺。
func TestIntegrationDetailCarriesArchiveNo(t *testing.T) {
	h, idSvc, pool := newSortHandler(t)
	author, sid := registerVerified(t, pool, idSvc, registerInputFor(t, "编号作者"))
	t.Cleanup(func() { cleanupAuthor(t, pool, author.Sub) })

	slug := submitHTML(t, h, sid, "带编号的作品", `<!doctype html><p>a</p>`)
	publishNow(t, pool, slug)

	var id int64
	if err := pool.QueryRow(context.Background(),
		`SELECT id FROM demos WHERE slug = $1`, slug).Scan(&id); err != nil {
		t.Fatalf("读 id 失败: %v", err)
	}

	for _, viewer := range []struct {
		name   string
		cookie string
	}{{"访客", ""}, {"作者", sid}} {
		t.Run(viewer.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/api/v1/demos/"+slug, nil)
			if viewer.cookie != "" {
				req.AddCookie(&http.Cookie{Name: sessionCookie, Value: viewer.cookie})
			}
			rec := httptest.NewRecorder()
			h.GetDemo(rec, req, slug)
			if rec.Code != http.StatusOK {
				t.Fatalf("详情 = %d，想要 200（body=%s）", rec.Code, rec.Body.String())
			}
			var detail api.DemoDetail
			if err := json.Unmarshal(rec.Body.Bytes(), &detail); err != nil {
				t.Fatalf("解析详情: %v", err)
			}
			if detail.No == nil || *detail.No != id {
				t.Fatalf("详情的 no = %v，想要 demos.id = %d", detail.No, id)
			}
		})
	}
}
