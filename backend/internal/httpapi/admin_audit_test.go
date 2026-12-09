package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
)

// 管理端审计列表（#429 / GOV-017 / GOV-018 / GOV-019）：
//
//  1. 未登录 401、普通用户与 moderator 403、admin 200；
//  2. 对象类型 + 动作 + reason 关键词能筛到目标行；
//  3. actions / entity_types 随响应返回，且 entity_types 带 routeTemplate；
//  4. 查询本身不写审计行（GOV-018），连查十次零新增。

func adminAuditRequest(t *testing.T, h *Handler, sid, query string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, "/api/v1/admin/audit"+query, nil)
	if sid != "" {
		req.AddCookie(&http.Cookie{Name: sessionCookie, Value: sid})
	}
	rec := httptest.NewRecorder()
	NewRouter(h, nil, nil).ServeHTTP(rec, req)
	return rec
}

func TestAdminAuditNotWiredReturns503(t *testing.T) {
	h := New(nil, nil, nil, nil, nil)
	rec := httptest.NewRecorder()
	h.ListAdminAudit(rec, httptest.NewRequest(http.MethodGet, "/api/v1/admin/audit", nil), api.ListAdminAuditParams{})
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("未接线状态码 = %d，想要 503", rec.Code)
	}
}

func TestAuditSnapshotKeepsLargeIntegers(t *testing.T) {
	got := auditSnapshot([]byte(`{"entity_id":9007199254740993,"nested":{"id":9007199254740995}}`))
	if got == nil {
		t.Fatal("大整数快照被吞成 nil")
	}
	number, ok := (*got)["entity_id"].(json.Number)
	if !ok || number.String() != "9007199254740993" {
		t.Fatalf("entity_id = %#v，想要 json.Number(9007199254740993)", (*got)["entity_id"])
	}
	nested, ok := (*got)["nested"].(map[string]interface{})
	if !ok {
		t.Fatalf("nested = %#v，想要对象", (*got)["nested"])
	}
	if number, ok := nested["id"].(json.Number); !ok || number.String() != "9007199254740995" {
		t.Fatalf("nested.id = %#v，想要 json.Number(9007199254740995)", nested["id"])
	}
	if got := auditSnapshot([]byte("null")); got != nil {
		t.Fatalf("null 快照 = %#v，想要 nil", *got)
	}
	if got := auditSnapshot([]byte("{不是 JSON")); got != nil {
		t.Fatalf("坏快照 = %#v，想要 nil", *got)
	}
}

func TestIntegrationAdminAuditPermissionsFiltersAndReadOnly(t *testing.T) {
	h, idSvc, pool := newModelTestHandler(t)
	ctx := context.Background()

	admin, adminSID := registerVerified(t, pool, idSvc, identity.RegisterInput{
		Email: "it-audit-admin@example.com", Password: "correct-horse-battery",
		Username: "it-audit-admin", DisplayName: "审计管理员",
	})
	moderator, moderatorSID := registerVerified(t, pool, idSvc, identity.RegisterInput{
		Email: "it-audit-mod@example.com", Password: "correct-horse-battery",
		Username: "it-audit-mod", DisplayName: "审核员",
	})
	user, userSID := registerVerified(t, pool, idSvc, identity.RegisterInput{
		Email: "it-audit-user@example.com", Password: "correct-horse-battery",
		Username: "it-audit-user", DisplayName: "普通用户",
	})
	for _, account := range []identity.Account{admin, moderator, user} {
		account := account
		t.Cleanup(func() { cleanupAuthor(t, pool, account.Sub) })
	}
	for sub, role := range map[string]string{admin.Sub: "admin", moderator.Sub: "moderator"} {
		if _, err := pool.Exec(ctx, `UPDATE accounts SET role=$1 WHERE sub=$2`, role, sub); err != nil {
			t.Fatalf("设置角色 %s 失败: %v", role, err)
		}
	}

	reason := fmt.Sprintf("审计筛选-%d", 4290001)
	requestID := "it-admin-audit-429"
	entityID := int64(987654321)
	batchID := "11111111-1111-4111-8111-111111111111"
	var demoAuditID int64
	if err := pool.QueryRow(ctx, `
INSERT INTO audit_log
  (actor_type, actor_id, actor_role, action, entity_type, entity_id,
   before, after, reason, batch_id, request_id)
VALUES ('user', $1, 'admin', 'status_set', 'demo', $2,
        '{"lifecycle_state":"pending"}'::jsonb, '{"lifecycle_state":"published"}'::jsonb,
        $3, $4, $5)
RETURNING id`, admin.ID, entityID, reason, batchID, requestID,
	).Scan(&demoAuditID); err != nil {
		t.Fatalf("插入作品审计失败: %v", err)
	}
	var proposalAuditID int64
	if err := pool.QueryRow(ctx, `
INSERT INTO audit_log
  (actor_type, actor_role, action, entity_type, entity_id, before, after, reason, request_id)
VALUES ('system', 'system', 'create', 'proposal', $1, NULL, '{"status":"pending"}'::jsonb,
        $2, $3)
RETURNING id`, entityID+1, reason+"-系统", requestID,
	).Scan(&proposalAuditID); err != nil {
		t.Fatalf("插入系统审计失败: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM audit_log WHERE request_id=$1`, requestID)
	})

	// reason 里带 `%` / `_`：关键词必须按字面子串匹配，不能被当成 LIKE 通配符。
	// 旧写法搜 `100%` 会连只有 "100" 的行一起命中，搜 `batch_job` 会命中 "batchXjob"。
	var percentAuditID, decoyAuditID int64
	if err := pool.QueryRow(ctx, `
INSERT INTO audit_log
  (actor_type, actor_role, action, entity_type, entity_id, after, reason, request_id)
VALUES ('system', 'system', 'create', 'proposal', $1, '{"status":"pending"}'::jsonb, $2, $3)
RETURNING id`, entityID+2, "字面 100% 与 batch_job 都在", requestID,
	).Scan(&percentAuditID); err != nil {
		t.Fatalf("插入含 %% 的审计失败: %v", err)
	}
	if err := pool.QueryRow(ctx, `
INSERT INTO audit_log
  (actor_type, actor_role, action, entity_type, entity_id, after, reason, request_id)
VALUES ('system', 'system', 'create', 'proposal', $1, '{"status":"pending"}'::jsonb, $2, $3)
RETURNING id`, entityID+3, "干扰 100 与 batchXjob 都在", requestID,
	).Scan(&decoyAuditID); err != nil {
		t.Fatalf("插入干扰审计失败: %v", err)
	}

	// 未登录 401；普通用户与 moderator 403；admin 200。
	if rec := adminAuditRequest(t, h, "", ""); rec.Code != http.StatusUnauthorized {
		t.Fatalf("未登录 = %d，想要 401（body=%s）", rec.Code, rec.Body.String())
	}
	if rec := adminAuditRequest(t, h, userSID, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("普通用户 = %d，想要 403（body=%s）", rec.Code, rec.Body.String())
	}
	if rec := adminAuditRequest(t, h, moderatorSID, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("moderator = %d，想要 403（body=%s）", rec.Code, rec.Body.String())
	}

	// 对象类型 + 动作 + reason 关键词：只应筛到作品那条；同一批的 proposal 行被 reason 排除。
	query := "?entityType=demo&action=status_set&reason=" + url.QueryEscape(reason)
	rec := adminAuditRequest(t, h, adminSID, query)
	if rec.Code != http.StatusOK {
		t.Fatalf("admin 列表 = %d（body=%s）", rec.Code, rec.Body.String())
	}
	var list api.AuditLogList
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatalf("列表不是合法 JSON: %v", err)
	}
	if len(list.Items) != 1 || list.Items[0].Id != demoAuditID {
		t.Fatalf("筛选结果 = %+v，想要只有审计行 %d", list.Items, demoAuditID)
	}
	item := list.Items[0]
	if item.ActorId == nil || *item.ActorId != admin.ID || item.ActorName != "审计管理员" {
		t.Fatalf("操作者字段 = %+v，想要 accounts.id=%d / 审计管理员", item, admin.ID)
	}
	if item.BatchId == nil || item.BatchId.String() != batchID {
		t.Fatalf("batchId = %v，想要 %s", item.BatchId, batchID)
	}
	if item.Before == nil || (*item.Before)["lifecycle_state"] != "pending" {
		t.Fatalf("before 快照 = %+v，想要 pending", item.Before)
	}
	if item.After == nil || (*item.After)["lifecycle_state"] != "published" {
		t.Fatalf("after 快照 = %+v，想要 published", item.After)
	}

	// 目录随响应返回：下拉不写死。entity_types 带 routeTemplate，proposal 可拼深链。
	var hasStatusSet, hasProposal bool
	for _, action := range list.Actions {
		if action.Key == "status_set" && action.Description != "" && action.IsActive {
			hasStatusSet = true
		}
	}
	for _, entity := range list.EntityTypes {
		if entity.Key == "proposal" && entity.RouteTemplate != nil &&
			*entity.RouteTemplate == "/admin/proposals/{id}" {
			hasProposal = true
		}
	}
	if !hasStatusSet || !hasProposal {
		t.Fatalf("目录不完整：actions=%+v entityTypes=%+v", list.Actions, list.EntityTypes)
	}

	// entityId 是独立筛选：命中的是系统行，证明对象 id 过滤生效。
	rec = adminAuditRequest(t, h, adminSID, fmt.Sprintf("?entityId=%d", entityID+1))
	if rec.Code != http.StatusOK {
		t.Fatalf("entityId 列表 = %d（body=%s）", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatalf("entityId 列表不是合法 JSON: %v", err)
	}
	if len(list.Items) != 1 || list.Items[0].Id != proposalAuditID || list.Items[0].ActorType != api.AuditLogItemActorTypeSystem {
		t.Fatalf("entityId 筛选结果 = %+v，想要系统审计行 %d", list.Items, proposalAuditID)
	}
	if list.Items[0].ActorId != nil || list.Items[0].ActorName != "" {
		t.Fatalf("系统行操作者 = %+v，想要 actorId=null / 空名", list.Items[0])
	}

	// reason 是字面子串：`%` / `_` 不许当通配符（旧 ILIKE 写法两处都会多命中干扰行）。
	for _, tc := range []struct {
		keyword string
		wantID  int64
	}{
		{"100%", percentAuditID},
		{"batch_job", percentAuditID},
		{"BATCH_JOB", percentAuditID}, // 大小写不敏感仍要成立
	} {
		rec := adminAuditRequest(t, h, adminSID, "?pageSize=100&reason="+url.QueryEscape(tc.keyword))
		if rec.Code != http.StatusOK {
			t.Fatalf("reason=%q = %d（body=%s）", tc.keyword, rec.Code, rec.Body.String())
		}
		var filtered api.AuditLogList
		if err := json.Unmarshal(rec.Body.Bytes(), &filtered); err != nil {
			t.Fatalf("reason=%q 不是合法 JSON: %v", tc.keyword, err)
		}
		if len(filtered.Items) != 1 || filtered.Items[0].Id != tc.wantID || filtered.Total != 1 {
			t.Fatalf("reason=%q 命中 items=%+v total=%d，想要只有 %d（干扰行 %d 不该进来）",
				tc.keyword, filtered.Items, filtered.Total, tc.wantID, decoyAuditID)
		}
	}
	// 去掉 `%` 后 "100" 才是真子串：两行都该命中，证明上面不是把关键词整段丢掉。
	rec = adminAuditRequest(t, h, adminSID, "?pageSize=100&reason=100")
	if rec.Code != http.StatusOK {
		t.Fatalf("reason=100 = %d（body=%s）", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatalf("reason=100 不是合法 JSON: %v", err)
	}
	if list.Total != 2 || len(list.Items) != 2 {
		t.Fatalf("reason=100 命中 total=%d items=%d，想要 2 行", list.Total, len(list.Items))
	}

	// 分页：pageSize=1 时 total 仍是全部命中数。
	rec = adminAuditRequest(t, h, adminSID, "?reason="+url.QueryEscape(reason)+"&pageSize=1&page=1")
	if rec.Code != http.StatusOK {
		t.Fatalf("分页列表 = %d（body=%s）", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatalf("分页列表不是合法 JSON: %v", err)
	}
	if len(list.Items) != 1 || list.Total < 2 || list.Page != 1 || list.PageSize != 1 {
		t.Fatalf("分页结果 = items=%d total=%d page=%d pageSize=%d", len(list.Items), list.Total, list.Page, list.PageSize)
	}

	// 非法参数：page=0、对象 id 非正、from > to 都是 400，不冒充空列表；
	// 大页码在这里也必须是 400 —— 否则 offset 溢出 int32，PG 报错后变成 503。
	for _, bad := range []string{
		"?page=0",
		"?page=100000000",
		"?pageSize=0",
		"?pageSize=101",
		"?entityId=0",
		"?batchId=not-a-uuid",
		"?from=2026-12-02T00:00:00Z&to=2026-12-01T00:00:00Z",
	} {
		if rec := adminAuditRequest(t, h, adminSID, bad); rec.Code != http.StatusBadRequest {
			t.Fatalf("%s = %d，想要 400（body=%s）", bad, rec.Code, rec.Body.String())
		}
	}

	// GOV-018：连查十次，审计行数零新增。
	var before int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM audit_log`).Scan(&before); err != nil {
		t.Fatalf("数审计行失败: %v", err)
	}
	for i := 0; i < 10; i++ {
		if rec := adminAuditRequest(t, h, adminSID, "?pageSize=10"); rec.Code != http.StatusOK {
			t.Fatalf("第 %d 次查询 = %d（body=%s）", i+1, rec.Code, rec.Body.String())
		}
	}
	var after int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM audit_log`).Scan(&after); err != nil {
		t.Fatalf("数审计行失败: %v", err)
	}
	if after != before {
		t.Fatalf("查询审计写入了新行：before=%d after=%d", before, after)
	}

}
