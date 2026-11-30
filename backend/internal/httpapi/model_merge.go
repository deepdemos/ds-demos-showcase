package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/demo"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// 合并 / 撤销合并（#598 / 模型域 §4.4）。
//
// # 搬什么、不搬什么
//
// **作品声明不搬**（`demo_revision_models` 一行都不动）：展示与解析靠读侧沿
// `merged_into_id` 走到尽头（视图 `model_merge_targets`）。这既是「合并不改历史」，
// 也是**撤销合并可逆**的前提——搬走之后再撤销，搬回来的不是原来那一份。
//
// **上游认领要搬**（`model_offerings` 改指归宿）：不搬的话源模型会一直占着
// `(authority, provider_id, external_id)` 唯一键，归宿永远认领不了同一条上游条目。
//
// **别名与档案不搬**：别名解析会走到归宿；档案描述的是源模型自身（搬到归宿等于把
// 两条不同的模型能力混成一份），撤销时也无从还原。
//
// # 为什么写侧要自己防环
//
// 读侧的环识别（视图 0030 的 `depth < 20` + `path`）是**读时**兜底：它只能在环已经
// 存在之后把它认出来。写侧若照抄「反正读侧会兜住」，就等于让一条脏链先落库、再指望
// 每个读路径都记得它——而 20 层窗口是有限资源，越过它的链接会被截断在第 20 层那个
// 成员上，「合并到底」从此不成立。所以这里在写之前把归宿的合并链走一遍（带走过的路），
// 并把源模型**下游**的深度也算进来。

// modelMergeChainLimit 是合并链的最大跳数，与读侧同一个数：视图 0030 的 `depth < 20`
// 与 `ResolveModelRefs` 的 `depth < 20` 都取这个值。它登记在
// docs/运行手册-可变常量.md 第 10 条「实体合并链最大深度 ≤20 层」——**改这个常量要
// 三处同改**，不是改一个数。
const modelMergeChainLimit = 20

// modelSlugMaxRunes 是 slug 的长度上限，与 `ck_models_slug_len`（1–128）和契约的
// `maxLength` 同一个数。写在服务端是因为生成器不产生校验中间件：契约声明了
// 1–128，落到代码里就只有这里在执行。
const modelSlugMaxRunes = 128

// MergeModel 对应 POST /api/v1/admin/models/{slug}/merge。
//
// 路径参数与管理端其他模型动作同一个口径（公开地址）；事务内部仍按 models.id 锁行。
func (h *Handler) MergeModel(w http.ResponseWriter, r *http.Request, slug string) {
	actor, err := h.requirePermission(r.Context(), r, permModelGovern)
	if err != nil {
		h.writePermissionError(w, err, permModelGovern)
		return
	}

	var body api.AdminModelMerge
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "请求体不是合法的 JSON")
		return
	}
	targetSlug := strings.TrimSpace(body.TargetSlug)
	// 契约里 targetSlug 有 minLength: 1 / maxLength: 128，但生成器不产生校验中间件：
	// 空串与超长都在这里挡掉，否则它们会一路走到「归宿模型不存在」（404），
	// 把形状错误说成不存在——「这个名字根本不合形状」与「这个名字没人用」是两件事。
	if targetSlug == "" {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "targetSlug 不能是空串")
		return
	}
	if len([]rune(targetSlug)) > modelSlugMaxRunes {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "targetSlug 最长 128 字")
		return
	}
	// 自己合并到自己会撞 ck_models_no_self，但那是一个英文约束名；形状错误在入口说清。
	if targetSlug == slug {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "不能把一条模型合并到它自己")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()

	sourceID, err := h.modelIDBySlug(ctx, slug)
	if errors.Is(err, pgx.ErrNoRows) {
		writeModelGovernFailure(w, governFail(http.StatusNotFound, api.NotFound, "模型不存在"))
		return
	}
	if err != nil {
		writeModelGovernFailure(w, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用"))
		return
	}
	targetID, err := h.modelIDBySlug(ctx, targetSlug)
	if errors.Is(err, pgx.ErrNoRows) {
		writeModelGovernFailure(w, governFail(http.StatusNotFound, api.NotFound, "归宿模型不存在"))
		return
	}
	if err != nil {
		writeModelGovernFailure(w, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用"))
		return
	}

	merged, failure := h.mergeModel(ctx, actor, sourceID, targetID)
	if failure != nil {
		writeModelGovernFailure(w, failure)
		return
	}
	writeJSON(w, http.StatusOK, merged)
}

// mergeModel 是合并的事务：锁两行 → 走链 → 状态检查 → 搬认领 → 改指针 → 写审计 → 回读。
//
// 七步必须在同一个事务里。半截的合并有两种坏形状，而且都在库层看起来合法：
// 「认领搬走了但源模型还可用」（上游条目平白无故换了主人）与「源模型退役了但认领没搬」
// （归宿永远认领不了那条条目）。两种都只能靠人肉猜。
func (h *Handler) mergeModel(
	ctx context.Context,
	actor demo.Actor,
	sourceID, targetID int64,
) (api.Model, *modelGovernFailure) {
	if h.pool == nil {
		return api.Model{}, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
	// 自己合并到自己会撞 ck_models_no_self，但那是一个英文约束名；形状错误在入口说清。
	if sourceID == targetID {
		return api.Model{}, governFail(http.StatusBadRequest, api.InvalidParam, "不能把一条模型合并到它自己")
	}

	tx, err := h.pool.Begin(ctx)
	if err != nil {
		return api.Model{}, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
	// 提交成功后再 Rollback 是无害的 no-op；漏掉它才是泄漏连接的形状。
	defer func() { _ = tx.Rollback(ctx) }()

	q := h.queries.WithTx(tx)

	locked, err := q.LockModelsForMerge(ctx, []int64{sourceID, targetID})
	if err != nil {
		return api.Model{}, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
	source, target := pickLockedModel(locked, sourceID), pickLockedModel(locked, targetID)
	if source == nil {
		return api.Model{}, governFail(http.StatusNotFound, api.NotFound, "模型不存在")
	}
	if target == nil {
		return api.Model{}, governFail(http.StatusNotFound, api.NotFound, "归宿模型不存在")
	}

	// 链检查先做：它判的是「数据已经坏了」，比「状态不对」更该先说清楚。顺序反过来的
	// 话，「把 S 合并到一条最终指回 S 的链上」会被说成「归宿已退役」——那句话让人以为
	// 换一条归宿就行，而真正的问题是这条链绕回来了。
	if failure := h.assertMergeTargetChain(ctx, q, *source, *target); failure != nil {
		return api.Model{}, failure
	}

	if source.Status == "deprecated" {
		// 已合并的给出它现在的归宿（界面据此给链接），已下架的没有归宿。
		failure := governFail(http.StatusConflict, api.Conflict,
			"这条模型已经退役（已合并或已下架），不能再当作源模型合并；要改归宿请先撤销原来的合并")
		failure.existingSlug = source.MergedIntoSlug
		return api.Model{}, failure
	}
	if target.Status == "deprecated" {
		return api.Model{}, governFail(http.StatusConflict, api.Conflict,
			"归宿模型「"+target.Name+"」已经退役（已合并或已下架），不能作为归宿")
	}
	if target.MergedIntoID != 0 {
		return api.Model{}, governFail(http.StatusConflict, api.Conflict,
			"归宿模型「"+target.Name+"」本身也被合并到了「"+target.MergedIntoSlug+
				"」；请直接合并到那一条，绕一层只会让链更长")
	}

	// 层数上限的另一半：源模型下游有多深。合并把「源 + 它下游」整段接到归宿后面，
	// 而归宿必须是无归宿的叶子（上面已经拒掉了带指针的归宿），所以总深度就是
	// 「下游深度 + 源到归宿的那 1 跳」。
	deepest, err := q.ModelMergeDeepestDescendant(ctx, store.ModelMergeDeepestDescendantParams{
		RootID:   source.ID,
		MaxDepth: modelMergeChainLimit,
	})
	if err != nil {
		return api.Model{}, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
	if total := int32(deepest) + 1; total > modelMergeChainLimit {
		return api.Model{}, governFail(http.StatusConflict, api.Conflict,
			"合并之后这条链会有 "+strconv.Itoa(int(deepest))+" + 1 = "+
				strconv.Itoa(int(total))+" 层，超过合并链的最大深度（"+
				strconv.Itoa(modelMergeChainLimit)+" 层）；越过之后旧链接就不再解析到尽头了")
	}

	// 目标已有同一三元组时删源行保目标行：今天命中不了（唯一键在全局保证三元组只一行），
	// 细节见 queries 里那条注释。
	if _, err := q.DeleteDuplicateModelOfferings(ctx, store.DeleteDuplicateModelOfferingsParams{
		SourceID: source.ID,
		TargetID: target.ID,
	}); err != nil {
		return api.Model{}, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
	moved, err := q.MoveModelOfferings(ctx, store.MoveModelOfferingsParams{
		SourceID: source.ID,
		TargetID: target.ID,
	})
	if err != nil {
		return api.Model{}, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}

	if _, err := q.SetModelMerged(ctx, store.SetModelMergedParams{
		ID:       source.ID,
		TargetID: pgtype.Int8{Int64: target.ID, Valid: true},
	}); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			// 锁行之后还被改掉，只可能是同一条链上的另一笔合并先提交了。
			return api.Model{}, governFail(http.StatusConflict, api.Conflict, "这条模型刚被别的请求改过，请刷新后重试")
		}
		return api.Model{}, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}

	if failure := h.insertModelMergeAudit(ctx, q, actor, *source, *target, moved); failure != nil {
		return api.Model{}, failure
	}

	row, err := q.GetModelByID(ctx, source.ID)
	if err != nil {
		return api.Model{}, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
	if err := tx.Commit(ctx); err != nil {
		return api.Model{}, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
	return modelOfDetailRow(row, nil), nil
}

// pickLockedModel 从锁定结果里按 id 取一行（结果是按 id 排序的切片，不是定长的）。
func pickLockedModel(rows []store.LockModelsForMergeRow, id int64) *store.LockModelsForMergeRow {
	for i := range rows {
		if rows[i].ID == id {
			return &rows[i]
		}
	}
	return nil
}

// assertMergeTargetChain 走一遍归宿的合并链，链不干净时返回失败。
//
// 五种停法对应五种判据：
//
//  1. 走到 `merged_into_id` 为空的行 → 正常到头，放行；
//  2. 链上出现源模型自己 → 接上去就成环（源 → 归宿 → … → 源），拒绝；
//  3. 下一步要去的节点已经在走过的路上 → 链本身有环（脏数据），拒绝；
//  4. 下一步指向一个不存在的行 → 悬空（`merged_into_id` 没有外键），拒绝；
//  5. 走满上限还没到头 → 超限，拒绝。
//
// 第 3、5 两种在 SQL 里都表现为「停下」，靠「下一跳在不在走过的集合里」与「那一行存不存在」
// 区分——SQL 只负责忠实读出链，判据留在 Go 里（与文案在一起，改判据只改一处）。
//
// 只做判定、不返回跳数：调用点已经拒掉了「归宿自己带指针」的形状，所以走到这里还能
// 走出一条长度 >1 的链，只能是脏数据——层数计算因此与服务端「归宿必须是无归宿的叶子」
// 这条前置条件对齐（链长 = 源下游深度 + 1），不再留一个恒为 0 的加项。
func (h *Handler) assertMergeTargetChain(
	ctx context.Context,
	q *store.Queries,
	source store.LockModelsForMergeRow,
	target store.LockModelsForMergeRow,
) *modelGovernFailure {
	rows, err := q.ModelMergeChainAhead(ctx, store.ModelMergeChainAheadParams{
		StartID:  target.ID,
		MaxDepth: modelMergeChainLimit,
	})
	if err != nil {
		return governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
	if len(rows) == 0 {
		// 锁行时它还在、走到这里又没了：并发硬删（没有端点会这么做，但别把它当成功）。
		return governFail(http.StatusConflict, api.Conflict, "归宿模型刚被删除，请刷新后重试")
	}

	walked := make(map[int64]bool, len(rows))
	for _, row := range rows {
		walked[row.ID] = true
		if row.ID == source.ID {
			return governFail(http.StatusConflict, api.Conflict,
				"会制造环：归宿的合并链最终指回这条模型自己。先撤销下游那段合并，再来合并这条")
		}
	}

	last := rows[len(rows)-1]
	if last.NextID == 0 {
		return nil
	}
	if walked[last.NextID] {
		return governFail(http.StatusConflict, api.Conflict,
			"归宿的合并链上有环（沿着走一段又回到走过的模型）。这是脏数据，先手工修好再来合并")
	}
	if _, err := q.GetModelByID(ctx, last.NextID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return governFail(http.StatusConflict, api.Conflict,
				"归宿的合并链上有指向不存在模型的指针（悬空）。这是脏数据，先手工修好再来合并")
		}
		return governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
	return governFail(http.StatusConflict, api.Conflict,
		"归宿的合并链已经有 "+strconv.Itoa(modelMergeChainLimit)+
			" 层，接上去就会超过合并链的最大深度")
}

// modelMergeSnapshot 是合并 / 撤销合并写进审计的那份快照的形状。
//
// 为什么合并与撤销共用同一个结构：撤销要读回合并写下的 before / after，两个方向用两种
// 结构就会出现「写的时候叫 merged_into、读的时候叫 target_id」这类对不上的样子，而
// 撤销的正确性正是这条链上唯一不能靠试错的东西。
type modelMergeSnapshot struct {
	Status         string  `json:"status"`
	MergedIntoID   int64   `json:"merged_into_id,omitempty"`
	MergedIntoSlug string  `json:"merged_into_slug,omitempty"`
	OfferingsMoved []int64 `json:"offerings_moved,omitempty"`
}

// insertModelMergeAudit 写一条 `merge` 审计（动作复用注册表既有值）。
//
// before 记源模型**原来的状态**——撤销合并要按它恢复，而不是猜一个 active（猜错会把
// 一条候选变成可用，之后没有任何人会发现）。after 记归宿与**搬走的认领行 id**：
// 撤销时按 id 精确回搬，不问「归宿名下现在有哪些」。
func (h *Handler) insertModelMergeAudit(
	ctx context.Context,
	q *store.Queries,
	actor demo.Actor,
	source store.LockModelsForMergeRow,
	target store.LockModelsForMergeRow,
	moved []int64,
) *modelGovernFailure {
	before, err := json.Marshal(modelMergeSnapshot{Status: source.Status})
	if err != nil {
		return governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
	after, err := json.Marshal(modelMergeSnapshot{
		Status:         "deprecated",
		MergedIntoID:   target.ID,
		MergedIntoSlug: target.Slug,
		OfferingsMoved: moved,
	})
	if err != nil {
		return governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
	if err := q.InsertAuditLog(ctx, store.InsertAuditLogParams{
		ActorID:    pgtype.Int8{Int64: actor.AccountID, Valid: true},
		ActorRole:  actor.Role,
		Action:     "merge",
		EntityType: "model",
		EntityID:   source.ID,
		Before:     before,
		After:      after,
		Reason:     "",
	}); err != nil {
		return governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
	return nil
}

// UnmergeModel 对应 POST /api/v1/admin/models/{slug}/unmerge。
func (h *Handler) UnmergeModel(w http.ResponseWriter, r *http.Request, slug string) {
	actor, err := h.requirePermission(r.Context(), r, permModelGovern)
	if err != nil {
		h.writePermissionError(w, err, permModelGovern)
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()

	modelID, err := h.modelIDBySlug(ctx, slug)
	if errors.Is(err, pgx.ErrNoRows) {
		writeModelGovernFailure(w, governFail(http.StatusNotFound, api.NotFound, "模型不存在"))
		return
	}
	if err != nil {
		writeModelGovernFailure(w, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用"))
		return
	}

	restored, failure := h.unmergeModel(ctx, actor, modelID)
	if failure != nil {
		writeModelGovernFailure(w, failure)
		return
	}
	writeJSON(w, http.StatusOK, restored)
}

// unmergeModel 是撤销合并的事务：锁行 → 读审计快照 → 搬回认领 → 恢复状态 → 写审计 → 回读。
//
// 为什么「原状态」只认审计：`models` 上没有「合并前是什么状态」的列（也不该为此加列），
// 而合并审计就是那一刻的账。没有这条账的合并（手工改库写下的行）必须拒绝——退一步
// 猜 active 会把一条候选悄悄变成可用，而这件事之后没有任何人会发现。
func (h *Handler) unmergeModel(
	ctx context.Context,
	actor demo.Actor,
	modelID int64,
) (api.Model, *modelGovernFailure) {
	if h.pool == nil {
		return api.Model{}, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}

	tx, err := h.pool.Begin(ctx)
	if err != nil {
		return api.Model{}, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
	defer func() { _ = tx.Rollback(ctx) }()

	q := h.queries.WithTx(tx)

	locked, err := q.LockModelsForMerge(ctx, []int64{modelID})
	if err != nil {
		return api.Model{}, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
	source := pickLockedModel(locked, modelID)
	if source == nil {
		return api.Model{}, governFail(http.StatusNotFound, api.NotFound, "模型不存在")
	}
	if source.MergedIntoID == 0 {
		return api.Model{}, governFail(http.StatusConflict, api.Conflict,
			"这条模型没有合并归宿，没有可撤销的合并")
	}
	if source.Status != "deprecated" {
		// 有归宿却不是已退役：手工改库留下的形状。不能撤销，也不该顺手把它改成退役。
		return api.Model{}, governFail(http.StatusConflict, api.Conflict,
			"这条模型有合并归宿但状态不是「已退役」（多半是手工改库留下的形状），无法自动撤销；先在库里核对这一行")
	}

	audit, err := q.LatestModelMergeAudit(ctx, source.ID)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return api.Model{}, governFail(http.StatusConflict, api.Conflict,
			"找不到当初的合并记录（多半是手工改库写下的合并），无法判断它原来的状态，因此不能撤销")
	case err != nil:
		return api.Model{}, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}

	var before, after modelMergeSnapshot
	if len(audit.Before) > 0 {
		if err := json.Unmarshal(audit.Before, &before); err != nil {
			return api.Model{}, governFail(http.StatusConflict, api.Conflict, "合并记录里的原状态读不出来，无法撤销")
		}
	}
	if len(audit.After) > 0 {
		if err := json.Unmarshal(audit.After, &after); err != nil {
			return api.Model{}, governFail(http.StatusConflict, api.Conflict, "合并记录里的归宿读不出来，无法撤销")
		}
	}
	if after.MergedIntoID != source.MergedIntoID {
		return api.Model{}, governFail(http.StatusConflict, api.Conflict,
			"合并记录里的归宿与这一行现在的指针不一致（多半是手工改库），无法自动撤销；先在库里核对该行")
	}
	restored := before.Status
	if restored != "candidate" && restored != "active" && restored != "unverified" {
		return api.Model{}, governFail(http.StatusConflict, api.Conflict,
			"合并记录里没有可信的原状态（不是候选 / 可用 / 未核实之一），无法撤销")
	}

	// 归宿自己也被合并 / 下架时不能撤销：那条合并已经把源模型的认领一起带去了更下游，
	// 而这里搬回认领的条件是「现在还挂在归宿上」——一行都搬不到，状态却照旧恢复，
	// 接口回 200 而操作者以为撤销干净了。更糟的是模型来源会跟着认领翻面
	// （有 models.dev 认领才是「目录同步」，否则「手建」），而界面不会有任何提示。
	// 正确的顺序是先把归宿那条撤销掉（认领回到归宿上），再撤销这一条。
	mergedInto, err := q.GetModelByID(ctx, source.MergedIntoID)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return api.Model{}, governFail(http.StatusConflict, api.Conflict,
			"归宿模型已经不存在（多半是手工改库留下的形状），无法安全撤销；先在库里核对该行")
	case err != nil:
		return api.Model{}, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	case mergedInto.Status == "deprecated":
		return api.Model{}, governFail(http.StatusConflict, api.Conflict,
			"归宿模型「"+mergedInto.Name+"」自己也被合并 / 下架了，它已经把这些认领带去了更下游；"+
				"先撤销归宿那条，再撤销这一条——现在撤销只会恢复状态，认领留在下游")
	}

	// 搬回认领：只搬「审计记下、并且现在还挂在归宿上」的行。期间被别人改指到第三条
	// 模型的行不抢回来——撤销恢复的是这一次合并做过的事，不是清空归宿名下的认领。
	var restoredOfferings int64
	if len(after.OfferingsMoved) > 0 {
		restoredOfferings, err = q.MoveModelOfferingIDs(ctx, store.MoveModelOfferingIDsParams{
			ToID:        source.ID,
			OfferingIds: after.OfferingsMoved,
			FromID:      source.MergedIntoID,
		})
		if err != nil {
			return api.Model{}, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		}
	}

	if _, err := q.RestoreModelFromMerge(ctx, store.RestoreModelFromMergeParams{
		Status:   restored,
		ID:       source.ID,
		TargetID: pgtype.Int8{Int64: source.MergedIntoID, Valid: true},
	}); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return api.Model{}, governFail(http.StatusConflict, api.Conflict, "这条模型刚被别的请求改过，请刷新后重试")
		}
		return api.Model{}, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}

	if failure := h.insertModelUnmergeAudit(ctx, q, actor, *source, restored, restoredOfferings); failure != nil {
		return api.Model{}, failure
	}

	row, err := q.GetModelByID(ctx, source.ID)
	if err != nil {
		return api.Model{}, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
	if err := tx.Commit(ctx); err != nil {
		return api.Model{}, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
	return modelOfDetailRow(row, nil), nil
}

// insertModelUnmergeAudit 写一条 `unmerge` 审计。
//
// before 记撤销前的样子（已退役 + 归宿），after 记恢复后的状态与**实际搬回来的认领条数**。
// 搬回的行 id 不记：撤销之后它们的归属就是源模型，再回搬的路径不存在（撤销只有一层，
// 合并过一次就结束），记 id 只是把同一份事实存两遍。
func (h *Handler) insertModelUnmergeAudit(
	ctx context.Context,
	q *store.Queries,
	actor demo.Actor,
	source store.LockModelsForMergeRow,
	restored string,
	restoredOfferings int64,
) *modelGovernFailure {
	before, err := json.Marshal(modelMergeSnapshot{
		Status:         source.Status,
		MergedIntoID:   source.MergedIntoID,
		MergedIntoSlug: source.MergedIntoSlug,
	})
	if err != nil {
		return governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
	afterFields := map[string]any{
		"status":             restored,
		"merged_into_id":     0,
		"offerings_restored": restoredOfferings,
	}
	after, err := json.Marshal(afterFields)
	if err != nil {
		return governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
	if err := q.InsertAuditLog(ctx, store.InsertAuditLogParams{
		ActorID:    pgtype.Int8{Int64: actor.AccountID, Valid: true},
		ActorRole:  actor.Role,
		Action:     "unmerge",
		EntityType: "model",
		EntityID:   source.ID,
		Before:     before,
		After:      after,
		Reason:     "",
	}); err != nil {
		return governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
	return nil
}
