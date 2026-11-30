package httpapi

// 下架 / 重新上架（#599 / 模型域 §4.7.8）。
//
// 这组用例钉的是「删除在这个域里到底承诺了什么」：
//
//  1. 下架 = 置 deprecated 且**没有归宿**——不做物理删除，行还在、slug 自然还占着；
//  2. 下架之后：公开目录（?status=active）看不到、投稿声明会 400 并点名，
//     但管理端列表仍看得到、旧链接仍能打开（「明确告知已下架」是前端的读法）；
//  3. 重新上架 = 置回 active（候选恢复后也是 active），只接受「已下架」；
//  4. 两条动作各写一条 status_set 审计，下架原因落 reason 列；
//  5. 两条动作都要求 model.govern。

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
)

// newGovernTestHandler 与确认 / 合并同一套组装：下架 / 上架是多语句事务（锁行 → 条件写 →
// 审计 → 回读），handler 走 h.pool。
func newGovernTestHandler(t *testing.T) (*Handler, *identity.Service, *pgxpool.Pool) {
	t.Helper()
	h, idSvc, pool := newModelTestHandler(t)
	h.WithPool(pool)
	return h, idSvc, pool
}

// modelGovernPath 拼一个治理动作的地址（管理端动作按公开地址寻址，与确认 / 合并同一口径）。
func modelGovernPath(slug, action string) string {
	return "/api/v1/admin/models/" + slug + "/" + action
}

// postModelDelist 走真路由下一次架。body 原样传，便于钉住「原因必填」的几种形状。
func postModelDelist(t *testing.T, h *Handler, sid, slug, body string) *httptest.ResponseRecorder {
	t.Helper()
	return postJSONWithSession(t, h, modelGovernPath(slug, "delist"), sid, body)
}

// delistReason 把原因包成契约里的请求体。
func delistReason(reason string) string {
	raw, err := json.Marshal(map[string]string{"reason": reason})
	if err != nil {
		panic(err)
	}
	return string(raw)
}

// postModelRestore 走真路由做一次重新上架（没有请求体）。
func postModelRestore(t *testing.T, h *Handler, sid, slug string) *httptest.ResponseRecorder {
	t.Helper()
	return postJSONWithSession(t, h, modelGovernPath(slug, "restore"), sid, "")
}

// governAuditRow 是一条模型的审计行（只取用例要判的几列）。
type governAuditRow struct {
	Action string
	Before string
	After  string
	Reason string
}

// modelGovernAudits 读一条模型的审计行，按写入顺序。
func modelGovernAudits(t *testing.T, pool *pgxpool.Pool, id int64) []governAuditRow {
	t.Helper()
	rows, err := pool.Query(context.Background(), `
SELECT action,
       COALESCE(before->>'status', ''),
       COALESCE(after->>'status', ''),
       reason
FROM audit_log
WHERE entity_type = 'model' AND entity_id = $1
ORDER BY id`, id)
	if err != nil {
		t.Fatalf("读审计失败: %v", err)
	}
	defer rows.Close()
	out := []governAuditRow{}
	for rows.Next() {
		var row governAuditRow
		if err := rows.Scan(&row.Action, &row.Before, &row.After, &row.Reason); err != nil {
			t.Fatalf("扫审计失败: %v", err)
		}
		out = append(out, row)
	}
	return out
}

// modelRowOf 读一条模型的状态与归宿（用例只判这两列）。
func modelRowOf(t *testing.T, pool *pgxpool.Pool, id int64) (status string, mergedIntoNull bool) {
	t.Helper()
	var merged *int64
	if err := pool.QueryRow(context.Background(),
		`SELECT status, merged_into_id FROM models WHERE id = $1`, id).Scan(&status, &merged); err != nil {
		t.Fatalf("读模型失败: %v", err)
	}
	return status, merged == nil
}

// setMergedInto 把一条模型标成「已合并到另一条」（合并写路径是 #598 的端点，
// 这里直接写库：本票要钉的是「已合并的不能在治理动作里被下架 / 恢复」）。
func setMergedInto(t *testing.T, pool *pgxpool.Pool, from, into int64) {
	t.Helper()
	if _, err := pool.Exec(context.Background(),
		`UPDATE models SET status = 'deprecated', merged_into_id = $2 WHERE id = $1`, from, into); err != nil {
		t.Fatalf("设置合并指针失败: %v", err)
	}
	// 清理必须走在删行之前（models.merged_into_id 没有外键，但留一条悬空指针会毒化别的用例）。
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(),
			`UPDATE models SET merged_into_id = NULL, status = 'active' WHERE id = $1`, from)
	})
}

// catalogSlugs 读公开模型目录（可带 ?status=）里的 slug 集合。
func catalogSlugs(t *testing.T, h *Handler, status string) map[string]bool {
	t.Helper()
	path := "/api/v1/models"
	if status != "" {
		path += "?status=" + status
	}
	rec := getWithSession(t, h, path, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("读公开目录 = %d，想要 200（body=%s）", rec.Code, rec.Body.String())
	}
	var body api.ModelList
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("解析目录失败: %v", err)
	}
	out := make(map[string]bool, len(body.Items))
	for _, item := range body.Items {
		out[item.Slug] = true
	}
	return out
}

// TestIntegrationModelDelist 是这张票的头号验收：下架 = 已退役且没有归宿。
//
// 一次钉住五件事：
//   - 响应与库里的状态都是 deprecated、merged_into_id 为空；
//   - 公开目录（?status=active）看不到它，但**全部状态**的目录与模型页仍能读到它
//     （「不做物理删除」与「旧链接不是 404」这两条的可观察后果）；
//   - 管理端列表仍能看到它（就能重新上架，见下一条用例）；
//   - 审计写了 status_set，原因落在 reason 列。
func TestIntegrationModelDelist(t *testing.T) {
	h, idSvc, pool := newGovernTestHandler(t)
	sid := mkAdmin(t, pool, idSvc, "delist")

	slug := "it-delist-" + uniq()
	insertModel(t, pool, slug, "IT 待下架模型 "+uniq(), "active")
	cleanupModelAuditsBySlug(t, pool, slug)
	id := modelIDBySlug(t, pool, slug)

	const reason = "上游停止维护，且站内没有作品还在用"
	rec := postModelDelist(t, h, sid, slug, delistReason(reason))
	if rec.Code != http.StatusOK {
		t.Fatalf("下架 = %d，想要 200（body=%s）", rec.Code, rec.Body.String())
	}
	var got api.Model
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("下架响应不是合法 JSON: %v", err)
	}
	if got.Slug != slug {
		t.Fatalf("响应里的 slug = %q，想要 %q", got.Slug, slug)
	}
	if got.Status != api.ModelStatusDeprecated {
		t.Fatalf("响应里的状态 = %q，想要 deprecated", got.Status)
	}
	// 「已下架」的判据是「已退役 **且** 没有归宿」：归宿必须为空串，不能被写成 0 或 null。
	if got.MergedIntoSlug != "" {
		t.Fatalf("下架后 mergedIntoSlug = %q，想要空串（下架 = 已退役且没有归宿）", got.MergedIntoSlug)
	}

	status, mergedNull := modelRowOf(t, pool, id)
	if status != "deprecated" {
		t.Fatalf("库里的状态 = %q，想要 deprecated", status)
	}
	if !mergedNull {
		t.Fatalf("库里的 merged_into_id 不是 NULL：已下架与已合并在库层就分不开了")
	}

	// 公开目录（表单与目录页取的就是这一份）里没有它。
	if catalogSlugs(t, h, "active")[slug] {
		t.Fatalf("下架后仍出现在 ?status=active 的公开目录里")
	}
	// 全部状态的目录里仍在：不做物理删除，行还在。
	if !catalogSlugs(t, h, "")[slug] {
		t.Fatalf("下架后被从全部状态的目录里删掉了：这个域不做物理删除")
	}
	// 旧链接仍能打开（200），前端据此给出「已下架」告知而不是 404。
	if page := getWithSession(t, h, "/api/v1/models/"+slug, ""); page.Code != http.StatusOK {
		t.Fatalf("下架后旧链接 = %d，想要 200（要告知已下架，不是当成没有这个模型）", page.Code)
	}
	// 管理端列表仍能看到它——「仍可见」是「可恢复」的前提。
	adminList := getWithSession(t, h, "/api/v1/admin/models", sid)
	if adminList.Code != http.StatusOK {
		t.Fatalf("管理端列表 = %d，想要 200", adminList.Code)
	}
	var adminBody api.AdminModelList
	if err := json.Unmarshal(adminList.Body.Bytes(), &adminBody); err != nil {
		t.Fatalf("解析管理端列表失败: %v", err)
	}
	found := false
	for _, row := range adminBody.Items {
		if row.Model.Slug == slug {
			found = true
			if row.Model.Status != api.ModelStatusDeprecated {
				t.Fatalf("管理端列表里的状态 = %q，想要 deprecated", row.Model.Status)
			}
		}
	}
	if !found {
		t.Fatalf("下架后管理端列表里找不到它：管理端要能看到才能重新上架")
	}

	audits := modelGovernAudits(t, pool, id)
	if len(audits) != 1 {
		t.Fatalf("下架写了 %d 条审计，想要 1 条: %+v", len(audits), audits)
	}
	if audits[0].Action != "status_set" {
		t.Fatalf("审计动作 = %q，想要 status_set（不新增动作键）", audits[0].Action)
	}
	if audits[0].Before != "active" || audits[0].After != "deprecated" {
		t.Fatalf("审计 before/after = %q/%q，想要 active/deprecated", audits[0].Before, audits[0].After)
	}
	if audits[0].Reason != reason {
		t.Fatalf("审计原因 = %q，想要 %q（原因必须落 reason 列）", audits[0].Reason, reason)
	}
}

// TestIntegrationDelistedModelCannotBeDeclared 是访客 / 作者侧的验收：
// 已下架的模型不能再被声明。
//
// 声明是「这一版用了它」，而下架的意思是「本站不再接受新的引用」。投稿与改稿走同一条
// 解析（`ResolveModelRefs`），所以这里钉投稿这一侧就够——但必须**点名**是哪一个，
// 否则作者只看到一句 400 而不知道要去取消哪一个勾选。
func TestIntegrationDelistedModelCannotBeDeclared(t *testing.T) {
	h, idSvc, pool := newGovernTestHandler(t)
	sid := mkAdmin(t, pool, idSvc, "decline")

	slug := "it-declined-" + uniq()
	insertModel(t, pool, slug, "IT 下架声明模型 "+uniq(), "active")
	cleanupModelAuditsBySlug(t, pool, slug)

	author, authorSid := registerVerified(t, pool, idSvc, identity.RegisterInput{
		Email:       "it-declined@example.com",
		Password:    "{{SECRET_j4k2m9pw}}",
		Username:    "it-declined",
		DisplayName: "下架声明作者",
	})
	t.Cleanup(func() { cleanupAuthor(t, pool, author.Sub) })

	// 先确认它在可用状态下是能被声明的（否则下面那条 400 可能是因为别的原因）。
	if rec := submitHTMLWithModels(t, h, authorSid, "下架之前用它", `<!doctype html><p>m</p>`, []string{slug}); rec.Code != http.StatusCreated {
		t.Fatalf("下架之前声明 = %d，想要 201（body=%s）", rec.Code, rec.Body.String())
	}

	if rec := postModelDelist(t, h, sid, slug, delistReason("实验口径作废")); rec.Code != http.StatusOK {
		t.Fatalf("下架 = %d，想要 200（body=%s）", rec.Code, rec.Body.String())
	}

	rec := submitHTMLWithModels(t, h, authorSid, "下架之后还用它", `<!doctype html><p>m</p>`, []string{slug})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("声明已下架模型 = %d，想要 400（body=%s）", rec.Code, rec.Body.String())
	}
	var failure api.Error
	if err := json.Unmarshal(rec.Body.Bytes(), &failure); err != nil {
		t.Fatalf("400 响应不是合法 JSON: %v", err)
	}
	if !strings.Contains(failure.Message, "下架") {
		t.Fatalf("400 文案没有说清是「下架」：%q（作者据这句话决定取消哪个勾选）", failure.Message)
	}
	if !strings.Contains(failure.Message, slug) {
		t.Fatalf("400 文案没有点名 %q：%q", slug, failure.Message)
	}
}

// TestIntegrationModelDelistRejectsMergedAndDelisted 「已退役」这一种状态值有两种情形，
// 下架对两者都不该静默成功：
//
//   - 已合并（有归宿）：那是合并的结果，下架会抹掉归宿指针，恢复要走撤销合并；
//   - 已经下架（无归宿）：重复下架必须是 409，而不是写第二条审计看起来像正常操作。
func TestIntegrationModelDelistRejectsMergedAndDelisted(t *testing.T) {
	h, idSvc, pool := newGovernTestHandler(t)
	sid := mkAdmin(t, pool, idSvc, "delist409")

	// 已合并：源 → 目标。
	targetSlug := "it-delist-target-" + uniq()
	insertModel(t, pool, targetSlug, "IT 合并归宿 "+uniq(), "active")
	targetID := modelIDBySlug(t, pool, targetSlug)
	mergedSlug := "it-delist-merged-" + uniq()
	insertModel(t, pool, mergedSlug, "IT 已合并模型 "+uniq(), "active")
	cleanupModelAuditsBySlug(t, pool, mergedSlug)
	mergedID := modelIDBySlug(t, pool, mergedSlug)
	setMergedInto(t, pool, mergedID, targetID)

	rec := postModelDelist(t, h, sid, mergedSlug, delistReason("想顺手清掉"))
	if rec.Code != http.StatusConflict {
		t.Fatalf("下架已合并的模型 = %d，想要 409（body=%s）", rec.Code, rec.Body.String())
	}
	// 归宿用 existingSlug 带出去，别让人从文案里抠 slug：界面据此给一个能点过去的链接
	// （与合并那条 409 同一个字段、同一个语义）。
	if parsed := decodeAPIError(t, rec.Body.Bytes()); parsed.ExistingSlug == nil || *parsed.ExistingSlug != targetSlug {
		t.Fatalf("409 的 existingSlug = %v，想要 %q", parsed.ExistingSlug, targetSlug)
	}
	status, mergedNull := modelRowOf(t, pool, mergedID)
	if status != "deprecated" || mergedNull {
		t.Fatalf("被拒之后状态/归宿 = %q/%v，想要 deprecated/有归宿（不动它）", status, mergedNull)
	}
	if ids := modelGovernAudits(t, pool, mergedID); len(ids) != 0 {
		t.Fatalf("被拒的下架写了 %d 条审计，想要 0", len(ids))
	}

	// 已经下架：重复下架是 409。
	goneSlug := "it-delist-gone-" + uniq()
	insertModel(t, pool, goneSlug, "IT 已下架模型 "+uniq(), "deprecated")
	cleanupModelAuditsBySlug(t, pool, goneSlug)
	goneID := modelIDBySlug(t, pool, goneSlug)

	rec = postModelDelist(t, h, sid, goneSlug, delistReason("再下一次"))
	if rec.Code != http.StatusConflict {
		t.Fatalf("重复下架 = %d，想要 409（body=%s）", rec.Code, rec.Body.String())
	}
	if ids := modelGovernAudits(t, pool, goneID); len(ids) != 0 {
		t.Fatalf("重复下架写了 %d 条审计，想要 0", len(ids))
	}

	// 不存在的模型：404，而不是 409 或 500。
	if rec := postModelDelist(t, h, sid, "it-no-such-model", delistReason("没有这条")); rec.Code != http.StatusNotFound {
		t.Fatalf("不存在的模型下架 = %d，想要 404（body=%s）", rec.Code, rec.Body.String())
	}
}

// TestIntegrationModelDelistValidatesReason 原因必填、上限 500 字。
//
// 空理由等于下架得不明不白——而这条动作是「驳回候选」的落地形式，理由必须留下来。
// 超长一律 400 而不是截断：截断会让留痕与实际说的话不一致。
func TestIntegrationModelDelistValidatesReason(t *testing.T) {
	h, idSvc, pool := newGovernTestHandler(t)
	sid := mkAdmin(t, pool, idSvc, "delist400")

	slug := "it-delist-reason-" + uniq()
	insertModel(t, pool, slug, "IT 原因校验 "+uniq(), "active")
	cleanupModelAuditsBySlug(t, pool, slug)
	id := modelIDBySlug(t, pool, slug)

	for name, body := range map[string]string{
		"缺字段":      `{}`,
		"空串":       delistReason(""),
		"只有空白":     delistReason("   	 "),
		"超过 500 字": delistReason(strings.Repeat("长", 501)),
	} {
		rec := postModelDelist(t, h, sid, slug, body)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("%s 的下架 = %d，想要 400（body=%s）", name, rec.Code, rec.Body.String())
		}
	}
	// 被拒的请求不能留下任何痕迹。
	if status, _ := modelRowOf(t, pool, id); status != "active" {
		t.Fatalf("校验失败之后状态 = %q，想要仍为 active", status)
	}
	if ids := modelGovernAudits(t, pool, id); len(ids) != 0 {
		t.Fatalf("校验失败写了 %d 条审计，想要 0", len(ids))
	}

	// 边界：正好 500 字是合法的（库里的 CHECK 也是 500）。
	rec := postModelDelist(t, h, sid, slug, delistReason(strings.Repeat("长", 500)))
	if rec.Code != http.StatusOK {
		t.Fatalf("500 字原因的下架 = %d，想要 200（body=%s）", rec.Code, rec.Body.String())
	}
}

// TestIntegrationModelRestore 重新上架：只从「已下架」回到 active。
//
// 恢复之后它重新进公开目录、重新能被声明——不需要第二个动作；审计两条
// （下架一条带原因、恢复一条不带）。
func TestIntegrationModelRestore(t *testing.T) {
	h, idSvc, pool := newGovernTestHandler(t)
	sid := mkAdmin(t, pool, idSvc, "restore")

	author, authorSid := registerVerified(t, pool, idSvc, identity.RegisterInput{
		Email:       "it-restore@example.com",
		Password:    "{{SECRET_h7n3v5qa}}",
		Username:    "it-restore",
		DisplayName: "恢复作者",
	})
	t.Cleanup(func() { cleanupAuthor(t, pool, author.Sub) })

	slug := "it-restore-" + uniq()
	insertModel(t, pool, slug, "IT 恢复模型 "+uniq(), "active")
	cleanupModelAuditsBySlug(t, pool, slug)
	id := modelIDBySlug(t, pool, slug)

	if rec := postModelDelist(t, h, sid, slug, delistReason("先下架一会儿")); rec.Code != http.StatusOK {
		t.Fatalf("下架 = %d，想要 200（body=%s）", rec.Code, rec.Body.String())
	}

	rec := postModelRestore(t, h, sid, slug)
	if rec.Code != http.StatusOK {
		t.Fatalf("重新上架 = %d，想要 200（body=%s）", rec.Code, rec.Body.String())
	}
	var got api.Model
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("上架响应不是合法 JSON: %v", err)
	}
	if got.Status != api.ModelStatusActive {
		t.Fatalf("上架后状态 = %q，想要 active", got.Status)
	}
	if status, mergedNull := modelRowOf(t, pool, id); status != "active" || !mergedNull {
		t.Fatalf("库里状态/归宿 = %q/%v，想要 active/无归宿", status, mergedNull)
	}

	// 重新回到公开目录，并且又能被声明（AC 里「恢复」的全部可观察后果）。
	if !catalogSlugs(t, h, "active")[slug] {
		t.Fatalf("上架后仍不在 ?status=active 的公开目录里")
	}
	if rec := submitHTMLWithModels(t, h, authorSid, "恢复之后又能声明", `<!doctype html><p>m</p>`, []string{slug}); rec.Code != http.StatusCreated {
		t.Fatalf("上架后声明 = %d，想要 201（body=%s）", rec.Code, rec.Body.String())
	}

	audits := modelGovernAudits(t, pool, id)
	if len(audits) != 2 {
		t.Fatalf("下架 + 上架写了 %d 条审计，想要 2 条: %+v", len(audits), audits)
	}
	if audits[1].Action != "status_set" || audits[1].Before != "deprecated" || audits[1].After != "active" {
		t.Fatalf("上架的审计 = %+v，想要 status_set deprecated→active", audits[1])
	}
	if audits[1].Reason != "" {
		t.Fatalf("上架的审计原因 = %q，想要空串（理由只在下架那条上）", audits[1].Reason)
	}
}

// TestIntegrationModelRestoreRejectsNotDelisted 「重新上架」只回答一个问题：
// 这条**已下架**的模型该不该回到可用。别的状态一律 409 并点名当前状态——
// 静默成功会让「一次点击把候选变成可用」这种跳步看起来像正常操作。
func TestIntegrationModelRestoreRejectsNotDelisted(t *testing.T) {
	h, idSvc, pool := newGovernTestHandler(t)
	sid := mkAdmin(t, pool, idSvc, "restore409")

	for _, status := range []string{"active", "candidate", "unverified"} {
		slug := "it-restore-" + status + "-" + uniq()
		insertModel(t, pool, slug, "IT 非下架 "+status+" "+uniq(), status)
		cleanupModelAuditsBySlug(t, pool, slug)
		id := modelIDBySlug(t, pool, slug)

		rec := postModelRestore(t, h, sid, slug)
		if rec.Code != http.StatusConflict {
			t.Fatalf("%s 的重新上架 = %d，想要 409（body=%s）", status, rec.Code, rec.Body.String())
		}
		if got, _ := modelRowOf(t, pool, id); got != status {
			t.Fatalf("被拒之后状态 = %q，想要 %q（不该被改写）", got, status)
		}
	}

	// 已合并的模型不能从这里恢复：归宿要靠撤销合并处理。
	targetSlug := "it-restore-target-" + uniq()
	insertModel(t, pool, targetSlug, "IT 恢复归宿 "+uniq(), "active")
	targetID := modelIDBySlug(t, pool, targetSlug)
	mergedSlug := "it-restore-merged-" + uniq()
	insertModel(t, pool, mergedSlug, "IT 恢复已合并 "+uniq(), "active")
	cleanupModelAuditsBySlug(t, pool, mergedSlug)
	mergedID := modelIDBySlug(t, pool, mergedSlug)
	setMergedInto(t, pool, mergedID, targetID)

	rec := postModelRestore(t, h, sid, mergedSlug)
	if rec.Code != http.StatusConflict {
		t.Fatalf("恢复已合并的模型 = %d，想要 409（body=%s）", rec.Code, rec.Body.String())
	}
	var failure api.Error
	if err := json.Unmarshal(rec.Body.Bytes(), &failure); err != nil {
		t.Fatalf("409 响应不是合法 JSON: %v", err)
	}
	if !strings.Contains(failure.Message, "撤销合并") {
		t.Fatalf("409 文案没有指向撤销合并：%q（读者要知道下一步该走哪条）", failure.Message)
	}

	if rec := postModelRestore(t, h, sid, "it-no-such-model"); rec.Code != http.StatusNotFound {
		t.Fatalf("不存在的模型重新上架 = %d，想要 404（body=%s）", rec.Code, rec.Body.String())
	}
}

// TestIntegrationModelGovernPermissions 下架与上架都不是公开路径：未登录 401、
// 没有 model.govern 的账号 403，且被拒时状态不动。
func TestIntegrationModelGovernPermissions(t *testing.T) {
	h, idSvc, pool := newGovernTestHandler(t)
	sid := mkAdmin(t, pool, idSvc, "govperm")

	slug := "it-govperm-" + uniq()
	insertModel(t, pool, slug, "IT 治理权限 "+uniq(), "active")
	cleanupModelAuditsBySlug(t, pool, slug)
	id := modelIDBySlug(t, pool, slug)

	if rec := postModelDelist(t, h, "", slug, delistReason("未登录")); rec.Code != http.StatusUnauthorized {
		t.Fatalf("未登录下架 = %d，想要 401", rec.Code)
	}
	if rec := postModelRestore(t, h, "", slug); rec.Code != http.StatusUnauthorized {
		t.Fatalf("未登录上架 = %d，想要 401", rec.Code)
	}

	acc, plainSid := registerVerified(t, pool, idSvc, identity.RegisterInput{
		Email:       "it-govperm-plain@example.com",
		Password:    "{{SECRET_m8p1x4ze}}",
		Username:    "it-govperm-plain",
		DisplayName: "普通用户",
	})
	t.Cleanup(func() { cleanupAuthor(t, pool, acc.Sub) })

	if rec := postModelDelist(t, h, plainSid, slug, delistReason("普通用户")); rec.Code != http.StatusForbidden {
		t.Fatalf("普通用户下架 = %d，想要 403（body=%s）", rec.Code, rec.Body.String())
	}
	if got, _ := modelRowOf(t, pool, id); got != "active" {
		t.Fatalf("被拒之后状态 = %q，想要 active", got)
	}
	if ids := modelGovernAudits(t, pool, id); len(ids) != 0 {
		t.Fatalf("被拒的动作写了 %d 条审计，想要 0", len(ids))
	}

	// 下架之后，普通用户的「上架」也必须 403（而不是因为状态不对先回 409）。
	if rec := postModelDelist(t, h, sid, slug, delistReason("管理员下架")); rec.Code != http.StatusOK {
		t.Fatalf("管理员下架 = %d，想要 200（body=%s）", rec.Code, rec.Body.String())
	}
	if rec := postModelRestore(t, h, plainSid, slug); rec.Code != http.StatusForbidden {
		t.Fatalf("普通用户上架 = %d，想要 403（body=%s）", rec.Code, rec.Body.String())
	}
}

// TestIntegrationModelDelistRejectsMergeTarget 钉住一条 #598 的不变量：**还在当别人归宿的
// 模型不能下架**。
//
// 下架它会让那些「已合并到它」的模型跟着变成已下架（读侧沿指针解析到一条 deprecated 且
// 没有归宿的终点），而 #598 的写侧明令禁止「归宿已退役」这个形状。同一个不变量从两条
// 写路径进来就必须同一口径，否则等于一条腿把另一条腿的守卫破掉。
func TestIntegrationModelDelistRejectsMergeTarget(t *testing.T) {
	h, idSvc, pool := newGovernTestHandler(t)
	sid := mkAdmin(t, pool, idSvc, "delisttarget")
	ctx := context.Background()

	// A 可用；B 已合并到 A（B 退役 + 指针指向 A）。
	aSlug := "it-delist-tgt-a-" + uniq()
	bSlug := "it-delist-tgt-b-" + uniq()
	insertModel(t, pool, aSlug, "IT 归宿 "+uniq(), "active")
	insertModel(t, pool, bSlug, "IT 已合并 "+uniq(), "deprecated")
	cleanupModelAuditsBySlug(t, pool, aSlug)
	aID := modelIDBySlug(t, pool, aSlug)
	bID := modelIDBySlug(t, pool, bSlug)
	if _, err := pool.Exec(ctx,
		`UPDATE models SET merged_into_id = $1 WHERE id = $2`, aID, bID); err != nil {
		t.Fatalf("造「B 合并到 A」失败: %v", err)
	}

	rec := postModelDelist(t, h, sid, aSlug, delistReason("想下架归宿"))
	if rec.Code != http.StatusConflict {
		t.Fatalf("下架一条还是别人归宿的模型 = %d，想要 409（body=%s）", rec.Code, rec.Body.String())
	}
	if parsed := decodeAPIError(t, rec.Body.Bytes()); !containsAll(parsed.Message, "归宿") {
		t.Fatalf("409 的文案没说清它是别人的归宿：%q", parsed.Message)
	}
	if status, _ := modelRowOf(t, pool, aID); status != "active" {
		t.Fatalf("被拒绝之后 A 的状态 = %q，想要 active", status)
	}
	if ids := modelGovernAudits(t, pool, aID); len(ids) != 0 {
		t.Fatalf("被拒绝的下架写了 %d 条审计，想要 0", len(ids))
	}
}

// TestIntegrationModelDelistClearsDirtyMergePointer 钉住「下架一定落到 deprecated + 无归宿」。
//
// 「可用却带着归宿」是手工改库才有的形状（正常写路径产不出）。但下架的承诺是
// 「已下架 = 已退役且没有归宿」，所以遇到它必须把指针清掉：只改 status 会留下
// 「退役 + 还指着老归宿」的中间态，读路径会把它读成「已合并」——而操作者刚才做的明明是下架。
// 这条用例同时是对 DelistModel 里 `merged_into_id = NULL` 那一半的**唯一**检验：
// 从干净形状（active + 无指针）下架时，那一半写不写都一样绿。
func TestIntegrationModelDelistClearsDirtyMergePointer(t *testing.T) {
	h, idSvc, pool := newGovernTestHandler(t)
	sid := mkAdmin(t, pool, idSvc, "delistdirty")
	ctx := context.Background()

	dstSlug := "it-delist-dirty-dst-" + uniq()
	insertModel(t, pool, dstSlug, "IT 脏指针归宿 "+uniq(), "active")
	dstID := modelIDBySlug(t, pool, dstSlug)

	srcSlug := "it-delist-dirty-src-" + uniq()
	insertModel(t, pool, srcSlug, "IT 脏指针源 "+uniq(), "active")
	cleanupModelAuditsBySlug(t, pool, srcSlug)
	srcID := modelIDBySlug(t, pool, srcSlug)
	// 脏形状：可用，却已经带着归宿。
	if _, err := pool.Exec(ctx,
		`UPDATE models SET merged_into_id = $1 WHERE id = $2`, dstID, srcID); err != nil {
		t.Fatalf("造脏指针失败: %v", err)
	}

	rec := postModelDelist(t, h, sid, srcSlug, delistReason("清掉这条脏数据"))
	if rec.Code != http.StatusOK {
		t.Fatalf("下架带脏指针的模型 = %d，想要 200（body=%s）", rec.Code, rec.Body.String())
	}
	status, mergedNull := modelRowOf(t, pool, srcID)
	if status != "deprecated" || !mergedNull {
		t.Fatalf("下架后 = %q / 指针为空=%v，想要 deprecated / true（下架必须清空归宿）", status, mergedNull)
	}
}
