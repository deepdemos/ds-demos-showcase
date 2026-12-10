package httpapi

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// visitRecordTimeout 是写访问计数的最长等待。
//
// 它在响应之后执行：失败不能把已经成功的页面改成 500，也不能因为统计库慢
// 把连接一直占着。计数丢一条会少 1，页面挂掉会丢整个请求——前者可接受。
const visitRecordTimeout = 2 * time.Second

const visitOnlineNote = "最近 2 分钟有作品浏览记录的不同来源数；不是全站在线人数"

// publicStatsTTL 是公开概况的缓存窗口。概况由三层 count 组成，每次请求现算
// 就是每次扫一遍公开作品；30 秒的滞后对这个页面无感，却能把扫描压下去。
const publicStatsTTL = 30 * time.Second

type publicStatsCache struct {
	mu    sync.Mutex
	at    time.Time
	value api.PublicSiteStats
}

func (c *publicStatsCache) get(now time.Time) (api.PublicSiteStats, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.at.IsZero() || now.Sub(c.at) >= publicStatsTTL {
		return api.PublicSiteStats{}, false
	}
	return c.value, true
}

func (c *publicStatsCache) put(value api.PublicSiteStats, now time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.at = now
	c.value = value
}

// GetPublicStats 对应 GET /api/v1/stats/public。
//
// 六项概况由一个读路径现算并缓存 30 秒：作品总数、类型分布、作者数、
// 近期新增、分类规模；社区内容数没有来源就返回 null。
func (h *Handler) GetPublicStats(w http.ResponseWriter, r *http.Request) {
	if h.queries == nil {
		unavailable(w, errors.New("database not configured"))
		return
	}
	if cached, ok := h.publicStatsCache.get(time.Now()); ok {
		writeJSON(w, http.StatusOK, cached)
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()

	base, err := h.queries.GetPublicDemoStats(ctx)
	if err != nil {
		unavailable(w, err)
		return
	}
	typeRows, err := h.queries.ListPublicDemoTypeCounts(ctx)
	if err != nil {
		unavailable(w, err)
		return
	}
	classRows, err := h.queries.ListActiveClassificationCounts(ctx)
	if err != nil {
		unavailable(w, err)
		return
	}

	byType := make([]api.PublicSiteDemoType, 0, len(typeRows))
	for _, row := range typeRows {
		byType = append(byType, api.PublicSiteDemoType{
			Code:  row.Code,
			Name:  row.Name,
			Count: row.DemoCount,
		})
	}
	byDimension := api.PublicSiteClassificationCounts{}
	for _, row := range classRows {
		switch row.Dimension {
		case "genre":
			byDimension.Genre = row.ClassificationCount
		case "technique":
			byDimension.Technique = row.ClassificationCount
		case "subject":
			byDimension.Subject = row.ClassificationCount
		}
	}
	// 总数只由三个已映射维度相加：SQL 也只返回这三个维度，
	// 所以 `classificationTotal == genre + technique + subject` 恒成立，
	// 将来多出一个维度也不会悄悄把它算进总数（要算就得先改口径与契约）。
	classificationTotal := byDimension.Genre + byDimension.Technique + byDimension.Subject

	body := api.PublicSiteStats{
		DemoTotal:                  base.DemoTotal,
		DemosByType:                byType,
		AuthorTotal:                base.AuthorTotal,
		RecentDemoTotal:            base.RecentDemoTotal,
		RecentDays:                 api.PublicSiteStatsRecentDays(7),
		ClassificationTotal:        classificationTotal,
		ClassificationsByDimension: byDimension,
		// 没有可信来源就不编：这个字段的存在是为了让前端显示「暂无来源」，
		// 不是为了填一个好看的数字。
		CommunityContentTotal: nil,
	}
	h.publicStatsCache.put(body, time.Now())
	writeJSON(w, http.StatusOK, body)
}

// GetVisitStats 对应 GET /api/v1/stats/visits。
//
// 读时补当天行（仓库没有 cron），再按天取值。today / yesterday / last7Days
// 由**一条** CTE 查询取回，共用同一份快照——拆成两条语句时，跨午夜或并发写入
// 会出现「today 与 last7Days 末项对不上」的撕裂读。
// 在线来源是可选信号：它的查询失败只影响这一个字段，不把整个访问统计打成 503。
func (h *Handler) GetVisitStats(w http.ResponseWriter, r *http.Request) {
	if h.queries == nil {
		unavailable(w, errors.New("database not configured"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()

	if err := h.queries.EnsureSiteStatsToday(ctx); err != nil {
		unavailable(w, err)
		return
	}
	snapshot, err := h.queries.ListSiteVisitSnapshot(ctx)
	if err != nil {
		unavailable(w, err)
		return
	}
	if len(snapshot) == 0 {
		// generate_series 保证 7 行；空结果说明库不对劲，宁可 503 也不编数字。
		unavailable(w, errors.New("访问统计快照为空"))
		return
	}
	totals := snapshot[0]
	last7 := make([]api.SiteVisitDay, 0, len(snapshot))
	for _, row := range snapshot {
		last7 = append(last7, api.SiteVisitDay{Day: row.Day, Count: row.VisitCount})
	}
	onlineSources, err := h.queries.CountRecentViewSources(ctx)
	if err != nil {
		slog.Warn("读取近期浏览来源失败，在线来源按 0 返回", "err", err)
		onlineSources = 0
	}

	writeJSON(w, http.StatusOK, api.SiteVisitStats{
		Today: api.SiteVisitDay{
			Day:   totals.TodayDay,
			Count: totals.TodayCount,
		},
		Yesterday: api.SiteVisitDay{
			Day:   totals.YesterdayDay,
			Count: totals.YesterdayCount,
		},
		Total:     totals.TotalCount,
		Last7Days: last7,
		OnlineSources: api.SiteVisitOnlineSources{
			Count:         onlineSources,
			WindowSeconds: api.SiteVisitOnlineSourcesWindowSeconds(120),
			Note:          visitOnlineNote,
		},
	})
}

// WithVisitStats 在响应完成后给成功的 `/api/v1/*` 页面/接口访问记一次 PV。
//
// 为什么包在最外层而不是逐个 handler 里加：逐个加会漏掉新端点，而漏记的表现是
// 「数字偏低」——没人会立刻发现。统计端点自身不计，否则刷新统计页会把统计刷高。
//
// 只记 2xx/3xx。401/403/404/400 是失败或探测，不是「一次成功访问」。
// 写失败只记日志：页面已经写给用户了，不能回头改成 500。
func WithVisitStats(next http.Handler, queries *store.Queries) http.Handler {
	if queries == nil {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// 不可计数的请求不要包 writer：/download 与 /preview 靠底层 *http.response
		// 的 ReaderFrom 走 sendfile，包一层会退回用户态 32KiB 拷贝。
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			next.ServeHTTP(w, r)
			return
		}
		if !strings.HasPrefix(r.URL.Path, "/api/v1/") || strings.HasPrefix(r.URL.Path, "/api/v1/stats/") {
			next.ServeHTTP(w, r)
			return
		}

		rec := &statusRecorder{ResponseWriter: w}
		next.ServeHTTP(rec, r)
		if rec.status == 0 {
			// 处理器什么都没写也是 200；不把零值当失败。
			rec.status = http.StatusOK
		}
		if rec.status < http.StatusOK || rec.status >= http.StatusMultipleChoices {
			return
		}

		ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), visitRecordTimeout)
		defer cancel()
		if err := queries.RecordSiteVisit(ctx); err != nil {
			slog.Warn("记录访问计数失败", "path", r.URL.Path, "err", err)
		}
	})
}

// statusRecorder 只跟踪状态码；不改变响应，也不在 Write 之前伪造状态。
type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (r *statusRecorder) WriteHeader(code int) {
	if r.status == 0 {
		r.status = code
	}
	r.ResponseWriter.WriteHeader(code)
}

func (r *statusRecorder) Write(b []byte) (int, error) {
	if r.status == 0 {
		r.status = http.StatusOK
	}
	return r.ResponseWriter.Write(b)
}

// Unwrap 让 http.ResponseController 能拿到底层 writer（Flush / Hijack）。
// 不实现它，包一层统计就会悄悄切断这些能力。
func (r *statusRecorder) Unwrap() http.ResponseWriter {
	return r.ResponseWriter
}
