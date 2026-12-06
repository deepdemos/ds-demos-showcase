package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
)

// 管理端分类词表（#434）：列表带退役态与两个计数；改名只动 label；
// 退役不删行；合并搬引用不删行。全部用真库——这些断言的对象就是 SQL 的行为。

func mkClassID(t *testing.T, pool *pgxpool.Pool, dimension, slug, label string, parentID *int64) int64 {
	t.Helper()
	var id int64
	if err := pool.QueryRow(context.Background(),
		`INSERT INTO classifications (dimension, slug, label, parent_id) VALUES ($1, $2, $3, $4) RETURNING id`,
		dimension, slug, label, parentID).Scan(&id); err != nil {
		t.Fatalf("建分类失败: %v", err)
	}
	t.Cleanup(func() {
		if _, err := pool.Exec(context.Background(), "DELETE FROM classifications WHERE id = $1", id); err != nil {
			t.Logf("清理分类失败: %v", err)
		}
	})
	return id
}

func classAdminCall(t *testing.T, h *Handler, method, path, sid, body string) *httptest.ResponseRecorder {
	t.Helper()
	var req *http.Request
	if body == "" {
		req = httptest.NewRequest(method, path, nil)
	} else {
		req = httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
	}
	if sid != "" {
		req.AddCookie(&http.Cookie{Name: sessionCookie, Value: sid})
	}
	rec := httptest.NewRecorder()
	NewRouter(h, nil, nil).ServeHTTP(rec, req)
	return rec
}

func adminListClassifications(t *testing.T, h *Handler, sid string) api.AdminClassificationList {
	t.Helper()
	rec := classAdminCall(t, h, http.MethodGet, "/api/v1/admin/classifications", sid, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("管理列表 = %d，想要 200；body=%s", rec.Code, rec.Body.String())
	}
	var out api.AdminClassificationList
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("管理列表不是合法 JSON: %v", err)
	}
	return out
}

func findClass(list api.AdminClassificationList, id int64) *api.AdminClassification {
	for i := range list.Items {
		if list.Items[i].Id == id {
			return &list.Items[i]
		}
	}
	return nil
}

func TestIntegrationAdminClassificationList(t *testing.T) {
	h, idSvc, pool := newSortHandler(t)
	h.WithPool(pool)
	adminSID := mkAdmin(t, pool, idSvc, "cls-list")
	author, authorSID := registerVerified(t, pool, idSvc, registerInputFor(t, "分类列表作者"))
	t.Cleanup(func() { cleanupAuthor(t, pool, author.Sub) })

	tag := uniq()
	parentID := mkClassID(t, pool, "genre", "it-cls-parent-"+tag, "父级", nil)
	childID := mkClassID(t, pool, "genre", "it-cls-child-"+tag, "子级", &parentID)
	retiredID := mkClassID(t, pool, "subject", "it-cls-retired-"+tag, "退役题材", nil)
	if _, err := pool.Exec(context.Background(),
		`UPDATE classifications SET status = 'deprecated' WHERE id = $1`, retiredID); err != nil {
		t.Fatalf("置退役失败: %v", err)
	}

	demoSlug := "it-cls-demo-" + tag
	mkPlainPublished(t, pool, demoSlug)
	if _, err := pool.Exec(context.Background(), `
		INSERT INTO demo_classifications (demo_id, dimension, classification_id)
		SELECT id, 'genre', $1 FROM demos WHERE slug = $2`, parentID, demoSlug); err != nil {
		t.Fatalf("挂分类失败: %v", err)
	}

	// 无会话 / 普通用户：401 / 403。
	if rec := classAdminCall(t, h, http.MethodGet, "/api/v1/admin/classifications", "", ""); rec.Code != http.StatusUnauthorized {
		t.Fatalf("未登录 = %d，想要 401；body=%s", rec.Code, rec.Body.String())
	}
	if rec := classAdminCall(t, h, http.MethodGet, "/api/v1/admin/classifications", authorSID, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("普通用户 = %d，想要 403；body=%s", rec.Code, rec.Body.String())
	}
	if rec := classAdminCall(t, h, http.MethodPatch, "/api/v1/admin/classifications/"+itoa(int(parentID)), authorSID,
		`{"label":"偷改"}`); rec.Code != http.StatusForbidden {
		t.Fatalf("普通用户改名 = %d，想要 403；body=%s", rec.Code, rec.Body.String())
	}

	list := adminListClassifications(t, h, adminSID)

	parent := findClass(list, parentID)
	if parent == nil {
		t.Fatalf("列表里没有父级分类 %d", parentID)
	}
	if parent.DemoCount != 1 {
		t.Fatalf("父级 demoCount = %d，想要 1", parent.DemoCount)
	}
	if parent.ChildCount != 1 {
		t.Fatalf("父级 childCount = %d，想要 1", parent.ChildCount)
	}
	if parent.Status != "active" {
		t.Fatalf("父级 status = %q，想要 active", parent.Status)
	}
	if child := findClass(list, childID); child == nil || child.ParentId == nil || *child.ParentId != parentID {
		t.Fatalf("子级 parentId 不对: %+v", child)
	}
	retired := findClass(list, retiredID)
	if retired == nil {
		t.Fatal("退役分类必须出现在管理列表里")
	}
	if retired.Status != "deprecated" {
		t.Fatalf("退役分类 status = %q，想要 deprecated", retired.Status)
	}
}

func TestIntegrationAdminClassificationRenameAndRetire(t *testing.T) {
	h, idSvc, pool := newSortHandler(t)
	h.WithPool(pool)
	adminSID := mkAdmin(t, pool, idSvc, "cls-write")
	tag := uniq()

	itemID := mkClassID(t, pool, "subject", "it-cls-rename-"+tag, "旧名字", nil)
	rec := classAdminCall(t, h, http.MethodPatch, "/api/v1/admin/classifications/"+itoa(int(itemID)), adminSID,
		`{"label":"  新名字  "}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("改名 = %d，想要 200；body=%s", rec.Code, rec.Body.String())
	}
	var updated api.AdminClassification
	if err := json.Unmarshal(rec.Body.Bytes(), &updated); err != nil {
		t.Fatalf("改名响应不是合法 JSON: %v", err)
	}
	if updated.Label != "新名字" {
		t.Fatalf("label = %q，想要去空白后的「新名字」", updated.Label)
	}
	if updated.Slug != "it-cls-rename-"+tag {
		t.Fatalf("改名后 slug = %q，不能变", updated.Slug)
	}

	var label, slug string
	if err := pool.QueryRow(context.Background(),
		`SELECT label, slug FROM classifications WHERE id = $1`, itemID).Scan(&label, &slug); err != nil {
		t.Fatalf("回读分类失败: %v", err)
	}
	if label != "新名字" || slug != "it-cls-rename-"+tag {
		t.Fatalf("库里 = %q / %q", label, slug)
	}
	var auditCount int
	if err := pool.QueryRow(context.Background(),
		`SELECT count(*) FROM audit_log WHERE entity_type = 'classification' AND entity_id = $1 AND action = 'update'`,
		itemID).Scan(&auditCount); err != nil || auditCount < 1 {
		t.Fatalf("改名审计 = %d err=%v，想要 ≥1", auditCount, err)
	}

	if rec := classAdminCall(t, h, http.MethodPatch, "/api/v1/admin/classifications/"+itoa(int(itemID)), adminSID,
		`{"label":"   "}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("空名字 = %d，想要 400；body=%s", rec.Code, rec.Body.String())
	}
	if rec := classAdminCall(t, h, http.MethodPatch, "/api/v1/admin/classifications/9223372036854775807", adminSID,
		`{"label":"不存在"}`); rec.Code != http.StatusNotFound {
		t.Fatalf("改名不存在 = %d，想要 404；body=%s", rec.Code, rec.Body.String())
	}

	// 退役只改状态，行还在。
	rec = classAdminCall(t, h, http.MethodPost, "/api/v1/admin/classifications/"+itoa(int(itemID))+"/retire", adminSID, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("退役 = %d，想要 200；body=%s", rec.Code, rec.Body.String())
	}
	var retired api.AdminClassification
	if err := json.Unmarshal(rec.Body.Bytes(), &retired); err != nil {
		t.Fatalf("退役响应不是合法 JSON: %v", err)
	}
	if retired.Status != "deprecated" {
		t.Fatalf("退役 status = %q，想要 deprecated", retired.Status)
	}
	var rows int
	if err := pool.QueryRow(context.Background(),
		`SELECT count(*) FROM classifications WHERE id = $1`, itemID).Scan(&rows); err != nil || rows != 1 {
		t.Fatalf("退役后行数 = %d err=%v，想要 1（不删行）", rows, err)
	}
	if rec := classAdminCall(t, h, http.MethodPost, "/api/v1/admin/classifications/"+itoa(int(itemID))+"/retire", adminSID, ""); rec.Code != http.StatusConflict {
		t.Fatalf("重复退役 = %d，想要 409；body=%s", rec.Code, rec.Body.String())
	}

	// 有子项时不能退役。
	parentID := mkClassID(t, pool, "genre", "it-cls-retire-parent-"+tag, "父级", nil)
	mkClassID(t, pool, "genre", "it-cls-retire-child-"+tag, "子级", &parentID)
	if rec := classAdminCall(t, h, http.MethodPost, "/api/v1/admin/classifications/"+itoa(int(parentID))+"/retire", adminSID, ""); rec.Code != http.StatusConflict {
		t.Fatalf("退役有子项的分类 = %d，想要 409；body=%s", rec.Code, rec.Body.String())
	}
}

func TestIntegrationAdminClassificationMerge(t *testing.T) {
	h, idSvc, pool := newSortHandler(t)
	h.WithPool(pool)
	adminSID := mkAdmin(t, pool, idSvc, "cls-merge")
	tag := uniq()

	sourceID := mkClassID(t, pool, "genre", "it-cls-src-"+tag, "源", nil)
	targetID := mkClassID(t, pool, "genre", "it-cls-dst-"+tag, "目标", nil)
	demoSlug := "it-cls-merge-demo-" + tag
	mkPlainPublished(t, pool, demoSlug)
	if _, err := pool.Exec(context.Background(), `
		INSERT INTO demo_classifications (demo_id, dimension, classification_id)
		SELECT id, 'genre', $1 FROM demos WHERE slug = $2`, sourceID, demoSlug); err != nil {
		t.Fatalf("挂分类失败: %v", err)
	}
	// 同一件作品同时挂着源与目标：合并要去重，不能让主键冲突把整次合并打回。
	if _, err := pool.Exec(context.Background(), `
		INSERT INTO demo_classifications (demo_id, dimension, classification_id)
		SELECT id, 'genre', $1 FROM demos WHERE slug = $2`, targetID, demoSlug); err != nil {
		t.Fatalf("挂目标分类失败: %v", err)
	}

	rec := classAdminCall(t, h, http.MethodPost, "/api/v1/admin/classifications/"+itoa(int(sourceID))+"/merge", adminSID,
		`{"targetId":`+itoa(int(targetID))+`}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("合并 = %d，想要 200；body=%s", rec.Code, rec.Body.String())
	}
	var merged api.AdminClassification
	if err := json.Unmarshal(rec.Body.Bytes(), &merged); err != nil {
		t.Fatalf("合并响应不是合法 JSON: %v", err)
	}
	if merged.Status != "deprecated" || merged.MergedIntoId == nil || *merged.MergedIntoId != targetID {
		t.Fatalf("合并后的源 = %+v", merged)
	}
	if merged.DemoCount != 0 {
		t.Fatalf("合并后源 demoCount = %d，想要 0（引用已搬走）", merged.DemoCount)
	}

	var sourceRows, refs int
	if err := pool.QueryRow(context.Background(),
		`SELECT count(*) FROM classifications WHERE id = $1`, sourceID).Scan(&sourceRows); err != nil || sourceRows != 1 {
		t.Fatalf("合并后源行数 = %d err=%v，想要 1（不删行）", sourceRows, err)
	}
	if err := pool.QueryRow(context.Background(), `
		SELECT count(*) FROM demo_classifications dc
		JOIN demos d ON d.id = dc.demo_id
		WHERE d.slug = $1 AND dc.classification_id = $2`, demoSlug, targetID).Scan(&refs); err != nil || refs != 1 {
		t.Fatalf("合并后指向目标的引用 = %d err=%v，想要 1", refs, err)
	}
	var auditCount int
	if err := pool.QueryRow(context.Background(),
		`SELECT count(*) FROM audit_log WHERE entity_type = 'classification' AND entity_id = $1 AND action = 'merge'`,
		sourceID).Scan(&auditCount); err != nil || auditCount < 1 {
		t.Fatalf("合并审计 = %d err=%v，想要 ≥1", auditCount, err)
	}

	// 再次合并已退役的源：409。
	if rec := classAdminCall(t, h, http.MethodPost, "/api/v1/admin/classifications/"+itoa(int(sourceID))+"/merge", adminSID,
		`{"targetId":`+itoa(int(targetID))+`}`); rec.Code != http.StatusConflict {
		t.Fatalf("重复合并 = %d，想要 409；body=%s", rec.Code, rec.Body.String())
	}

	// 自合并 / 不同维度 / 源有子项 / 目标不存在。
	selfSource := mkClassID(t, pool, "genre", "it-cls-self-"+tag, "自合并", nil)
	if rec := classAdminCall(t, h, http.MethodPost, "/api/v1/admin/classifications/"+itoa(int(selfSource))+"/merge", adminSID,
		`{"targetId":`+itoa(int(selfSource))+`}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("自合并 = %d，想要 400；body=%s", rec.Code, rec.Body.String())
	}

	techTarget := mkClassID(t, pool, "technique", "it-cls-tech-"+tag, "技术目标", nil)
	if rec := classAdminCall(t, h, http.MethodPost, "/api/v1/admin/classifications/"+itoa(int(selfSource))+"/merge", adminSID,
		`{"targetId":`+itoa(int(techTarget))+`}`); rec.Code != http.StatusConflict {
		t.Fatalf("跨维度合并 = %d，想要 409；body=%s", rec.Code, rec.Body.String())
	}

	parentID := mkClassID(t, pool, "genre", "it-cls-merge-parent-"+tag, "有子项", nil)
	mkClassID(t, pool, "genre", "it-cls-merge-child-"+tag, "子项", &parentID)
	if rec := classAdminCall(t, h, http.MethodPost, "/api/v1/admin/classifications/"+itoa(int(parentID))+"/merge", adminSID,
		`{"targetId":`+itoa(int(targetID))+`}`); rec.Code != http.StatusConflict {
		t.Fatalf("合并有子项的分类 = %d，想要 409；body=%s", rec.Code, rec.Body.String())
	}

	if rec := classAdminCall(t, h, http.MethodPost, "/api/v1/admin/classifications/9223372036854775807/merge", adminSID,
		`{"targetId":`+itoa(int(targetID))+`}`); rec.Code != http.StatusNotFound {
		t.Fatalf("合并不存在的源 = %d，想要 404；body=%s", rec.Code, rec.Body.String())
	}
}
