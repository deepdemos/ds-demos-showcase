package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
)

// 合并 / 撤销合并（#598 / 模型域 §4.4）。
//
// 这组用例钉的是「合并」在这条写路径上到底承诺了什么：
//
//  1. 合并 = 源模型「已退役 + 有归宿」，**上游认领改指归宿**，作品声明一行不动；
//  2. 各种拒绝（自己、不存在、已退役的源 / 归宿、成环、超 20 层、悬空）都不留半截；
//  3. 撤销合并按审计快照恢复原状态与认领，没有审计就拒绝（不猜）；
//  4. 合并与撤销各写一条审计，动作复用注册表既有值（merge / unmerge）。
//
// 为什么要搬认领、不搬声明：前者是唯一键问题（源模型一直占着三元组，归宿永远认领
// 不了同一条上游条目），后者是可逆性问题（搬走之后再撤销，搬回来的不是原来那一份）。

// newMergeTestHandler 与确认同一套组装：合并是多语句事务（锁两行 / 搬认领 / 改指针 /
// 写审计），handler 走 h.pool。
func newMergeTestHandler(t *testing.T) (*Handler, *identity.Service, *pgxpool.Pool) {
	t.Helper()
	h, idSvc, pool := newModelTestHandler(t)
	h.WithPool(pool)
	return h, idSvc, pool
}

// modelIDBySlug 取一条模型的 id：端点的路径参数是公开地址（slug），而库里按 id 断言。
func modelIDBySlug(t *testing.T, pool *pgxpool.Pool, slug string) int64 {
	t.Helper()
	var id int64
	if err := pool.QueryRow(context.Background(),
		`SELECT id FROM models WHERE slug = $1`, slug).Scan(&id); err != nil {
		t.Fatalf("取模型 id 失败（%s）: %v", slug, err)
	}
	return id
}

// cleanupModelAuditsBySlug 删掉这条模型的审计行。
//
// 必须注册在 insertModel 之后：t.Cleanup 是后进先出，模型的删除排在审计删除之后执行，
// 否则 `entity_id IN (SELECT … FROM models …)` 那时已经查不到行了，审计会留下来毒化下一轮。
func cleanupModelAuditsBySlug(t *testing.T, pool *pgxpool.Pool, slug string) {
	t.Helper()
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `
DELETE FROM audit_log
 WHERE entity_type = 'model'
   AND entity_id IN (SELECT id FROM models WHERE slug = $1)`, slug)
	})
}

// postModelMerge 走真路由发一次合并（路径参数与 JSON 绑定都过生成的路由表）。
func postModelMerge(t *testing.T, h *Handler, sid, sourceSlug, targetSlug string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost,
		"/api/v1/admin/models/"+sourceSlug+"/merge",
		strings.NewReader(`{"targetSlug":`+strconv.Quote(targetSlug)+`}`))
	req.Header.Set("Content-Type", "application/json")
	if sid != "" {
		req.AddCookie(&http.Cookie{Name: sessionCookie, Value: sid})
	}
	rec := httptest.NewRecorder()
	NewRouter(h, nil, nil).ServeHTTP(rec, req)
	return rec
}

// postModelUnmerge 走真路由发一次撤销合并（这个动作没有请求体）。
func postModelUnmerge(t *testing.T, h *Handler, sid, slug string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost,
		"/api/v1/admin/models/"+slug+"/unmerge", nil)
	if sid != "" {
		req.AddCookie(&http.Cookie{Name: sessionCookie, Value: sid})
	}
	rec := httptest.NewRecorder()
	NewRouter(h, nil, nil).ServeHTTP(rec, req)
	return rec
}

// modelMergeState 读一行模型的合并状态（status + 归宿 id，0 表示没有归宿）。
func modelMergeState(t *testing.T, pool *pgxpool.Pool, id int64) (string, int64) {
	t.Helper()
	var status string
	var merged int64
	if err := pool.QueryRow(context.Background(),
		`SELECT status, COALESCE(merged_into_id, 0)::bigint FROM models WHERE id = $1`, id).
		Scan(&status, &merged); err != nil {
		t.Fatalf("读模型 %d 的合并状态失败: %v", id, err)
	}
	return status, merged
}

// insertOffering 造一条上游认领行，返回它的 id（合并要搬走的东西）。
//
// 直接写 `model_offerings` 而不是走确认 / 导入：本组用例只关心「合并把已有的认领搬到
// 归宿」，认领本身怎么来的（确认、提案批准、导入）是别的票的验收面。
func insertOffering(t *testing.T, pool *pgxpool.Pool, modelID int64, authority, providerID, externalID string) int64 {
	t.Helper()
	var id int64
	if err := pool.QueryRow(context.Background(),
		`INSERT INTO model_offerings (model_id, authority, provider_id, external_id)
		 VALUES ($1, $2, $3, $4) RETURNING id`,
		modelID, authority, providerID, externalID).Scan(&id); err != nil {
		t.Fatalf("造认领行失败: %v", err)
	}
	return id
}

// offeringOwner 读一条认领行现在挂在哪个模型上。
func offeringOwner(t *testing.T, pool *pgxpool.Pool, offeringID int64) int64 {
	t.Helper()
	var owner int64
	if err := pool.QueryRow(context.Background(),
		`SELECT model_id FROM model_offerings WHERE id = $1`, offeringID).Scan(&owner); err != nil {
		t.Fatalf("读认领行 %d 的归属失败: %v", offeringID, err)
	}
	return owner
}

// TestIntegrationMergeModelMovesOfferingAndKeepsDeclarations 是这张票的头号验收。
//
// 一次合并要同时成立四件事：
//
//   - 源模型 `deprecated` + 有归宿（不是「已下架」——那个词留给「退役且无归宿」）；
//   - 上游认领改指归宿（否则归宿永远认领不了同一条上游条目）；
//   - 作品声明**一行不动**（`demo_revision_models` 里仍是源模型），展示靠读侧解析；
//   - 旧链接仍打得开，并且响应里说得出「合并到哪」。
func TestIntegrationMergeModelMovesOfferingAndKeepsDeclarations(t *testing.T) {
	h, idSvc, pool := newMergeTestHandler(t)
	ctx := context.Background()
	sid := mkAdmin(t, pool, idSvc, "mrgmove")

	tag := uniq()
	sourceSlug := "it-mrg-src-" + tag
	targetSlug := "it-mrg-dst-" + tag
	insertModel(t, pool, targetSlug, "IT 合并归宿 "+tag, "active")
	insertModel(t, pool, sourceSlug, "IT 合并源 "+tag, "candidate")
	cleanupModelAuditsBySlug(t, pool, sourceSlug)
	cleanupModelAuditsBySlug(t, pool, targetSlug)
	srcID := modelIDBySlug(t, pool, sourceSlug)
	dstID := modelIDBySlug(t, pool, targetSlug)

	offeringID := insertOffering(t, pool, srcID, "models.dev", "it-mrg-prov-"+tag, "it-mrg-ext-"+tag)

	// 别名：合并**不搬**（别名解析会走到归宿）。留一条钉住这件事。
	alias := "IT-MRG-Alias-" + tag
	if _, err := pool.Exec(ctx,
		`INSERT INTO model_aliases (alias, model_id) VALUES ($1, $2)`, alias, srcID); err != nil {
		t.Fatalf("造别名失败: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM model_aliases WHERE alias = $1`, alias)
	})

	// 作品声明：作者投稿时就声明了源模型，且已发布（读侧解析要在真实读路径上验证）。
	author, authorSID := registerVerified(t, pool, idSvc, registerInputFor(t, "合并用例作者"))
	t.Cleanup(func() { cleanupAuthor(t, pool, author.Sub) })
	demoSlug := publishDemoWithModel(t, h, authorSID, "声明了待合并模型的作品 "+tag, sourceSlug)
	publishNow(t, pool, demoSlug)

	rec := postModelMerge(t, h, sid, sourceSlug, targetSlug)
	if rec.Code != http.StatusOK {
		t.Fatalf("合并 = %d，想要 200；响应体：%s", rec.Code, rec.Body.String())
	}
	var merged api.Model
	if err := json.Unmarshal(rec.Body.Bytes(), &merged); err != nil {
		t.Fatalf("合并响应不是合法 JSON: %v", err)
	}
	if merged.Status != api.ModelStatusDeprecated {
		t.Fatalf("响应里的状态 = %q，想要 deprecated", merged.Status)
	}
	if merged.MergedIntoSlug != targetSlug {
		t.Fatalf("响应里的 mergedIntoSlug = %q，想要 %q", merged.MergedIntoSlug, targetSlug)
	}

	// 库里的两列必须一起变：只变 status 会让这条模型同时像「已合并」与「已下架」。
	if status, into := modelMergeState(t, pool, srcID); status != "deprecated" || into != dstID {
		t.Fatalf("库里 = (%s, %d)，想要 (deprecated, %d)", status, into, dstID)
	}
	// 归宿自己不受影响。
	if status, into := modelMergeState(t, pool, dstID); status != "active" || into != 0 {
		t.Fatalf("归宿被改动了：(%s, %d)，想要 (active, 0)", status, into)
	}

	// 认领搬到归宿。
	if owner := offeringOwner(t, pool, offeringID); owner != dstID {
		t.Fatalf("认领行仍在模型 %d 上，想要搬到归宿 %d", owner, dstID)
	}

	// 作品声明不搬：`demo_revision_models` 里仍是源模型。
	var declared int64
	if err := pool.QueryRow(ctx,
		`SELECT count(*) FROM demo_revision_models rm
		   JOIN demo_revisions r ON r.id = rm.revision_id
		   JOIN demos d ON d.id = r.demo_id
		  WHERE d.slug = $1 AND rm.model_id = $2`, demoSlug, srcID).Scan(&declared); err != nil {
		t.Fatalf("读作品声明失败: %v", err)
	}
	if declared != 1 {
		t.Fatalf("作品声明被搬走了：声明源模型的行数 = %d，想要 1", declared)
	}

	// 旧链接仍可打开，并且说得出去向（AC「旧链接仍可打开并提示去向」的服务端一半）。
	rec = getWithSession(t, h, "/api/v1/models/"+sourceSlug, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("旧链接 = %d，想要 200（合并不是 404）；响应体：%s", rec.Code, rec.Body.String())
	}
	var profile api.ModelProfile
	if err := json.Unmarshal(rec.Body.Bytes(), &profile); err != nil {
		t.Fatalf("解析模型页失败: %v", err)
	}
	if profile.Model.MergedIntoSlug != targetSlug {
		t.Fatalf("模型页的 mergedIntoSlug = %q，想要 %q", profile.Model.MergedIntoSlug, targetSlug)
	}

	// 读侧解析：作品详情里那条声明仍在源模型上，但归宿已经给出来了。
	rec = getWithSession(t, h, "/api/v1/demos/"+demoSlug, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("作品详情 = %d，想要 200；响应体：%s", rec.Code, rec.Body.String())
	}
	var detail struct {
		Models []struct {
			Slug           string `json:"slug"`
			MergedIntoSlug string `json:"mergedIntoSlug"`
		} `json:"models"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &detail); err != nil {
		t.Fatalf("解析作品详情失败: %v", err)
	}
	if len(detail.Models) != 1 || detail.Models[0].Slug != sourceSlug {
		t.Fatalf("作品声明的模型 = %+v，想要仍是 %s（声明不搬）", detail.Models, sourceSlug)
	}
	if detail.Models[0].MergedIntoSlug != targetSlug {
		t.Fatalf("作品详情里这条的归宿 = %q，想要 %q", detail.Models[0].MergedIntoSlug, targetSlug)
	}

	// 别名不搬：仍在源模型上（解析会沿指针走到归宿，搬走等于改规则）。
	var aliasModel int64
	if err := pool.QueryRow(ctx, `SELECT model_id FROM model_aliases WHERE alias = $1`, alias).
		Scan(&aliasModel); err != nil {
		t.Fatalf("别名被删掉了: %v", err)
	}
	if aliasModel != srcID {
		t.Fatalf("别名被搬到模型 %d，想要留在 %d（别名不搬）", aliasModel, srcID)
	}

	// 审计：动作 merge、实体 model；before 记原状态（撤销靠它），after 记归宿与搬走的行 id。
	var action, beforeStatus, afterTarget string
	var moved int
	if err := pool.QueryRow(ctx, `
SELECT action,
       COALESCE(before->>'status', ''),
       COALESCE(after->>'merged_into_id', ''),
       COALESCE(jsonb_array_length(after->'offerings_moved'), 0)
FROM audit_log
WHERE entity_type = 'model' AND entity_id = $1 AND action = 'merge'`, srcID).
		Scan(&action, &beforeStatus, &afterTarget, &moved); err != nil {
		t.Fatalf("合并没有写审计: %v", err)
	}
	if beforeStatus != "candidate" {
		t.Fatalf("审计 before.status = %q，想要 candidate（撤销要按它恢复）", beforeStatus)
	}
	if afterTarget != strconv.FormatInt(dstID, 10) {
		t.Fatalf("审计 after.merged_into_id = %q，想要 %d", afterTarget, dstID)
	}
	if moved != 1 {
		t.Fatalf("审计 after.offerings_moved 记了 %d 条，想要 1（撤销按它回搬）", moved)
	}
}
