package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
)

// 合并的拒绝面（#598）。
//
// 每一条都在钉同一件事：**拒绝之后什么都不该变**。合并是「已退役 + 有归宿 + 认领换主人」
// 三件事一起发生，半截的合并有两种坏形状，而且都在库层看起来合法：
//
//   - 认领搬走了但源模型还可用 —— 上游条目平白无故换了主人；
//   - 源模型退役了但认领没搬 —— 归宿永远认领不了那条上游条目。
//
// 所以下面的用例除了断言状态码，还要断言「源模型仍是原状态」与「没有多写一条审计」。

// mergeGuardPair 造一对「源 + 归宿」模型，并把源模型上的审计清空（作为「没有多写」的起点）。
func mergeGuardPair(
	t *testing.T,
	pool *pgxpool.Pool,
	sourceStatus, targetStatus, tag string,
) (srcID, dstID int64, srcSlug, dstSlug string) {
	t.Helper()
	srcSlug = "it-mrg-g-src-" + tag + "-" + uniq()
	dstSlug = "it-mrg-g-dst-" + tag + "-" + uniq()
	insertModel(t, pool, dstSlug, "IT 守卫归宿 "+tag+" "+uniq(), targetStatus)
	insertModel(t, pool, srcSlug, "IT 守卫源 "+tag+" "+uniq(), sourceStatus)
	cleanupModelAuditsBySlug(t, pool, srcSlug)
	return modelIDBySlug(t, pool, srcSlug), modelIDBySlug(t, pool, dstSlug), srcSlug, dstSlug
}

// mergeAuditCount 数一条模型上的 `merge` 审计行（被拒绝的请求不该增行）。
func mergeAuditCount(t *testing.T, pool *pgxpool.Pool, id int64) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(context.Background(), `
SELECT count(*) FROM audit_log
 WHERE entity_type = 'model' AND entity_id = $1 AND action = 'merge'`, id).Scan(&n); err != nil {
		t.Fatalf("数合并审计失败: %v", err)
	}
	return n
}

// decodeAPIError 把错误响应的机器码与 existingSlug 读出来。
func decodeAPIError(t *testing.T, body []byte) api.Error {
	t.Helper()
	var parsed api.Error
	if err := json.Unmarshal(body, &parsed); err != nil {
		t.Fatalf("错误响应不是合法 JSON: %v；原文：%s", err, string(body))
	}
	return parsed
}

// TestIntegrationMergeModelRejectsShapes 逐条列举合并的拒绝形状。
//
// 「形状错」与「状态不对」分开说清：400 是请求写错了（改请求），409 是当前状态不允许
// （先撤销 / 先下架 / 先修数据）。混成一个状态码，操作者只能靠猜。
func TestIntegrationMergeModelRejectsShapes(t *testing.T) {
	h, idSvc, pool := newMergeTestHandler(t)
	sid := mkAdmin(t, pool, idSvc, "mrgshape")

	// 1) 合并到自己：400。撞 ck_models_no_self 会报一个英文约束名，所以在入口就说清。
	selfID, _, selfSlug, _ := mergeGuardPair(t, pool, "active", "active", "self")
	rec := postModelMerge(t, h, sid, selfSlug, selfSlug)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("合并到自己 = %d，想要 400；响应体：%s", rec.Code, rec.Body.String())
	}
	if status, into := modelMergeState(t, pool, selfID); status != "active" || into != 0 {
		t.Fatalf("拒绝之后这条模型被改动了：(%s, %d)", status, into)
	}
	if n := mergeAuditCount(t, pool, selfID); n != 0 {
		t.Fatalf("被拒绝的合并写了 %d 条审计，想要 0", n)
	}

	// 2) targetSlug 是空串：400（契约有 minLength: 1，但生成器不产生校验中间件）。
	if rec := postModelMerge(t, h, sid, selfSlug, ""); rec.Code != http.StatusBadRequest {
		t.Fatalf("targetSlug 为空 = %d，想要 400；响应体：%s", rec.Code, rec.Body.String())
	}

	// 2b) targetSlug 超长：400。契约声明 maxLength: 128，而生成器不产生校验中间件——
	//     不挡的话它会落到下面的 404，把「名字不合形状」说成「这个名字没人用」。
	if rec := postModelMerge(t, h, sid, selfSlug, strings.Repeat("a", 129)); rec.Code != http.StatusBadRequest {
		t.Fatalf("targetSlug 超长 = %d，想要 400；响应体：%s", rec.Code, rec.Body.String())
	}

	// 3) 源不存在 / 4) 归宿不存在：都是 404，而且文案分得清是哪一边。
	_, _, _, liveSlug := mergeGuardPair(t, pool, "active", "active", "nope")
	const missingSlug = "it-no-such-model"
	if rec := postModelMerge(t, h, sid, missingSlug, liveSlug); rec.Code != http.StatusNotFound {
		t.Fatalf("源不存在 = %d，想要 404；响应体：%s", rec.Code, rec.Body.String())
	}
	if rec := postModelMerge(t, h, sid, selfSlug, missingSlug); rec.Code != http.StatusNotFound {
		t.Fatalf("归宿不存在 = %d，想要 404；响应体：%s", rec.Code, rec.Body.String())
	}

	// 5) 源已经合并过：409，并且 existingSlug 指向它现在的归宿（界面据此给链接）。
	aID, bID, aSlug, bSlug := mergeGuardPair(t, pool, "candidate", "active", "merged")
	if rec := postModelMerge(t, h, sid, aSlug, bSlug); rec.Code != http.StatusOK {
		t.Fatalf("先做一次合法合并失败 = %d；响应体：%s", rec.Code, rec.Body.String())
	}
	_, _, _, cSlug := mergeGuardPair(t, pool, "active", "active", "merged-c")
	rec = postModelMerge(t, h, sid, aSlug, cSlug)
	if rec.Code != http.StatusConflict {
		t.Fatalf("合并已退役的源 = %d，想要 409；响应体：%s", rec.Code, rec.Body.String())
	}
	if parsed := decodeAPIError(t, rec.Body.Bytes()); parsed.ExistingSlug == nil || *parsed.ExistingSlug != bSlug {
		t.Fatalf("409 的 existingSlug = %v，想要 %q——没有它，界面说不出「它现在并到了哪」", parsed.ExistingSlug, bSlug)
	}
	if status, into := modelMergeState(t, pool, aID); status != "deprecated" || into != bID {
		t.Fatalf("拒绝之后源模型的归宿被改了：(%s, %d)，想要 (deprecated, %d)", status, into, bID)
	}
	if n := mergeAuditCount(t, pool, aID); n != 1 {
		t.Fatalf("源模型有 %d 条合并审计，想要 1（被拒绝的那次不该留痕）", n)
	}

	// 6) 源已下架（已退役且没有归宿）：409，且**不带** existingSlug（它没有归宿可指）。
	_, _, downSlug, downDstSlug := mergeGuardPair(t, pool, "deprecated", "active", "delisted")
	rec = postModelMerge(t, h, sid, downSlug, downDstSlug)
	if rec.Code != http.StatusConflict {
		t.Fatalf("合并已下架的源 = %d，想要 409；响应体：%s", rec.Code, rec.Body.String())
	}
	if parsed := decodeAPIError(t, rec.Body.Bytes()); parsed.ExistingSlug != nil {
		t.Fatalf("已下架的源不该给 existingSlug，实际 %q", *parsed.ExistingSlug)
	}

	// 7) 归宿已下架：409。接在一条已退役的节点后面，读侧解析会多绕一层。
	src7ID, _, src7Slug, goneDstSlug := mergeGuardPair(t, pool, "active", "deprecated", "gonedst")
	rec = postModelMerge(t, h, sid, src7Slug, goneDstSlug)
	if rec.Code != http.StatusConflict {
		t.Fatalf("归宿已下架 = %d，想要 409；响应体：%s", rec.Code, rec.Body.String())
	}
	if status, into := modelMergeState(t, pool, src7ID); status != "active" || into != 0 {
		t.Fatalf("拒绝之后源模型被改动了：(%s, %d)", status, into)
	}

	// 8) 归宿自己是一条「待合并的中间节点」（手工改库留下的形状：状态没变、指针已写）：
	//    409。这条只有脏数据能造出来——正常写路径不会产出它，所以只能直接改库。
	_, midID, midSrcSlug, midSlug := mergeGuardPair(t, pool, "active", "active", "midchain")
	_, behindID, _, behindSlug := mergeGuardPair(t, pool, "active", "active", "midchain-b")
	if _, err := pool.Exec(context.Background(),
		`UPDATE models SET merged_into_id = $1 WHERE id = $2`, behindID, midID); err != nil {
		t.Fatalf("造中间节点失败: %v", err)
	}
	rec = postModelMerge(t, h, sid, midSrcSlug, midSlug)
	if rec.Code != http.StatusConflict {
		t.Fatalf("归宿是中间节点 = %d，想要 409；响应体：%s", rec.Code, rec.Body.String())
	}
	if parsed := decodeAPIError(t, rec.Body.Bytes()); !containsAll(parsed.Message, "合并", behindSlug) {
		t.Fatalf("文案没说清「它自己也被合并到了 %s」：%q", behindSlug, parsed.Message)
	}
}

// TestIntegrationMergeModelRejectsWithoutGovern 权限：合并与撤销都只要 model.govern。
//
// 401 与 403 分开：未登录是「先登录」，登录了但没键是「找管理员要权限」——同一句文案
// 会让后者去找登录按钮。
func TestIntegrationMergeModelRejectsWithoutGovern(t *testing.T) {
	h, idSvc, pool := newMergeTestHandler(t)
	srcID, _, srcSlug, dstSlug := mergeGuardPair(t, pool, "active", "active", "perm")

	if rec := postModelMerge(t, h, "", srcSlug, dstSlug); rec.Code != http.StatusUnauthorized {
		t.Fatalf("未登录的合并 = %d，想要 401；响应体：%s", rec.Code, rec.Body.String())
	}
	if rec := postModelUnmerge(t, h, "", srcSlug); rec.Code != http.StatusUnauthorized {
		t.Fatalf("未登录的撤销 = %d，想要 401；响应体：%s", rec.Code, rec.Body.String())
	}

	author, authorSID := registerVerified(t, pool, idSvc, registerInputFor(t, "合并权限作者"))
	t.Cleanup(func() { cleanupAuthor(t, pool, author.Sub) })

	if rec := postModelMerge(t, h, authorSID, srcSlug, dstSlug); rec.Code != http.StatusForbidden {
		t.Fatalf("没有 model.govern 的合并 = %d，想要 403；响应体：%s", rec.Code, rec.Body.String())
	}
	if rec := postModelUnmerge(t, h, authorSID, srcSlug); rec.Code != http.StatusForbidden {
		t.Fatalf("没有 model.govern 的撤销 = %d，想要 403；响应体：%s", rec.Code, rec.Body.String())
	}

	if status, into := modelMergeState(t, pool, srcID); status != "active" || into != 0 {
		t.Fatalf("403 之后模型被改动了：(%s, %d)", status, into)
	}
	if n := mergeAuditCount(t, pool, srcID); n != 0 {
		t.Fatalf("403 之后写了 %d 条审计，想要 0", n)
	}
}

// containsAll 是「文案里这几个片段都在」的小断言（不测措辞，只测关键信息没丢）。
func containsAll(text string, parts ...string) bool {
	for _, part := range parts {
		if part == "" {
			continue
		}
		if !strings.Contains(text, part) {
			return false
		}
	}
	return true
}
