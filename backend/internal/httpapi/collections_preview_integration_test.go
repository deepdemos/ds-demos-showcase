package httpapi

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
)

// 收藏夹卡片的 previewCovers（契约 Collection.previewCovers）：
// 按加入时间倒序、最多 3 张、只收「有封面且仍可访问」的作品、空夹是 []（不是 null）。
// 可访问的口径 = ListCollectionItems 的 accessible = demo_public_demos 视图。

func TestIntegrationCollectionPreviewCovers(t *testing.T) {
	h, _, idSvc := newIdempotencyHandler(t)
	pool := integrationPool(t)

	owner, sid := registerVerified(t, pool, idSvc, registerInputFor(t, "预览封面主人"))
	t.Cleanup(func() { cleanupAuthor(t, pool, owner.Sub) })

	// 四件都带封面并按 1→4 的顺序加进默认夹；加入时间相同也有 id DESC 兜底，
	// 顺序与插入顺序一致。无封面的一件最后加——它是「最新加入」但不进预览。
	mk := func(title string, withCover bool) string {
		t.Helper()
		slug := submitHTML(t, h, sid, title, "<h1>x</h1>")
		publishNow(t, pool, slug)
		if withCover {
			if _, err := pool.Exec(context.Background(),
				`UPDATE demos SET cover_url = $1 WHERE slug = $2`,
				"https://cdn.example.test/"+slug+".png", slug); err != nil {
				t.Fatalf("写封面失败: %v", err)
			}
		}
		return slug
	}
	c1 := mk("封面一", true)
	c2 := mk("封面二", true)
	c3 := mk("封面三", true)
	c4 := mk("封面四", true)
	bare := mk("无封面", false)

	coverOf := func(slug string) string {
		t.Helper()
		var url string
		if err := pool.QueryRow(context.Background(),
			`SELECT cover_url FROM demos WHERE slug = $1`, slug).Scan(&url); err != nil {
			t.Fatalf("查封面失败: %v", err)
		}
		return url
	}

	defaultID := func() int {
		t.Helper()
		list := collectionList(t, h, sid)
		if len(list.Items) == 0 || !list.Items[0].IsDefault {
			t.Fatalf("第一条应是默认夹，实际 %+v", list.Items)
		}
		return list.Items[0].Id
	}
	addToDefault := func(slug string) {
		t.Helper()
		id := defaultID()
		rec := httptest.NewRecorder()
		h.AddCollectionItem(rec, collReq(http.MethodPost, "/api/v1/collections/"+itoa(id)+"/items",
			sid, `{"slug":"`+slug+`"}`), id)
		if rec.Code != http.StatusNoContent {
			t.Fatalf("收藏 %s = %d，想要 204（body=%s）", slug, rec.Code, rec.Body.String())
		}
	}
	for _, slug := range []string{c1, c2, c3, c4, bare} {
		addToDefault(slug)
	}

	defOf := func() api.Collection {
		t.Helper()
		list := collectionList(t, h, sid)
		def := list.Items[0]
		if !def.IsDefault {
			t.Fatalf("第一条应是默认夹，实际 %+v", list.Items)
		}
		return def
	}
	wantOrder := func(where string, covers []string, slugs ...string) {
		t.Helper()
		if len(covers) != len(slugs) {
			t.Fatalf("%s：预览封面 %d 张（%v），想要 %d 张（%v）", where, len(covers), covers, len(slugs), slugs)
		}
		for i, slug := range slugs {
			if covers[i] != coverOf(slug) {
				t.Fatalf("%s：第 %d 张 = %s，想要 %s 的封面（%s）", where, i+1, covers[i], slug, coverOf(slug))
			}
		}
	}

	// 列表：加入时间倒序、最多 3 张、无封面的不进。
	def := defOf()
	if def.PreviewCovers == nil {
		t.Fatal("previewCovers 恒返回，不该缺")
	}
	wantOrder("夹列表", *def.PreviewCovers, c4, c3, c2)

	// 夹详情同样带预览（主人读私有默认夹）。
	rec := httptest.NewRecorder()
	h.GetCollection(rec, collReq(http.MethodGet, "/api/v1/collections/"+itoa(def.Id), sid, ""), def.Id)
	detail := decodeCollection[api.CollectionDetail](t, rec)
	if detail.Collection.PreviewCovers == nil {
		t.Fatal("夹详情的 previewCovers 不该缺")
	}
	wantOrder("夹详情", *detail.Collection.PreviewCovers, c4, c3, c2)

	// 可访问性：下架封面三（archived 不在 demo_public_demos 里），它退出预览，
	// 名额顺延给封面一——「仍可访问」判的是当前状态，不是收藏那一刻。
	if _, err := pool.Exec(context.Background(),
		`UPDATE demos SET lifecycle_state = 'archived' WHERE slug = $1`, c3); err != nil {
		t.Fatalf("下架失败: %v", err)
	}
	def = defOf()
	wantOrder("下架后夹列表", *def.PreviewCovers, c4, c2, c1)

	// 新建的自定义夹没有条目：previewCovers 是空数组，不是缺字段。
	custom := mkCollection(t, h, sid, "空夹预览")
	if custom.PreviewCovers == nil || len(*custom.PreviewCovers) != 0 {
		t.Fatalf("新夹的 previewCovers 应为空数组（不是 null），实际 %v", custom.PreviewCovers)
	}

	// PATCH 的响应也带同一份预览：前端改完夹不必再拉一次列表。
	rec = httptest.NewRecorder()
	h.UpdateCollection(rec, collReq(http.MethodPatch, "/api/v1/collections/"+itoa(custom.Id), sid,
		`{"description":"改个说明"}`), custom.Id)
	updated := decodeCollection[api.Collection](t, rec)
	if updated.PreviewCovers == nil || len(*updated.PreviewCovers) != 0 {
		t.Fatalf("PATCH 响应的 previewCovers 应为空数组，实际 %v", updated.PreviewCovers)
	}

	// 公开夹列表（GET /users/{username}/collections）走同一口径：作者主页的夹卡片
	// 同样靠 previewCovers 画「一夹多页」，不能因为是公开端点就恒为空。
	pub := mkCollection(t, h, sid, "公开夹预览")
	rec = httptest.NewRecorder()
	h.UpdateCollection(rec, collReq(http.MethodPatch, "/api/v1/collections/"+itoa(pub.Id), sid,
		`{"visibility":"public"}`), pub.Id)
	if rec.Code != http.StatusOK {
		t.Fatalf("转公开 = %d，想要 200（body=%s）", rec.Code, rec.Body.String())
	}
	publicOf := func() api.Collection {
		t.Helper()
		list := decodeUserCollections(t, userCollectionsReq(t, h, owner.Username, "", api.ListUserCollectionsParams{}))
		for _, item := range list.Items {
			if item.Id == pub.Id {
				return item
			}
		}
		t.Fatalf("公开夹 %d 不在作者的公开夹列表里（%+v）", pub.Id, list.Items)
		return api.Collection{}
	}
	// 空的公开夹：空数组，不是缺字段。
	if empty := publicOf(); empty.PreviewCovers == nil || len(*empty.PreviewCovers) != 0 {
		t.Fatalf("空公开夹的 previewCovers 应为空数组，实际 %v", empty.PreviewCovers)
	}
	// 游客视角（不带会话）读公开夹：封面照常带出，顺序按加入时间倒序。
	// 故意先收 id 更大的封面四、再收封面二，并把加入时间写成确定值——这样「按加入时间倒序」
	// 与「按作品 id 倒序」给出的顺序相反，实现若偷偷换成 id 排序，这里会红。
	// 不能依赖 now()：同一时刻的两次请求在有些平台上时间相同，排序会退回 id 倒序兜底。
	for i, slug := range []string{c4, c2} {
		id := pub.Id
		rec := httptest.NewRecorder()
		h.AddCollectionItem(rec, collReq(http.MethodPost, "/api/v1/collections/"+itoa(id)+"/items",
			sid, `{"slug":"`+slug+`"}`), id)
		if rec.Code != http.StatusNoContent {
			t.Fatalf("收藏 %s 到公开夹 = %d，想要 204（body=%s）", slug, rec.Code, rec.Body.String())
		}
		if _, err := pool.Exec(context.Background(),
			`UPDATE collection_items SET added_at = now() - ($1::int * interval '1 hour')
			 WHERE collection_id = $2 AND demo_id = (SELECT id FROM demos WHERE slug = $3)`,
			2-i, id, slug); err != nil {
			t.Fatalf("改加入时间失败: %v", err)
		}
	}
	got := publicOf()
	if got.PreviewCovers == nil {
		t.Fatal("公开夹列表的 previewCovers 不该缺")
	}
	wantOrder("公开夹列表", *got.PreviewCovers, c2, c4)
}
