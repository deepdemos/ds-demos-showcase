package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"testing"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
)

// 合并链的写侧守卫（#598 / 运行手册第 10 条「实体合并链最大深度 ≤20 层」）。
//
// 读侧认环靠视图 0030 的 `depth < 20` + `path`——那是**读时**兜底，只能在环已经存在
// 之后把它认出来。写侧不能指望数据就范：20 层窗口是有限资源，越过它的链接会被截断在
// 第 20 层那个成员上，「合并到底」从此不成立。所以这组用例钉的是「合并之前先说不行」。

// TestIntegrationMergeModelRejectsCycle 用两次合法合并的产物造出「会成环」的尝试。
//
// A → B 是合法的；反过来把 B 合并到 A，归宿 A 的链就绕回 B 自己了。这条用例不用
// 手工改库——它证明的是「写路径自己会认出来」，而不是「脏数据能被拒绝」。
func TestIntegrationMergeModelRejectsCycle(t *testing.T) {
	h, idSvc, pool := newMergeTestHandler(t)
	sid := mkAdmin(t, pool, idSvc, "mrgcycle")

	aID, bID, aSlug, bSlug := mergeGuardPair(t, pool, "active", "active", "cycle")
	if rec := postModelMerge(t, h, sid, aSlug, bSlug); rec.Code != http.StatusOK {
		t.Fatalf("先做一次合法合并失败 = %d；响应体：%s", rec.Code, rec.Body.String())
	}

	rec := postModelMerge(t, h, sid, bSlug, aSlug)
	if rec.Code != http.StatusConflict {
		t.Fatalf("会成环的合并 = %d，想要 409；响应体：%s", rec.Code, rec.Body.String())
	}
	if parsed := decodeAPIError(t, rec.Body.Bytes()); !containsAll(parsed.Message, "环") {
		t.Fatalf("409 的文案没说清「会制造环」：%q", parsed.Message)
	}

	// 两行都没动：B 仍可用、A 仍并到 B。
	if status, into := modelMergeState(t, pool, bID); status != "active" || into != 0 {
		t.Fatalf("被拒绝之后 B 被改动了：(%s, %d)", status, into)
	}
	if status, into := modelMergeState(t, pool, aID); status != "deprecated" || into != bID {
		t.Fatalf("被拒绝之后 A 的归宿被改动了：(%s, %d)，想要 (deprecated, %d)", status, into, bID)
	}
	if n := mergeAuditCount(t, pool, bID); n != 0 {
		t.Fatalf("被拒绝的合并写了 %d 条审计，想要 0", n)
	}
}

// TestIntegrationMergeModelRejectsPreExistingCycle 是上一条的「脏数据」版：
// 归宿的链本身已经成环（手工改库留下的 2 环）。写侧要能认出来并拒绝，而不是把
// 自己接进一个环里——读侧这时只会把它截断在第 20 层那个成员上。
func TestIntegrationMergeModelRejectsPreExistingCycle(t *testing.T) {
	h, idSvc, pool := newMergeTestHandler(t)
	sid := mkAdmin(t, pool, idSvc, "mrgdirty")
	ctx := context.Background()

	xID, yID, _, ySlug := mergeGuardPair(t, pool, "deprecated", "deprecated", "dirty-cycle")
	if _, err := pool.Exec(ctx, `UPDATE models SET merged_into_id = $1 WHERE id = $2`, yID, xID); err != nil {
		t.Fatalf("造环失败: %v", err)
	}
	if _, err := pool.Exec(ctx, `UPDATE models SET merged_into_id = $1 WHERE id = $2`, xID, yID); err != nil {
		t.Fatalf("造环失败: %v", err)
	}

	srcID, _, srcSlug, _ := mergeGuardPair(t, pool, "active", "active", "dirty-src")
	rec := postModelMerge(t, h, sid, srcSlug, ySlug)
	if rec.Code != http.StatusConflict {
		t.Fatalf("归集成环时 = %d，想要 409；响应体：%s", rec.Code, rec.Body.String())
	}
	if parsed := decodeAPIError(t, rec.Body.Bytes()); !containsAll(parsed.Message, "环") {
		t.Fatalf("409 的文案没说清「链上有环」：%q", parsed.Message)
	}
	if status, into := modelMergeState(t, pool, srcID); status != "active" || into != 0 {
		t.Fatalf("被拒绝之后源模型被改动了：(%s, %d)", status, into)
	}
}

// TestIntegrationMergeModelStopsAtChainDepthLimit 钉住 20 这个数与它的边界。
//
// 20 跳是允许的（M1 → … → M21），第 21 跳必须拒绝：把一个已经有 20 层下游的模型接到
// 别人后面，那条链的总深度是 21，而读侧的窗口只有 20 层——M1 的旧链接从此停在 M20。
// 只看归宿那一边永远发现不了这件事（归宿自己没有下游），所以判据必须把源模型的下游
// 也算进来。
func TestIntegrationMergeModelStopsAtChainDepthLimit(t *testing.T) {
	h, idSvc, pool := newMergeTestHandler(t)
	sid := mkAdmin(t, pool, idSvc, "mrgdepth")
	tag := uniq()

	// M1 … M21：先全部建成可用模型。
	ids := make([]int64, 0, 21)
	slugs := make([]string, 0, 21)
	for i := 1; i <= 21; i++ {
		slug := fmt.Sprintf("it-mrg-depth-%02d-%s", i, tag)
		insertModel(t, pool, slug, fmt.Sprintf("IT 深度 %d %s", i, tag), "active")
		cleanupModelAuditsBySlug(t, pool, slug)
		ids = append(ids, modelIDBySlug(t, pool, slug))
		slugs = append(slugs, slug)
	}

	// 20 次合法合并：M1 → M2 → … → M21，链深 20 跳（允许的上限）。
	for i := 0; i < 20; i++ {
		rec := postModelMerge(t, h, sid, slugs[i], slugs[i+1])
		if rec.Code != http.StatusOK {
			t.Fatalf("第 %d 次合并 = %d，想要 200（20 跳是允许的上限）；响应体：%s",
				i+1, rec.Code, rec.Body.String())
		}
	}

	// 读侧同一个数：M1 现在解析到链尾 M21。
	rec := getWithSession(t, h, "/api/v1/models/"+slugs[0], "")
	if rec.Code != http.StatusOK {
		t.Fatalf("读链首的模型页 = %d，想要 200；响应体：%s", rec.Code, rec.Body.String())
	}
	var profile api.ModelProfile
	if err := json.Unmarshal(rec.Body.Bytes(), &profile); err != nil {
		t.Fatalf("解析模型页失败: %v", err)
	}
	if profile.Model.MergedIntoSlug != slugs[20] {
		t.Fatalf("20 跳的链首归宿 = %q，想要 %q（读侧同样按 20 层走到底）",
			profile.Model.MergedIntoSlug, slugs[20])
	}

	// 第 21 跳：M21 → M22 会让 M1 的链变成 21 跳。
	extraSlug := "it-mrg-depth-22-" + tag
	insertModel(t, pool, extraSlug, "IT 深度 22 "+tag, "active")
	rec = postModelMerge(t, h, sid, slugs[20], extraSlug)
	if rec.Code != http.StatusConflict {
		t.Fatalf("超过 20 层的合并 = %d，想要 409；响应体：%s", rec.Code, rec.Body.String())
	}
	if parsed := decodeAPIError(t, rec.Body.Bytes()); !containsAll(parsed.Message, "20") {
		t.Fatalf("409 的文案没说清层数上限：%q", parsed.Message)
	}
	if status, into := modelMergeState(t, pool, ids[20]); status != "active" || into != 0 {
		t.Fatalf("被拒绝之后 M21 被改动了：(%s, %d)", status, into)
	}
	if n := mergeAuditCount(t, pool, ids[20]); n != 0 {
		t.Fatalf("被拒绝的合并写了 %d 条审计，想要 0", n)
	}
}

// TestIntegrationUnmergeModelRestoresStateAndOfferings 是撤销合并的头号验收。
//
// 恢复的是**原来的状态**（这里是候选，不是硬编码的可用），认领按审计快照搬回来，
// 并再写一条 unmerge 审计。
func TestIntegrationUnmergeModelRestoresStateAndOfferings(t *testing.T) {
	h, idSvc, pool := newMergeTestHandler(t)
	sid := mkAdmin(t, pool, idSvc, "mrgunmerge")
	ctx := context.Background()

	srcID, _, srcSlug, dstSlug := mergeGuardPair(t, pool, "candidate", "active", "unmerge")
	offeringID := insertOffering(t, pool, srcID, "models.dev", "it-unm-prov-"+uniq(), "it-unm-ext-"+uniq())

	if rec := postModelMerge(t, h, sid, srcSlug, dstSlug); rec.Code != http.StatusOK {
		t.Fatalf("合并不成功 = %d；响应体：%s", rec.Code, rec.Body.String())
	}

	rec := postModelUnmerge(t, h, sid, srcSlug)
	if rec.Code != http.StatusOK {
		t.Fatalf("撤销合并 = %d，想要 200；响应体：%s", rec.Code, rec.Body.String())
	}
	var restored struct {
		Slug           string `json:"slug"`
		Status         string `json:"status"`
		MergedIntoSlug string `json:"mergedIntoSlug"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &restored); err != nil {
		t.Fatalf("撤销响应不是合法 JSON: %v", err)
	}
	if restored.Slug != srcSlug || restored.Status != "candidate" || restored.MergedIntoSlug != "" {
		t.Fatalf("撤销响应 = %+v，想要 (%s, candidate, 空归宿)", restored, srcSlug)
	}

	if status, into := modelMergeState(t, pool, srcID); status != "candidate" || into != 0 {
		t.Fatalf("库里的状态 = (%s, %d)，想要 (candidate, 0)", status, into)
	}
	if owner := offeringOwner(t, pool, offeringID); owner != srcID {
		t.Fatalf("认领行仍挂在模型 %d 上，想要搬回 %d", owner, srcID)
	}

	// 撤销写一条 unmerge 审计：before 记撤销前的样子，after 记恢复后的状态与搬回条数。
	var action, beforeStatus, afterStatus, afterTarget string
	var restoredOfferings int
	if err := pool.QueryRow(ctx, `
SELECT action,
       COALESCE(before->>'status', ''),
       COALESCE(after->>'status', ''),
       COALESCE(after->>'merged_into_id', ''),
       COALESCE((after->>'offerings_restored')::int, -1)
FROM audit_log
WHERE entity_type = 'model' AND entity_id = $1 AND action = 'unmerge'`, srcID).
		Scan(&action, &beforeStatus, &afterStatus, &afterTarget, &restoredOfferings); err != nil {
		t.Fatalf("撤销没有写审计: %v", err)
	}
	if beforeStatus != "deprecated" || afterStatus != "candidate" {
		t.Fatalf("审计 = %q：%q → %q，想要 deprecated → candidate", action, beforeStatus, afterStatus)
	}
	if afterTarget != "0" {
		t.Fatalf("审计 after.merged_into_id = %q，想要 0", afterTarget)
	}
	if restoredOfferings != 1 {
		t.Fatalf("审计 after.offerings_restored = %d，想要 1", restoredOfferings)
	}

	// 再撤销一次：409（没有合并归宿可撤销），且不写第二条审计。
	if rec := postModelUnmerge(t, h, sid, srcSlug); rec.Code != http.StatusConflict {
		t.Fatalf("重复撤销 = %d，想要 409；响应体：%s", rec.Code, rec.Body.String())
	}
	var unmerges int
	if err := pool.QueryRow(ctx, `
SELECT count(*) FROM audit_log
 WHERE entity_type = 'model' AND entity_id = $1 AND action = 'unmerge'`, srcID).
		Scan(&unmerges); err != nil {
		t.Fatalf("数撤销审计失败: %v", err)
	}
	if unmerges != 1 {
		t.Fatalf("撤销审计 = %d 条，想要 1", unmerges)
	}
}

// TestIntegrationUnmergeModelRejects 是撤销合并的拒绝面：没有归宿、形状不一致、
// 找不到合并审计。三种都必须拒绝，而不是猜一个状态恢复回去。
func TestIntegrationUnmergeModelRejects(t *testing.T) {
	h, idSvc, pool := newMergeTestHandler(t)
	sid := mkAdmin(t, pool, idSvc, "mrgundirty")
	ctx := context.Background()

	// 1) 模型不存在 → 404。
	if rec := postModelUnmerge(t, h, sid, "it-no-such-model"); rec.Code != http.StatusNotFound {
		t.Fatalf("不存在的模型 = %d，想要 404；响应体：%s", rec.Code, rec.Body.String())
	}

	// 2) 从没合并过的模型 → 409（没有归宿可撤销）。
	_, _, looseSlug, _ := mergeGuardPair(t, pool, "active", "active", "loose")
	if rec := postModelUnmerge(t, h, sid, looseSlug); rec.Code != http.StatusConflict {
		t.Fatalf("没合并过 = %d，想要 409；响应体：%s", rec.Code, rec.Body.String())
	}

	// 3) 状态与指针不一致（有归宿但状态不是已退役）：手工改库留下的形状 → 409。
	oddID, oddDstID, oddSlug, _ := mergeGuardPair(t, pool, "active", "active", "odd")
	if _, err := pool.Exec(ctx, `UPDATE models SET merged_into_id = $1 WHERE id = $2`, oddDstID, oddID); err != nil {
		t.Fatalf("造不一致形状失败: %v", err)
	}
	if rec := postModelUnmerge(t, h, sid, oddSlug); rec.Code != http.StatusConflict {
		t.Fatalf("状态与指针不一致 = %d，想要 409；响应体：%s", rec.Code, rec.Body.String())
	}
	if status, into := modelMergeState(t, pool, oddID); status != "active" || into != oddDstID {
		t.Fatalf("被拒绝之后这一行被改动了：(%s, %d)", status, into)
	}

	// 4) 形状都对但没有 merge 审计（手工改库写下的合并）→ 409。
	//    「恢复到 active」在这里是一个猜测，而猜错会把一条候选变成可用。
	rawID, rawDstID, rawSlug, _ := mergeGuardPair(t, pool, "candidate", "active", "noaudit")
	if _, err := pool.Exec(ctx, `
UPDATE models SET status = 'deprecated', merged_into_id = $1 WHERE id = $2`, rawDstID, rawID); err != nil {
		t.Fatalf("造无审计的合并失败: %v", err)
	}
	rec := postModelUnmerge(t, h, sid, rawSlug)
	if rec.Code != http.StatusConflict {
		t.Fatalf("没有合并审计的撤销 = %d，想要 409；响应体：%s", rec.Code, rec.Body.String())
	}
	if parsed := decodeAPIError(t, rec.Body.Bytes()); !containsAll(parsed.Message, "合并记录") {
		t.Fatalf("409 的文案没说清「找不到合并记录」：%q", parsed.Message)
	}
	if status, into := modelMergeState(t, pool, rawID); status != "deprecated" || into != rawDstID {
		t.Fatalf("被拒绝之后这一行被改动了：(%s, %d)", status, into)
	}
}

// TestIntegrationMergeModelRejectsDanglingChain 钉住「归宿的合并链上有悬空指针」这条防御。
//
// 悬空只有手工改库造得出来：models.merged_into_id **没有外键**（db/schema/80-late-fk.sql
// 只给 tasks / classifications 加了 FK），所以「指向一个不存在的模型」是库层允许的形状。
// 这正是这条用例存在的理由——正常写路径产不出它，而守卫代码在那里：读侧会把悬空链
// 截断成「没有归宿」，写侧若不认，就等于先让一条脏链落库、再指望每个读路径都记得它。
func TestIntegrationMergeModelRejectsDanglingChain(t *testing.T) {
	h, idSvc, pool := newMergeTestHandler(t)
	sid := mkAdmin(t, pool, idSvc, "mrgdangle")
	ctx := context.Background()

	srcID, _, srcSlug, _ := mergeGuardPair(t, pool, "active", "active", "dangle-src")
	_, dstID, _, dstSlug := mergeGuardPair(t, pool, "active", "active", "dangle-dst")
	// 归宿的指针指向一个不存在的 id：库层不拦，读侧会把它截断。
	if _, err := pool.Exec(ctx,
		`UPDATE models SET merged_into_id = $1 WHERE id = $2`, int64(1)<<40, dstID); err != nil {
		t.Fatalf("造悬空指针失败: %v", err)
	}

	rec := postModelMerge(t, h, sid, srcSlug, dstSlug)
	if rec.Code != http.StatusConflict {
		t.Fatalf("归宿链悬空 = %d，想要 409；响应体：%s", rec.Code, rec.Body.String())
	}
	if parsed := decodeAPIError(t, rec.Body.Bytes()); !containsAll(parsed.Message, "悬空") {
		t.Fatalf("409 的文案没说清「悬空」：%q", parsed.Message)
	}
	if status, into := modelMergeState(t, pool, srcID); status != "active" || into != 0 {
		t.Fatalf("被拒绝之后源模型被改动了：(%s, %d)", status, into)
	}
	if n := mergeAuditCount(t, pool, srcID); n != 0 {
		t.Fatalf("被拒绝的合并写了 %d 条审计，想要 0", n)
	}
}

// TestIntegrationUnmergeModelRejectsWhenTargetAlreadyMerged 钉住「归宿自己也被合并」时的撤销。
//
// S → T 之后又把 T → Z：T 那次合并把 S 的认领一起带去了 Z。此时撤销 S 的合并，搬回认领的
// 条件（还挂在 T 上）一行都命中不了，状态却会照旧恢复——接口回 200、操作者以为撤销干净了，
// 而这条模型的来源会跟着认领从「目录同步」翻成「手建」。所以必须 409 让他先撤销 T 那条。
func TestIntegrationUnmergeModelRejectsWhenTargetAlreadyMerged(t *testing.T) {
	h, idSvc, pool := newMergeTestHandler(t)
	sid := mkAdmin(t, pool, idSvc, "mrgundown")
	ctx := context.Background()

	srcID, dstID, srcSlug, dstSlug := mergeGuardPair(t, pool, "candidate", "active", "undown-s")
	_, _, _, zSlug := mergeGuardPair(t, pool, "active", "active", "undown-z")
	insertOffering(t, pool, srcID, "models.dev", "it-undown-prov-"+uniq(), "it-undown-ext-"+uniq())

	if rec := postModelMerge(t, h, sid, srcSlug, dstSlug); rec.Code != http.StatusOK {
		t.Fatalf("第一次合并（S → T）失败 = %d；响应体：%s", rec.Code, rec.Body.String())
	}
	if rec := postModelMerge(t, h, sid, dstSlug, zSlug); rec.Code != http.StatusOK {
		t.Fatalf("第二次合并（T → Z）失败 = %d；响应体：%s", rec.Code, rec.Body.String())
	}

	rec := postModelUnmerge(t, h, sid, srcSlug)
	if rec.Code != http.StatusConflict {
		t.Fatalf("归宿已被再次合并时撤销 = %d，想要 409；响应体：%s", rec.Code, rec.Body.String())
	}
	if parsed := decodeAPIError(t, rec.Body.Bytes()); !containsAll(parsed.Message, "先撤销归宿") {
		t.Fatalf("409 的文案没说清该先做什么：%q", parsed.Message)
	}
	if status, into := modelMergeState(t, pool, srcID); status != "deprecated" || into != dstID {
		t.Fatalf("被拒绝之后源模型被改动了：(%s, %d)，想要 (deprecated, %d)", status, into, dstID)
	}
	var unmerges int
	if err := pool.QueryRow(ctx, `
SELECT count(*) FROM audit_log
 WHERE entity_type = 'model' AND entity_id = $1 AND action = 'unmerge'`, srcID).
		Scan(&unmerges); err != nil {
		t.Fatalf("数撤销审计失败: %v", err)
	}
	if unmerges != 0 {
		t.Fatalf("被拒绝的撤销写了 %d 条审计，想要 0", unmerges)
	}
}
