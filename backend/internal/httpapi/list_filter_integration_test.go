package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// 作者筛选（SCH-004 的一类）：取值是公开用户名，而不是内部 users.id。
//
// 用例同时钉三件事：作者能单独生效、大小写不敏感、与分类/模型筛选是**维度间 AND**。
// 「单独生效」必须靠对照作品证明：只有一件作品时，筛选完全不生效也会得到同样的条数。

func mkPublishedOwnedDemo(t *testing.T, pool *pgxpool.Pool, slug, title string, authorID int64) {
	t.Helper()
	ctx := context.Background()
	var id int64
	if err := pool.QueryRow(ctx, `
		INSERT INTO demos (slug, title, description, author_id, moderation_state, lifecycle_state)
		VALUES ($1, $2, '简介', $3, 'approved', 'draft')
		RETURNING id`, slug, title, authorID).Scan(&id); err != nil {
		t.Fatalf("建作者作品 %s 失败: %v", slug, err)
	}
	var rev int64
	if err := pool.QueryRow(ctx, `
		INSERT INTO demo_revisions (demo_id, rev_no, demo_type, source)
		VALUES ($1, 1, 'web', 'upload') RETURNING id`, id).Scan(&rev); err != nil {
		t.Fatalf("建作者作品版本失败: %v", err)
	}
	if _, err := pool.Exec(ctx, `UPDATE demos SET current_revision_id = $1 WHERE id = $2`, rev, id); err != nil {
		t.Fatalf("设置当前版本失败: %v", err)
	}
	publishNow(t, pool, slug)
	t.Cleanup(func() {
		if _, err := pool.Exec(context.Background(), "DELETE FROM demos WHERE slug = $1", slug); err != nil {
			t.Logf("清理作者作品失败: %v", err)
		}
	})
}

func TestIntegrationListAuthorFilter(t *testing.T) {
	pool := integrationPool(t)
	seed(t, pool)
	ctx := context.Background()
	h := New(pool, store.New(pool), integrationIdentity(t, pool), nil, nil)

	alice, _ := registerVerified(t, pool, h.identity, identity.RegisterInput{
		Email:       "it-filter-alice@example.com",
		Password:    "filtertest123",
		Username:    "it-filter-alice",
		DisplayName: "筛选作者甲",
	})
	t.Cleanup(func() { cleanupAuthor(t, pool, alice.Sub) })
	bob, _ := registerVerified(t, pool, h.identity, identity.RegisterInput{
		Email:       "it-filter-bob@example.com",
		Password:    "filtertest123",
		Username:    "it-filter-bob",
		DisplayName: "筛选作者乙",
	})
	t.Cleanup(func() { cleanupAuthor(t, pool, bob.Sub) })

	mkPublishedOwnedDemo(t, pool, "it-filter-a", "作者甲的作品", alice.UserID)
	mkPublishedOwnedDemo(t, pool, "it-filter-b", "作者乙的作品", bob.UserID)

	// 同一分类挂到两件作品上：分类单独筛选出 2 条，叠加作者后只留 1 条。
	genre := mkClassification(t, pool, "genre", "it-filter-game", "筛选小游戏")
	if _, err := pool.Exec(ctx,
		`INSERT INTO demo_classifications (demo_id, dimension, classification_id)
		 SELECT id, 'genre', $1 FROM demos WHERE slug IN ('it-filter-a', 'it-filter-b')`, genre); err != nil {
		t.Fatalf("挂分类失败: %v", err)
	}

	// 模型只挂在甲的作品上：用「乙 + 这个模型」证明维度间是 AND 而不是 OR。
	var modelID int64
	if err := pool.QueryRow(ctx,
		`INSERT INTO models (slug, name) VALUES ('it-filter-model', '筛选模型') RETURNING id`).Scan(&modelID); err != nil {
		t.Fatalf("建模型失败: %v", err)
	}
	t.Cleanup(func() {
		// 显式先删关联再删模型：模型外键是 ON DELETE RESTRICT。
		if _, err := pool.Exec(context.Background(),
			"DELETE FROM demo_revision_models WHERE model_id = $1", modelID); err != nil {
			t.Logf("清理模型关联失败: %v", err)
		}
		if _, err := pool.Exec(context.Background(), "DELETE FROM models WHERE id = $1", modelID); err != nil {
			t.Logf("清理模型失败: %v", err)
		}
	})
	if _, err := pool.Exec(ctx, `
		INSERT INTO demo_revision_models (revision_id, model_id)
		SELECT published_revision_id, $1 FROM demos WHERE slug = 'it-filter-a'`, modelID); err != nil {
		t.Fatalf("挂模型失败: %v", err)
	}

	cases := []struct {
		name  string
		query string
		want  int
	}{
		{name: "不带筛选", query: "/api/v1/demos", want: 3}, // 种子里还有 it-published
		{name: "空 author 等同没传", query: "/api/v1/demos?author=", want: 3},
		{name: "作者单独生效", query: "/api/v1/demos?author=it-filter-alice", want: 1},
		{name: "用户名大小写不敏感", query: "/api/v1/demos?author=IT-Filter-Alice", want: 1},
		{name: "多个作者维度内取并集", query: "/api/v1/demos?author=it-filter-alice&author=it-filter-bob", want: 2},
		{name: "不存在的作者不报错也不命中", query: "/api/v1/demos?author=it-no-such-author", want: 0},
		{name: "分类单独生效", query: "/api/v1/demos?genre=it-filter-game", want: 2},
		{name: "作者与分类叠加是 AND", query: "/api/v1/demos?author=it-filter-alice&genre=it-filter-game", want: 1},
		{name: "模型单独生效", query: "/api/v1/demos?model=it-filter-model", want: 1},
		{name: "作者与模型叠加是 AND", query: "/api/v1/demos?author=it-filter-bob&model=it-filter-model", want: 0},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			NewRouter(h, nil, nil).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, tc.query, nil))
			if rec.Code != http.StatusOK {
				t.Fatalf("状态码 = %d，想要 200；响应体：%s", rec.Code, rec.Body.String())
			}
			var body api.DemoList
			if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
				t.Fatalf("响应不是 JSON: %v", err)
			}
			if body.Total != tc.want {
				t.Fatalf("total = %d，想要 %d", body.Total, tc.want)
			}
			// total 与列表条数是两条 SQL，口径漏一边就会对不上。
			if len(body.Items) != tc.want {
				t.Fatalf("列表 %d 条，想要 %d", len(body.Items), tc.want)
			}
		})
	}
}
