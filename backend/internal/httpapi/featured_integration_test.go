package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/demo"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
)

func featuredCall(t *testing.T, h *Handler, method, path, sid string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var req *http.Request
	if body == nil {
		req = httptest.NewRequest(method, path, nil)
	} else {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("序列化请求失败: %v", err)
		}
		req = httptest.NewRequest(method, path, bytes.NewReader(raw))
		req.Header.Set("Content-Type", "application/json")
	}
	if sid != "" {
		req.AddCookie(&http.Cookie{Name: sessionCookie, Value: sid})
	}
	rec := httptest.NewRecorder()
	NewRouter(h, nil, nil).ServeHTTP(rec, req)
	return rec
}

// registerMismatchedAdmin 造一个 accounts.id != users.id 的管理员账号，专门用来钉死
// demo_channels.curated_by = users.id 与 audit_log.actor_id = accounts.id（#504）。
func registerMismatchedAdmin(t *testing.T, pool *pgxpool.Pool, idSvc *identity.Service, tag string) (identity.Account, string) {
	t.Helper()
	ctx := context.Background()
	if _, err := pool.Exec(ctx,
		`SELECT setval(pg_get_serial_sequence('accounts', 'id'), (SELECT COALESCE(max(id), 0) + 100 FROM accounts))`,
	); err != nil {
		t.Fatalf("推进 accounts 序列失败: %v", err)
	}
	acc, sid := registerVerified(t, pool, idSvc, identity.RegisterInput{
		Email:       "it-feat-" + tag + "@example.com",
		Password:    "featuredtest123",
		Username:    "it-feat-" + tag,
		DisplayName: "精选测试-" + tag,
	})
	t.Cleanup(func() { cleanupAuthor(t, pool, acc.Sub) })
	if acc.ID == acc.UserID {
		t.Fatalf("账号序列未错开：accounts.id=%d == users.id=%d", acc.ID, acc.UserID)
	}
	if _, err := pool.Exec(ctx, `UPDATE accounts SET role = 'admin' WHERE sub = $1`, acc.Sub); err != nil {
		t.Fatalf("提权 admin 失败: %v", err)
	}
	return acc, sid
}

func cleanupFeaturedAudits(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(),
			`DELETE FROM audit_log WHERE entity_type = 'demo' AND entity_id = 0 AND action = 'featured_order'`)
	})
}

func TestIntegrationFeaturedLifecycleAndCuratorID(t *testing.T) {
	h, idSvc, pool := newSortHandler(t)
	cleanupFeaturedAudits(t, pool)

	curatorA, sidA := registerMismatchedAdmin(t, pool, idSvc, "cur-a")
	curatorB, sidB := registerMismatchedAdmin(t, pool, idSvc, "cur-b")

	slugA := publishedDemo(t, h, pool, sidA, "精选作品 A")
	slugB := publishedDemo(t, h, pool, sidA, "精选作品 B")

	// 1. 初始空精选池：公开端点返回 200 + 空数组（CUR-007）。
	rec := featuredCall(t, h, http.MethodGet, "/api/v1/featured", "", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("空精选池公开读 = %d，想要 200：%s", rec.Code, rec.Body.String())
	}
	var emptyPub api.PublicFeaturedList
	if err := json.Unmarshal(rec.Body.Bytes(), &emptyPub); err != nil {
		t.Fatalf("解析公开精选列表失败: %v", err)
	}
	if emptyPub.Items == nil || len(emptyPub.Items) != 0 {
		t.Fatalf("空精选池响应 = %+v，想要 []", emptyPub.Items)
	}

	// 2. 用 accounts.id != users.id 的 curatorA 加入 [slugA, slugB]。
	rec = featuredCall(t, h, http.MethodPut, "/api/v1/admin/featured", sidA, map[string]any{
		"slugs": []string{slugA, slugB},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("设置精选失败 = %d：%s", rec.Code, rec.Body.String())
	}
	var saved api.AdminFeaturedList
	if err := json.Unmarshal(rec.Body.Bytes(), &saved); err != nil {
		t.Fatalf("解析管理端精选失败: %v", err)
	}
	if len(saved.Items) != 2 || saved.Items[0].Slug != slugA || saved.Items[0].FeaturedOrder != 1 ||
		saved.Items[1].Slug != slugB || saved.Items[1].FeaturedOrder != 2 {
		t.Fatalf("返回精选列表不对: %+v", saved.Items)
	}
	for i, item := range saved.Items {
		if item.CuratedBy == nil || *item.CuratedBy != curatorA.UserID {
			t.Fatalf("响应第 %d 项 curatedBy = %v，想要 users.id %d（不是 accounts.id %d）",
				i, item.CuratedBy, curatorA.UserID, curatorA.ID)
		}
	}

	// 验证落库：demo_channels.curated_by = users.id，audit_log.actor_id = accounts.id。
	ctx := context.Background()
	for _, want := range []struct {
		slug  string
		order int
	}{{slugA, 1}, {slugB, 2}} {
		var featured bool
		var order int
		var curatedBy int64
		if err := pool.QueryRow(ctx, `
			SELECT c.featured, c.featured_order, c.curated_by
			FROM demo_channels c JOIN demos d ON d.id = c.demo_id
			WHERE d.slug = $1`, want.slug,
		).Scan(&featured, &order, &curatedBy); err != nil {
			t.Fatalf("查 %s 精选列失败: %v", want.slug, err)
		}
		if !featured || order != want.order || curatedBy != curatorA.UserID {
			t.Fatalf("%s 落库 = featured:%v order:%d curated_by:%d，想要 true/%d/%d",
				want.slug, featured, order, curatedBy, want.order, curatorA.UserID)
		}
	}

	var auditActor int64
	var beforeRaw, afterRaw []byte
	if err := pool.QueryRow(ctx, `
		SELECT actor_id, before, after
		FROM audit_log
		WHERE action = 'featured_order' AND entity_type = 'demo' AND entity_id = 0
		ORDER BY id DESC LIMIT 1`,
	).Scan(&auditActor, &beforeRaw, &afterRaw); err != nil {
		t.Fatalf("查精选审计失败: %v", err)
	}
	if auditActor != curatorA.ID {
		t.Fatalf("审计 actor_id = %d，想要 accounts.id %d（不是 users.id %d）",
			auditActor, curatorA.ID, curatorA.UserID)
	}

	// 公开端立即反映顺序，且分类数组非空/非 null（CUR-003）。
	rec = featuredCall(t, h, http.MethodGet, "/api/v1/featured", "", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("公开读精选 = %d：%s", rec.Code, rec.Body.String())
	}
	var pub api.PublicFeaturedList
	if err := json.Unmarshal(rec.Body.Bytes(), &pub); err != nil {
		t.Fatalf("解析公开精选失败: %v", err)
	}
	if len(pub.Items) != 2 || pub.Items[0].Demo.Slug != slugA || pub.Items[0].FeaturedOrder != 1 ||
		pub.Items[1].Demo.Slug != slugB || pub.Items[1].FeaturedOrder != 2 ||
		pub.Items[0].Demo.Classifications == nil {
		t.Fatalf("公开精选列表不对: %+v", pub.Items)
	}

	// 3. 调序 + 移出：由另一位 accounts.id != users.id 的 curatorB 将 slugB 设为唯一精选（移出 slugA）。
	rec = featuredCall(t, h, http.MethodPut, "/api/v1/admin/featured", sidB, map[string]any{
		"slugs": []string{slugB},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("移出精选失败 = %d：%s", rec.Code, rec.Body.String())
	}

	// 被移出的 slugA：featured=false, featured_order=NULL, curated_by = curatorB.UserID。
	var aFeatured bool
	var aOrder *int
	var aCuratedBy int64
	if err := pool.QueryRow(ctx, `
		SELECT c.featured, c.featured_order, c.curated_by
		FROM demo_channels c JOIN demos d ON d.id = c.demo_id
		WHERE d.slug = $1`, slugA,
	).Scan(&aFeatured, &aOrder, &aCuratedBy); err != nil {
		t.Fatalf("查被移出项失败: %v", err)
	}
	if aFeatured || aOrder != nil || aCuratedBy != curatorB.UserID {
		t.Fatalf("移出后 %s = featured:%v order:%v curated_by:%d，想要 false/nil/%d",
			slugA, aFeatured, aOrder, aCuratedBy, curatorB.UserID)
	}

	// 保留的 slugB：featured=true, featured_order=1, curated_by = curatorB.UserID。
	var bFeatured bool
	var bOrder int
	var bCuratedBy int64
	if err := pool.QueryRow(ctx, `
		SELECT c.featured, c.featured_order, c.curated_by
		FROM demo_channels c JOIN demos d ON d.id = c.demo_id
		WHERE d.slug = $1`, slugB,
	).Scan(&bFeatured, &bOrder, &bCuratedBy); err != nil {
		t.Fatalf("查保留项失败: %v", err)
	}
	if !bFeatured || bOrder != 1 || bCuratedBy != curatorB.UserID {
		t.Fatalf("移出后 %s = featured:%v order:%d curated_by:%d，想要 true/1/%d",
			slugB, bFeatured, bOrder, bCuratedBy, curatorB.UserID)
	}

	// 验证第二条审计记录记的是 curatorB.ID。
	if err := pool.QueryRow(ctx, `
		SELECT actor_id
		FROM audit_log
		WHERE action = 'featured_order' AND entity_type = 'demo' AND entity_id = 0
		ORDER BY id DESC LIMIT 1`,
	).Scan(&auditActor); err != nil {
		t.Fatalf("查第二次审计失败: %v", err)
	}
	if auditActor != curatorB.ID {
		t.Fatalf("第二次审计 actor_id = %d，想要 accounts.id %d", auditActor, curatorB.ID)
	}

	// 管理端读也应同步反映为仅剩 slugB（order=1, curatedBy=curatorB.UserID）。
	rec = featuredCall(t, h, http.MethodGet, "/api/v1/admin/featured", sidB, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("管理端读精选 = %d：%s", rec.Code, rec.Body.String())
	}
	var adminGot api.AdminFeaturedList
	if err := json.Unmarshal(rec.Body.Bytes(), &adminGot); err != nil {
		t.Fatalf("解析管理端读结果失败: %v", err)
	}
	if len(adminGot.Items) != 1 || adminGot.Items[0].Slug != slugB || adminGot.Items[0].FeaturedOrder != 1 ||
		adminGot.Items[0].CuratedBy == nil || *adminGot.Items[0].CuratedBy != curatorB.UserID {
		t.Fatalf("管理端读列表不对: %+v", adminGot.Items)
	}

	// 4. 清空精选池：传 [] 后公开端仍 200 且空（CUR-007）。
	rec = featuredCall(t, h, http.MethodPut, "/api/v1/admin/featured", sidB, map[string]any{
		"slugs": []string{},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("清空精选失败 = %d：%s", rec.Code, rec.Body.String())
	}
	rec = featuredCall(t, h, http.MethodGet, "/api/v1/featured", "", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("清空后公开读精选 = %d，想要 200", rec.Code)
	}
	pub = api.PublicFeaturedList{}
	if err := json.Unmarshal(rec.Body.Bytes(), &pub); err != nil {
		t.Fatalf("解析清空后响应失败: %v", err)
	}
	if len(pub.Items) != 0 {
		t.Fatalf("清空后公开列表非空: %+v", pub.Items)
	}
}

func TestIntegrationFeaturedDoesNotChangeRatings(t *testing.T) {
	h, idSvc, pool := newSortHandler(t)
	cleanupFeaturedAudits(t, pool)

	_, adminSID := registerMismatchedAdmin(t, pool, idSvc, "rate")
	slug := publishWithStats(t, h, pool, adminSID, "精选不改评分", 10, 2, 3)
	if _, err := pool.Exec(context.Background(), `
		UPDATE demo_stats SET rating_sum = 13, rating_count = 3, rating_avg = 4.33
		WHERE demo_id = (SELECT id FROM demos WHERE slug = $1)`, slug); err != nil {
		t.Fatalf("写初始评分统计失败: %v", err)
	}

	if rec := featuredCall(t, h, http.MethodPut, "/api/v1/admin/featured", adminSID, map[string]any{
		"slugs": []string{slug},
	}); rec.Code != http.StatusOK {
		t.Fatalf("加精选失败 = %d：%s", rec.Code, rec.Body.String())
	}

	var count int64
	var avg float64
	if err := pool.QueryRow(context.Background(), `
		SELECT rating_count, rating_avg::float8
		FROM demo_stats WHERE demo_id = (SELECT id FROM demos WHERE slug = $1)`, slug,
	).Scan(&count, &avg); err != nil {
		t.Fatalf("查评分失败: %v", err)
	}
	if count != 3 || avg != 4.33 {
		t.Fatalf("加精选改变了评分: count=%d avg=%v，想要 3 / 4.33", count, avg)
	}
}

func TestIntegrationFeaturedRejections(t *testing.T) {
	h, idSvc, pool := newSortHandler(t)
	cleanupFeaturedAudits(t, pool)

	_, adminSID := registerMismatchedAdmin(t, pool, idSvc, "rej")
	listedSlug := publishedDemo(t, h, pool, adminSID, "已上架作品")
	pendingSlug := submitHTML(t, h, adminSID, "待审作品", `<!doctype html><p>pending</p>`)
	unlistedSlug := publishedDemo(t, h, pool, adminSID, "仅直链作品")
	if _, err := pool.Exec(context.Background(), `
		UPDATE demo_channels SET visibility = 'unlisted'
		WHERE demo_id = (SELECT id FROM demos WHERE slug = $1)`, unlistedSlug); err != nil {
		t.Fatalf("改 unlisted 失败: %v", err)
	}
	archivedSlug := publishedDemo(t, h, pool, adminSID, "已下架作品")
	if _, err := pool.Exec(context.Background(), `
		UPDATE demos SET lifecycle_state = 'archived' WHERE slug = $1`, archivedSlug); err != nil {
		t.Fatalf("改 archived 失败: %v", err)
	}

	// 1. 重复 slug -> 400（CUR-005 不允许重复条目）。
	if rec := featuredCall(t, h, http.MethodPut, "/api/v1/admin/featured", adminSID, map[string]any{
		"slugs": []string{listedSlug, listedSlug},
	}); rec.Code != http.StatusBadRequest {
		t.Fatalf("重复 slug = %d，想要 400：%s", rec.Code, rec.Body.String())
	}

	// 2. 缺少 slugs / 空字符串 / 未知字段 -> 400。
	if rec := featuredCall(t, h, http.MethodPut, "/api/v1/admin/featured", adminSID, map[string]any{}); rec.Code != http.StatusBadRequest {
		t.Fatalf("缺少 slugs = %d，想要 400", rec.Code)
	}
	if rec := featuredCall(t, h, http.MethodPut, "/api/v1/admin/featured", adminSID, map[string]any{
		"slugs": []string{""},
	}); rec.Code != http.StatusBadRequest {
		t.Fatalf("空 slug = %d，想要 400", rec.Code)
	}

	// 3. 不存在的作品 -> 404。
	if rec := featuredCall(t, h, http.MethodPut, "/api/v1/admin/featured", adminSID, map[string]any{
		"slugs": []string{"no-such-featured-demo"},
	}); rec.Code != http.StatusNotFound {
		t.Fatalf("不存在作品 = %d，想要 404：%s", rec.Code, rec.Body.String())
	}

	// 4. pending / unlisted / archived -> 422（CUR-004）。
	for _, bad := range []struct {
		name string
		slug string
	}{
		{"pending", pendingSlug},
		{"unlisted", unlistedSlug},
		{"archived", archivedSlug},
	} {
		rec := featuredCall(t, h, http.MethodPut, "/api/v1/admin/featured", adminSID, map[string]any{
			"slugs": []string{listedSlug, bad.slug},
		})
		if rec.Code != http.StatusUnprocessableEntity {
			t.Fatalf("%s 作品加精选 = %d，想要 422：%s", bad.name, rec.Code, rec.Body.String())
		}
	}

	// 整批事务回滚：前面都失败过，listedSlug 不应该被部分写入。
	rec := featuredCall(t, h, http.MethodGet, "/api/v1/featured", "", nil)
	var pub api.PublicFeaturedList
	_ = json.Unmarshal(rec.Body.Bytes(), &pub)
	if len(pub.Items) != 0 {
		t.Fatalf("失败请求不应留下部分精选写入: %+v", pub.Items)
	}

	// 5. 先合法加入精选，再把作品下架/改 unlisted，公开端点不得再返回它（CUR-004）。
	if rec := featuredCall(t, h, http.MethodPut, "/api/v1/admin/featured", adminSID, map[string]any{
		"slugs": []string{listedSlug},
	}); rec.Code != http.StatusOK {
		t.Fatalf("加入精选失败 = %d", rec.Code)
	}
	if _, err := pool.Exec(context.Background(), `
		UPDATE demos SET lifecycle_state = 'archived' WHERE slug = $1`, listedSlug); err != nil {
		t.Fatalf("下架失败: %v", err)
	}
	rec = featuredCall(t, h, http.MethodGet, "/api/v1/featured", "", nil)
	pub = api.PublicFeaturedList{}
	_ = json.Unmarshal(rec.Body.Bytes(), &pub)
	if len(pub.Items) != 0 {
		t.Fatalf("已下架作品仍出现在公开精选里: %+v", pub.Items)
	}
}

func TestIntegrationFeaturedRequiresPermission(t *testing.T) {
	h, idSvc, pool := newSortHandler(t)
	cleanupFeaturedAudits(t, pool)

	userAcc, userSID := registerVerified(t, pool, idSvc, identity.RegisterInput{
		Email:       "it-feat-perm-user@example.com",
		Password:    "featuredtest123",
		Username:    "it-feat-perm-u",
		DisplayName: "普通用户",
	})
	t.Cleanup(func() { cleanupAuthor(t, pool, userAcc.Sub) })

	modAcc, modSID := registerVerified(t, pool, idSvc, identity.RegisterInput{
		Email:       "it-feat-perm-mod@example.com",
		Password:    "featuredtest123",
		Username:    "it-feat-perm-m",
		DisplayName: "版主",
	})
	t.Cleanup(func() { cleanupAuthor(t, pool, modAcc.Sub) })
	if _, err := pool.Exec(context.Background(),
		`UPDATE accounts SET role = 'moderator' WHERE sub = $1`, modAcc.Sub); err != nil {
		t.Fatalf("设 moderator 失败: %v", err)
	}

	for _, tc := range []struct {
		method string
		sid    string
		body   any
		want   int
	}{
		{http.MethodGet, "", nil, http.StatusUnauthorized},
		{http.MethodPut, "", map[string]any{"slugs": []string{}}, http.StatusUnauthorized},
		{http.MethodGet, userSID, nil, http.StatusForbidden},
		{http.MethodPut, userSID, map[string]any{"slugs": []string{}}, http.StatusForbidden},
		{http.MethodGet, modSID, nil, http.StatusForbidden},
		{http.MethodPut, modSID, map[string]any{"slugs": []string{}}, http.StatusForbidden},
	} {
		rec := featuredCall(t, h, tc.method, "/api/v1/admin/featured", tc.sid, tc.body)
		if rec.Code != tc.want {
			t.Fatalf("%s sid=%q = %d，想要 %d：%s", tc.method, tc.sid, rec.Code, tc.want, rec.Body.String())
		}
	}
}

func TestIntegrationFeaturedConcurrentReplaceRace(t *testing.T) {
	h, idSvc, pool := newSortHandler(t)
	cleanupFeaturedAudits(t, pool)

	curator, sid := registerMismatchedAdmin(t, pool, idSvc, "race")
	slugA := publishedDemo(t, h, pool, sid, "并发作品 A")
	slugB := publishedDemo(t, h, pool, sid, "并发作品 B")

	actor := demo.Actor{AccountID: curator.ID, UserID: curator.UserID, Role: "admin"}
	lists := [][]string{{slugA, slugB}, {slugB}}

	var wg sync.WaitGroup
	errs := make(chan error, len(lists))
	for _, list := range lists {
		wg.Add(1)
		go func(slugs []string) {
			defer wg.Done()
			_, err := h.demos.ReplaceFeatured(context.Background(), actor, slugs)
			errs <- err
		}(list)
	}
	wg.Wait()
	close(errs)

	for err := range errs {
		if err != nil {
			t.Fatalf("并发 ReplaceFeatured 失败: %v", err)
		}
	}

	// 最终态必须严格等于两组请求之一，不能出现混合 order 或两套并存。
	rec := featuredCall(t, h, http.MethodGet, "/api/v1/featured", "", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("并发后公开读 = %d：%s", rec.Code, rec.Body.String())
	}
	var pub api.PublicFeaturedList
	if err := json.Unmarshal(rec.Body.Bytes(), &pub); err != nil {
		t.Fatalf("解析并发后公开读失败: %v", err)
	}
	okTwo := len(pub.Items) == 2 && pub.Items[0].Demo.Slug == slugA && pub.Items[0].FeaturedOrder == 1 &&
		pub.Items[1].Demo.Slug == slugB && pub.Items[1].FeaturedOrder == 2
	okOne := len(pub.Items) == 1 && pub.Items[0].Demo.Slug == slugB && pub.Items[0].FeaturedOrder == 1
	if !okTwo && !okOne {
		t.Fatalf("并发替换产生非法中间态: %+v", pub.Items)
	}
}
