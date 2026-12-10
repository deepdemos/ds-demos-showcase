package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// 公开概况与访问统计（#440）的集成测试。
//
// 这里刻意先写「通过真实路由取数」的断言：没有契约端点时它是 404，而不是编译失败，
// 所以红是能跑出来的红，而不是「测试文件本身写错」。

type publicSiteStatsBody struct {
	DemoTotal   int64 `json:"demoTotal"`
	DemosByType []struct {
		Code  string `json:"code"`
		Name  string `json:"name"`
		Count int64  `json:"count"`
	} `json:"demosByType"`
	AuthorTotal                int64 `json:"authorTotal"`
	RecentDemoTotal            int64 `json:"recentDemoTotal"`
	RecentDays                 int   `json:"recentDays"`
	ClassificationTotal        int64 `json:"classificationTotal"`
	ClassificationsByDimension struct {
		Genre     int64 `json:"genre"`
		Technique int64 `json:"technique"`
		Subject   int64 `json:"subject"`
	} `json:"classificationsByDimension"`
	CommunityContentTotal *int64 `json:"communityContentTotal"`
}

type siteVisitStatsBody struct {
	Today struct {
		Day   string `json:"day"`
		Count int64  `json:"count"`
	} `json:"today"`
	Yesterday struct {
		Day   string `json:"day"`
		Count int64  `json:"count"`
	} `json:"yesterday"`
	Total     int64 `json:"total"`
	Last7Days []struct {
		Day   string `json:"day"`
		Count int64  `json:"count"`
	} `json:"last7Days"`
	OnlineSources struct {
		Count         int64  `json:"count"`
		WindowSeconds int    `json:"windowSeconds"`
		Note          string `json:"note"`
	} `json:"onlineSources"`
}

func getJSON(t *testing.T, h *Handler, path string, dst any) int {
	t.Helper()
	rec := httptest.NewRecorder()
	NewRouter(h, nil, nil).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
	if dst != nil && rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), dst); err != nil {
			t.Fatalf("响应不是预期 JSON：%v\n%s", err, rec.Body.String())
		}
	}
	return rec.Code
}

func TestIntegrationPublicSiteStats(t *testing.T) {
	pool := integrationPool(t)
	seed(t, pool)

	// 一件公开作品挂到一个真实账号上：作者数只算「有公开作品的账号」。
	var authorID int64
	if err := pool.QueryRow(context.Background(),
		`INSERT INTO users (sub) VALUES ('stats-public-author')
		 ON CONFLICT (sub) DO UPDATE SET sub = EXCLUDED.sub
		 RETURNING id`).Scan(&authorID); err != nil {
		t.Fatalf("建作者失败：%v", err)
	}
	if _, err := pool.Exec(context.Background(),
		`UPDATE demos SET author_id = $1 WHERE slug = 'it-published'`, authorID); err != nil {
		t.Fatalf("绑定作者失败：%v", err)
	}

	h := New(pool, store.New(pool), integrationIdentity(t, pool), nil, nil)
	var got publicSiteStatsBody
	if code := getJSON(t, h, "/api/v1/stats/public", &got); code != http.StatusOK {
		t.Fatalf("GET /api/v1/stats/public = %d，期望 200", code)
	}

	if got.DemoTotal != 1 {
		t.Fatalf("公开作品总数 = %d，期望 1（只有 it-published）", got.DemoTotal)
	}
	if got.AuthorTotal != 1 {
		t.Fatalf("作者数 = %d，期望 1", got.AuthorTotal)
	}
	if got.RecentDemoTotal != 1 || got.RecentDays != 7 {
		t.Fatalf("近 %d 天新增 = %d，期望 7 天 / 1 件", got.RecentDays, got.RecentDemoTotal)
	}
	if got.ClassificationTotal <= 0 {
		t.Fatalf("分类总数 = %d，期望 > 0（迁移里有种子分类）", got.ClassificationTotal)
	}
	byDimension := got.ClassificationsByDimension
	if byDimension.Genre <= 0 || byDimension.Technique <= 0 || byDimension.Subject <= 0 {
		t.Fatalf("分类按维度计数异常：%+v", byDimension)
	}
	if got.ClassificationTotal != byDimension.Genre+byDimension.Technique+byDimension.Subject {
		t.Fatalf("分类总数 %d 与三维之和 %d 不一致", got.ClassificationTotal,
			byDimension.Genre+byDimension.Technique+byDimension.Subject)
	}
	if got.CommunityContentTotal != nil {
		t.Fatalf("社区内容数 = %v，没有来源时必须是 null", *got.CommunityContentTotal)
	}
	if len(got.DemosByType) == 0 {
		t.Fatal("按类型分布为空，至少应有 web 类型")
	}
	var sum int64
	for _, item := range got.DemosByType {
		sum += item.Count
	}
	if sum != got.DemoTotal {
		t.Fatalf("类型分布之和 %d 与公开作品总数 %d 不一致", sum, got.DemoTotal)
	}
}

func TestIntegrationSiteVisitStats(t *testing.T) {
	pool := integrationPool(t)
	seed(t, pool)
	ctx := context.Background()
	if _, err := pool.Exec(ctx, `DELETE FROM site_stats_daily`); err != nil {
		t.Fatalf("清空统计失败：%v", err)
	}

	// 在线来源：只来自作品浏览记录，两条不同来源。
	var demoID int64
	if err := pool.QueryRow(ctx, `SELECT id FROM demos WHERE slug = 'it-published'`).Scan(&demoID); err != nil {
		t.Fatalf("取公开作品失败：%v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO demo_views (demo_id, viewer_key, viewed_on, created_at)
		VALUES ($1, 'user:stats-1', current_date, now()),
		       ($1, 'user:stats-2', current_date, now())`, demoID); err != nil {
		t.Fatalf("插入浏览记录失败：%v", err)
	}

	h := New(pool, store.New(pool), integrationIdentity(t, pool), nil, nil)
	router := WithVisitStats(NewRouter(h, nil, nil), store.New(pool))

	hit := func(method, path string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, httptest.NewRequest(method, path, nil))
		return rec
	}

	// 两次成功 GET 计入；400、/healthz、统计端点自身都不计。
	if rec := hit(http.MethodGet, "/api/v1/demos"); rec.Code != http.StatusOK {
		t.Fatalf("第一次列表 = %d", rec.Code)
	}
	if rec := hit(http.MethodGet, "/api/v1/demos?sort=latest"); rec.Code != http.StatusOK {
		t.Fatalf("第二次列表 = %d", rec.Code)
	}
	if rec := hit(http.MethodGet, "/api/v1/demos?pageSize=201"); rec.Code != http.StatusBadRequest {
		t.Fatalf("越界分页 = %d，期望 400", rec.Code)
	}
	hit(http.MethodGet, "/healthz")

	var got siteVisitStatsBody
	rec := hit(http.MethodGet, "/api/v1/stats/visits")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/v1/stats/visits = %d，期望 200", rec.Code)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("访问统计不是 JSON：%v\n%s", err, rec.Body.String())
	}

	if got.Today.Count != 2 || got.Yesterday.Count != 0 || got.Total != 2 {
		t.Fatalf("访问计数 = 今日 %d / 昨日 %d / 累计 %d，期望 2 / 0 / 2",
			got.Today.Count, got.Yesterday.Count, got.Total)
	}
	if len(got.Last7Days) != 7 {
		t.Fatalf("近 7 天数组长度 = %d，期望 7", len(got.Last7Days))
	}
	if got.Last7Days[6].Day != got.Today.Day || got.Last7Days[6].Count != 2 {
		t.Fatalf("近 7 天最后一项 = %+v，期望今天 %s / 2", got.Last7Days[6], got.Today.Day)
	}
	// today/yesterday 与 last7Days 来自同一条快照查询：末项、倒数第二项必须逐字段相等。
	if got.Last7Days[5].Day != got.Yesterday.Day || got.Last7Days[5].Count != got.Yesterday.Count {
		t.Fatalf("近 7 天倒数第二项 = %+v，期望昨日 %s / %d",
			got.Last7Days[5], got.Yesterday.Day, got.Yesterday.Count)
	}
	if got.OnlineSources.Count != 2 || got.OnlineSources.WindowSeconds != 120 {
		t.Fatalf("在线来源 = %+v，期望 2 个 / 120 秒", got.OnlineSources)
	}
}

func TestPublicStatsUnavailableWithoutDatabase(t *testing.T) {
	h := New(nil, nil, nil, nil, nil)
	if code := getJSON(t, h, "/api/v1/stats/public", nil); code != http.StatusServiceUnavailable {
		t.Fatalf("无数据库时公开概况 = %d，期望 503", code)
	}
}

func TestVisitStatsUnavailableWithoutDatabase(t *testing.T) {
	h := New(nil, nil, nil, nil, nil)
	if code := getJSON(t, h, "/api/v1/stats/visits", nil); code != http.StatusServiceUnavailable {
		t.Fatalf("无数据库时访问统计 = %d，期望 503", code)
	}
}

func TestIntegrationVisitStatsFillsTodayRow(t *testing.T) {
	pool := integrationPool(t)
	seed(t, pool)
	ctx := context.Background()
	if _, err := pool.Exec(ctx, `DELETE FROM site_stats_daily`); err != nil {
		t.Fatalf("清空统计失败：%v", err)
	}

	// 不包 WithVisitStats：这次读本身不能先制造一条 PV 再被「补行」盖过去。
	h := New(pool, store.New(pool), integrationIdentity(t, pool), nil, nil)
	var got siteVisitStatsBody
	if code := getJSON(t, h, "/api/v1/stats/visits", &got); code != http.StatusOK {
		t.Fatalf("GET /api/v1/stats/visits = %d，期望 200", code)
	}
	if got.Today.Count != 0 {
		t.Fatalf("今日 PV = %d，期望 0", got.Today.Count)
	}
	var value int64
	if err := pool.QueryRow(ctx,
		`SELECT value FROM site_stats_daily WHERE day = current_date AND metric = 'pv'`).Scan(&value); err != nil {
		t.Fatalf("读时没有补出当天行：%v", err)
	}
	if value != 0 {
		t.Fatalf("补出的当天行 = %d，期望 0", value)
	}
}

// 不可计数的路径不能包 writer：/download 与 /preview 依赖底层 writer 的
// ReaderFrom 走 sendfile；包一层会让大文件退回用户态缓冲拷贝。
func TestWithVisitStatsLeavesNonCountedWritersUntouched(t *testing.T) {
	var got http.ResponseWriter
	inner := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = w
		if r.URL.Path == "/api/v1/demos" {
			w.WriteHeader(http.StatusInternalServerError) // 避免测试真的去写统计库
		}
	})
	wrapped := WithVisitStats(inner, store.New(nil))

	cases := []struct {
		name   string
		method string
		path   string
	}{
		{name: "下载", method: http.MethodGet, path: "/download/example"},
		{name: "预览", method: http.MethodGet, path: "/preview/example/index.html"},
		{name: "健康检查", method: http.MethodGet, path: "/healthz"},
		{name: "非 GET", method: http.MethodPost, path: "/api/v1/demos"},
		{name: "统计端点自身", method: http.MethodGet, path: "/api/v1/stats/visits"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			outer := &markerWriter{ResponseWriter: httptest.NewRecorder()}
			wrapped.ServeHTTP(outer, httptest.NewRequest(tc.method, tc.path, nil))
			if got != outer {
				t.Fatalf("%s %s 被 statusRecorder 包住了，底层 writer 能力会丢失", tc.method, tc.path)
			}
		})
	}

	t.Run("可计数端点仍需包装", func(t *testing.T) {
		outer := &markerWriter{ResponseWriter: httptest.NewRecorder()}
		wrapped.ServeHTTP(outer, httptest.NewRequest(http.MethodGet, "/api/v1/demos", nil))
		if got == outer {
			t.Fatal("可计数的 GET /api/v1/demos 没有包 statusRecorder，拿不到状态码")
		}
	})
}

type markerWriter struct {
	http.ResponseWriter
}

// stub 的统计端点实现放在这里，而不是 router_test.go：后者已接近 500 行门禁，
// 新端点每加一个就会继续把那两个文件往硬线推。
func (s *stub) GetPublicStats(_ http.ResponseWriter, _ *http.Request) {
	s.hits = append(s.hits, "public-stats")
}

func (s *stub) GetVisitStats(_ http.ResponseWriter, _ *http.Request) {
	s.hits = append(s.hits, "visit-stats")
}

func TestPublicStatsCacheExpires(t *testing.T) {
	var cache publicStatsCache
	now := time.Now()
	if _, ok := cache.get(now); ok {
		t.Fatal("空缓存不应命中")
	}
	cache.put(api.PublicSiteStats{DemoTotal: 7}, now)
	if got, ok := cache.get(now.Add(publicStatsTTL - time.Second)); !ok || got.DemoTotal != 7 {
		t.Fatalf("窗口内缓存 = %+v / %v，期望 7 / true", got, ok)
	}
	if _, ok := cache.get(now.Add(publicStatsTTL)); ok {
		t.Fatal("过期缓存不应命中")
	}
}
