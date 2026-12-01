package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"sync"
	"testing"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/demo"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
)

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
	deletedSlug := publishedDemo(t, h, pool, adminSID, "软删作品")
	if _, err := pool.Exec(context.Background(), `
		UPDATE demos SET deleted_at = GREATEST(now(), created_at) WHERE slug = $1`, deletedSlug); err != nil {
		t.Fatalf("改 deleted 失败: %v", err)
	}
	erasedSlug := publishedDemo(t, h, pool, adminSID, "擦除作品")
	if _, err := pool.Exec(context.Background(), `
		UPDATE demos
		SET deleted_at = GREATEST(now(), created_at),
		    erased_at = GREATEST(now(), created_at),
		    title = NULL, description = NULL, cover_url = NULL, cover_thumb_url = NULL, cover_inline = NULL
		WHERE slug = $1`, erasedSlug); err != nil {
		t.Fatalf("改 erased 失败: %v", err)
	}

	// 1. 重复 slug -> 400（CUR-005 不允许重复条目）。
	if rec := featuredCall(t, h, http.MethodPut, "/api/v1/admin/featured", adminSID, map[string]any{
		"slugs": []string{listedSlug, listedSlug},
	}); rec.Code != http.StatusBadRequest {
		t.Fatalf("重复 slug = %d，想要 400：%s", rec.Code, rec.Body.String())
	}

	// 2. 缺少 slugs / 未知字段 / 空字符串 / 纯空白 / 超过 50 条 -> 400。
	if rec := featuredCall(t, h, http.MethodPut, "/api/v1/admin/featured", adminSID, map[string]any{}); rec.Code != http.StatusBadRequest {
		t.Fatalf("缺少 slugs = %d，想要 400", rec.Code)
	}
	if rec := featuredCall(t, h, http.MethodPut, "/api/v1/admin/featured", adminSID, map[string]any{
		"slugs": []string{},
		"extra": 1,
	}); rec.Code != http.StatusBadRequest {
		t.Fatalf("未知字段 = %d，想要 400：%s", rec.Code, rec.Body.String())
	}
	if rec := featuredCall(t, h, http.MethodPut, "/api/v1/admin/featured", adminSID, map[string]any{
		"slugs": []string{""},
	}); rec.Code != http.StatusBadRequest {
		t.Fatalf("空 slug = %d，想要 400", rec.Code)
	}
	if rec := featuredCall(t, h, http.MethodPut, "/api/v1/admin/featured", adminSID, map[string]any{
		"slugs": []string{"   "},
	}); rec.Code != http.StatusBadRequest {
		t.Fatalf("纯空白 slug = %d，想要 400", rec.Code)
	}
	tooMany := make([]string, 51)
	for i := range tooMany {
		tooMany[i] = fmt.Sprintf("slug-%d", i)
	}
	if rec := featuredCall(t, h, http.MethodPut, "/api/v1/admin/featured", adminSID, map[string]any{
		"slugs": tooMany,
	}); rec.Code != http.StatusBadRequest {
		t.Fatalf("超过 50 条 = %d，想要 400", rec.Code)
	}

	// 3. 不存在 / 软删 / 已擦除作品 -> 404。
	for _, missing := range []struct {
		name string
		slug string
	}{
		{"missing", "no-such-featured-demo"},
		{"deleted", deletedSlug},
		{"erased", erasedSlug},
	} {
		if rec := featuredCall(t, h, http.MethodPut, "/api/v1/admin/featured", adminSID, map[string]any{
			"slugs": []string{missing.slug},
		}); rec.Code != http.StatusNotFound {
			t.Fatalf("%s 作品 = %d，想要 404：%s", missing.name, rec.Code, rec.Body.String())
		}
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

	// 5. 先合法加入精选，再把作品下架，公开端点不得再返回它（CUR-004）。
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
