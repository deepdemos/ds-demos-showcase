package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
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
//
// 只对本测试用户的 users 行用 OVERRIDING SYSTEM VALUE 构造错位 id，不推进共享库自增序列，
// 避免污染同一测试库里后续运行的其它测试用例。
func registerMismatchedAdmin(t *testing.T, pool *pgxpool.Pool, idSvc *identity.Service, tag string) (identity.Account, string) {
	t.Helper()
	ctx := context.Background()
	acc, sid := registerVerified(t, pool, idSvc, identity.RegisterInput{
		Email:       "it-feat-" + tag + "@example.com",
		Password:    "featuredtest123",
		Username:    "it-feat-" + tag,
		DisplayName: "精选测试-" + tag,
	})
	t.Cleanup(func() { cleanupAuthor(t, pool, acc.Sub) })

	if _, err := pool.Exec(ctx, `DELETE FROM users WHERE id = $1`, acc.UserID); err != nil {
		t.Fatalf("删除原 users 投影失败: %v", err)
	}
	var mismatchedUserID int64
	if err := pool.QueryRow(ctx, `
		INSERT INTO users (id, sub) OVERRIDING SYSTEM VALUE
		VALUES (GREATEST(COALESCE((SELECT max(id) FROM users), 0), $1) + 100000, $2)
		RETURNING id`, acc.ID, acc.Sub,
	).Scan(&mismatchedUserID); err != nil {
		t.Fatalf("写入错位 users 投影失败: %v", err)
	}
	acc.UserID = mismatchedUserID
	if acc.ID == acc.UserID {
		t.Fatalf("账号 id 未错开：accounts.id=%d == users.id=%d", acc.ID, acc.UserID)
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

type featuredAuditItemSnapshot struct {
	Slug    string `json:"slug"`
	Channel string `json:"channel"`
	Order   int    `json:"order"`
}

type featuredAuditSnapshot struct {
	Items []featuredAuditItemSnapshot `json:"items"`
}

func assertLatestFeaturedAudit(t *testing.T, pool *pgxpool.Pool, wantActorID int64, wantBefore, wantAfter []string) {
	t.Helper()
	var actorID int64
	var beforeRaw, afterRaw []byte
	if err := pool.QueryRow(context.Background(), `
		SELECT actor_id, before, after
		FROM audit_log
		WHERE action = 'featured_order' AND entity_type = 'demo' AND entity_id = 0
		ORDER BY id DESC LIMIT 1`,
	).Scan(&actorID, &beforeRaw, &afterRaw); err != nil {
		t.Fatalf("查精选审计失败: %v", err)
	}
	if actorID != wantActorID {
		t.Fatalf("审计 actor_id = %d，想要 accounts.id %d", actorID, wantActorID)
	}
	checkSnap := func(label string, raw []byte, want []string) {
		t.Helper()
		var snap featuredAuditSnapshot
		if err := json.Unmarshal(raw, &snap); err != nil {
			t.Fatalf("解析审计 %s 快照失败（%s）: %v", label, raw, err)
		}
		if snap.Items == nil || len(snap.Items) != len(want) {
			t.Fatalf("审计 %s 快照条数 = %+v，想要 %v", label, snap.Items, want)
		}
		for i, slug := range want {
			if snap.Items[i].Slug != slug || snap.Items[i].Order != i+1 || snap.Items[i].Channel != "deep" {
				t.Fatalf("审计 %s 第 %d 项 = %+v，想要 slug=%s channel=deep order=%d",
					label, i, snap.Items[i], slug, i+1)
			}
		}
	}
	checkSnap("before", beforeRaw, wantBefore)
	checkSnap("after", afterRaw, wantAfter)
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

	// 验证落库：demo_channels.curated_by = users.id，audit_log.actor_id = accounts.id 且 before/after 正确。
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
	assertLatestFeaturedAudit(t, pool, curatorA.ID, []string{}, []string{slugA, slugB})

	// 公开端立即反映顺序，且分类数组非 nil（CUR-003）。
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

	// 3. 原地调序：[slugA, slugB] → [slugB, slugA]，检验新主位与审计前后快照。
	rec = featuredCall(t, h, http.MethodPut, "/api/v1/admin/featured", sidB, map[string]any{
		"slugs": []string{slugB, slugA},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("原地调序失败 = %d：%s", rec.Code, rec.Body.String())
	}
	assertLatestFeaturedAudit(t, pool, curatorB.ID, []string{slugA, slugB}, []string{slugB, slugA})
	rec = featuredCall(t, h, http.MethodGet, "/api/v1/featured", "", nil)
	pub = api.PublicFeaturedList{}
	_ = json.Unmarshal(rec.Body.Bytes(), &pub)
	if len(pub.Items) != 2 || pub.Items[0].Demo.Slug != slugB || pub.Items[0].FeaturedOrder != 1 ||
		pub.Items[1].Demo.Slug != slugA || pub.Items[1].FeaturedOrder != 2 {
		t.Fatalf("调序后公开精选列表不对: %+v", pub.Items)
	}

	// 4. 移出：将 slugA 移出，仅保留 slugB。
	rec = featuredCall(t, h, http.MethodPut, "/api/v1/admin/featured", sidB, map[string]any{
		"slugs": []string{slugB},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("移出精选失败 = %d：%s", rec.Code, rec.Body.String())
	}
	assertLatestFeaturedAudit(t, pool, curatorB.ID, []string{slugB, slugA}, []string{slugB})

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

	// 管理端读同步反映为仅剩 slugB（order=1, curatedBy=curatorB.UserID）。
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

	// 5. 清空精选池：传 [] 后公开端仍 200 且空（CUR-007），审计记录 before=[slugB], after=[]。
	rec = featuredCall(t, h, http.MethodPut, "/api/v1/admin/featured", sidB, map[string]any{
		"slugs": []string{},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("清空精选失败 = %d：%s", rec.Code, rec.Body.String())
	}
	assertLatestFeaturedAudit(t, pool, curatorB.ID, []string{slugB}, []string{})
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

func TestIntegrationFeaturedRenumberingAndMultiChannel(t *testing.T) {
	h, idSvc, pool := newSortHandler(t)
	cleanupFeaturedAudits(t, pool)

	_, adminSID := registerMismatchedAdmin(t, pool, idSvc, "renum")
	slugA := publishedDemo(t, h, pool, adminSID, "主位下架测试 A")
	slugB := publishedDemo(t, h, pool, adminSID, "顺位替补测试 B")

	// 给 slugB 再挂一个 listed 渠道 astra，确认多次加渠道不会在精选里变两条（CUR-005）。
	if rec := channelCall(t, h, http.MethodPost, "/api/v1/admin/demos/"+slugB+"/channels", adminSID,
		map[string]any{"channel": "astra", "visibility": "listed", "lang": "en"}); rec.Code != http.StatusCreated {
		t.Fatalf("追加 astra 渠道失败 = %d：%s", rec.Code, rec.Body.String())
	}

	if rec := featuredCall(t, h, http.MethodPut, "/api/v1/admin/featured", adminSID, map[string]any{
		"slugs": []string{slugA, slugB},
	}); rec.Code != http.StatusOK {
		t.Fatalf("加入精选失败 = %d：%s", rec.Code, rec.Body.String())
	}

	// slugB 在库里只能有一条 featured=true 的渠道行。
	var featRows int
	if err := pool.QueryRow(context.Background(), `
		SELECT count(*) FROM demo_channels c JOIN demos d ON d.id = c.demo_id
		WHERE d.slug = $1 AND c.featured`, slugB,
	).Scan(&featRows); err != nil || featRows != 1 {
		t.Fatalf("多渠道精选行数 = %d（err=%v），想要 1", featRows, err)
	}

	// 制造异常脏数据场景：即使库里有 featured=true 但 featured_order=NULL 的行，也不会吐出 featuredOrder=0。
	if _, err := pool.Exec(context.Background(), `
		UPDATE demo_channels SET featured = true, featured_order = NULL
		WHERE demo_id = (SELECT id FROM demos WHERE slug = $1) AND channel = 'deep'`, slugB); err != nil {
		t.Fatalf("造空 order 行失败: %v", err)
	}

	// 第 1 位 slugA 下架：公开端与管理端重排为连续 1..N，slugB（经 astra 渠道）补上 featuredOrder=1 主展示位，
	// 不会出现 order=2 断号或 order=0 脏数据。
	if _, err := pool.Exec(context.Background(), `
		UPDATE demos SET lifecycle_state = 'archived' WHERE slug = $1`, slugA); err != nil {
		t.Fatalf("下架 slugA 失败: %v", err)
	}
	rec := featuredCall(t, h, http.MethodGet, "/api/v1/featured", "", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("公开读精选 = %d：%s", rec.Code, rec.Body.String())
	}
	var pub api.PublicFeaturedList
	_ = json.Unmarshal(rec.Body.Bytes(), &pub)
	if len(pub.Items) != 1 || pub.Items[0].Demo.Slug != slugB || pub.Items[0].FeaturedOrder != 1 {
		t.Fatalf("主位下架后公开精选 = %+v，想要仅 %s 且 featuredOrder=1", pub.Items, slugB)
	}

	rec = featuredCall(t, h, http.MethodGet, "/api/v1/admin/featured", adminSID, nil)
	var adm api.AdminFeaturedList
	_ = json.Unmarshal(rec.Body.Bytes(), &adm)
	if len(adm.Items) != 1 || adm.Items[0].Slug != slugB || adm.Items[0].FeaturedOrder != 1 {
		t.Fatalf("主位下架后管理端精选 = %+v，想要仅 %s 且 featuredOrder=1", adm.Items, slugB)
	}

	// slugA 恢复上架后按原序号回位到第 1 位，slugB 回到第 2 位。
	if _, err := pool.Exec(context.Background(), `
		UPDATE demos SET lifecycle_state = 'published' WHERE slug = $1`, slugA); err != nil {
		t.Fatalf("恢复 slugA 失败: %v", err)
	}
	rec = featuredCall(t, h, http.MethodGet, "/api/v1/featured", "", nil)
	pub = api.PublicFeaturedList{}
	_ = json.Unmarshal(rec.Body.Bytes(), &pub)
	if len(pub.Items) != 2 || pub.Items[0].Demo.Slug != slugA || pub.Items[0].FeaturedOrder != 1 ||
		pub.Items[1].Demo.Slug != slugB || pub.Items[1].FeaturedOrder != 2 {
		t.Fatalf("恢复上架后公开精选 = %+v，想要 [%s:1 %s:2]", pub.Items, slugA, slugB)
	}
}
