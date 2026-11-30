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

// 下架 / 重新上架（#599 / 模型域 §4.7.8）。
//
// # 「删除模型」在这个域里叫什么
//
// 删除 = 下架 = 状态置为 deprecated 且**没有归宿**（merged_into_id 为空）。不新增状态值、
// 不新增列、不做物理删除，也不建 slug 退役表：行还在，slug 自然还占着。所以「已下架」是
// 一个**派生值**（已退役且没有归宿），不是第五个状态——状态枚举一改，前端分支、文档、
// 生成物全要跟着动，为一个标记不值。
//
// # 为什么下架与上架是两个端点
//
// 两者的前置条件不同（下架要求「还不是退役」，上架要求「正好是已下架」），可观察的后果也
// 不同（下架要写理由，上架不写）。合成一个「设置状态」端点会把这套判定塞进参数里，
// 于是调用方可以传 status=active 从候选直接跳成可用——那是确认端点（§4.7.2）的职责，
// 也正是它单独存在的原因。
//
// # 为什么「驳回候选」也走这条
//
// spec 明写不建 slug 退役表、不做物理删除：候选被驳回时行要留着（slug 不能被下一个
// 同名模型顺手拿走），状态就得是「已退役且没有归宿」——与下架是同一件事。所以下架
// **不限制**只接受已可用的模型：候选 / 未核实 / 可用都能下架。
//
// # 审计
//
// 两条动作各写一条 status_set（复用注册表里已有的动作键，不新增）。下架的原因写进
// 审计的原因列——下架不删行，before / after 只说得清「状态变了」，说不出「为什么」。

// delistReasonMax 是下架原因的上限，与 `audit_log.reason` 的 CHECK 一致（500 字，按字符）。
//
// 超过就 400 而不是截断：截断会让留痕与实际说的话不一致，而这条原因正是「驳回候选」
// 时给作者与后来的人看的唯一依据。
const delistReasonMax = 500

// DelistModel 对应 POST /api/v1/admin/models/{slug}/delist。
//
// 路径参数与管理端其他模型动作同一个口径（公开地址）；事务内部仍按 models.id 锁行。
func (h *Handler) DelistModel(w http.ResponseWriter, r *http.Request, slug string) {
	actor, err := h.requirePermission(r.Context(), r, permModelGovern)
	if err != nil {
		h.writePermissionError(w, err, permModelGovern)
		return
	}

	var body api.AdminModelDelist
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "请求体不是合法的 JSON")
		return
	}
	// 原因为必填：空理由等于下架得不明不白（见文件头）。这里先 trim 再判空——
	// 一个只有空格的原因与空串没有区别，但过了长度校验就会原样进审计。
	reason := strings.TrimSpace(body.Reason)
	if reason == "" {
		writeError(w, http.StatusBadRequest, api.InvalidParam,
			"下架必须写原因：它会进审计（驳回候选走的也是这条）")
		return
	}
	if len([]rune(reason)) > delistReasonMax {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "下架原因最长 500 字")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()

	id, err := h.modelIDBySlug(ctx, slug)
	if errors.Is(err, pgx.ErrNoRows) {
		writeModelGovernFailure(w, governFail(http.StatusNotFound, api.NotFound, "模型不存在"))
		return
	}
	if err != nil {
		writeModelGovernFailure(w, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用"))
		return
	}

	delisted, failure := h.delistModel(ctx, actor, id, reason)
	if failure != nil {
		writeModelGovernFailure(w, failure)
		return
	}
	writeJSON(w, http.StatusOK, delisted)
}

// RestoreModel 对应 POST /api/v1/admin/models/{slug}/restore。
func (h *Handler) RestoreModel(w http.ResponseWriter, r *http.Request, slug string) {
	actor, err := h.requirePermission(r.Context(), r, permModelGovern)
	if err != nil {
		h.writePermissionError(w, err, permModelGovern)
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()

	id, err := h.modelIDBySlug(ctx, slug)
	if errors.Is(err, pgx.ErrNoRows) {
		writeModelGovernFailure(w, governFail(http.StatusNotFound, api.NotFound, "模型不存在"))
		return
	}
	if err != nil {
		writeModelGovernFailure(w, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用"))
		return
	}

	restored, failure := h.restoreModel(ctx, actor, id)
	if failure != nil {
		writeModelGovernFailure(w, failure)
		return
	}
	writeJSON(w, http.StatusOK, restored)
}

// delistModel 是下架的事务：锁行 → 条件写 → 写审计 → 回读。
//
// 四步同一个事务（与确认同一理由）：分开写会出现「已下架但没留痕」或「有留痕但状态没变」，
// 两者都只能靠人肉猜。
func (h *Handler) delistModel(
	ctx context.Context,
	actor demo.Actor,
	id int64,
	reason string,
) (api.Model, *modelGovernFailure) {
	if h.pool == nil {
		return api.Model{}, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}

	tx, err := h.pool.Begin(ctx)
	if err != nil {
		return api.Model{}, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
	// 提交成功后再 Rollback 是无害的 no-op；漏掉它才是泄漏连接的形状。
	defer func() { _ = tx.Rollback(ctx) }()

	q := h.queries.WithTx(tx)

	locked, err := q.LockModelForGovern(ctx, id)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return api.Model{}, governFail(http.StatusNotFound, api.NotFound, "模型不存在")
	case err != nil:
		return api.Model{}, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}

	// 「已退役」这一个状态值有两种情形，下架对两者都不该静默成功：
	// 已合并（有归宿）是合并的结果，下架会抹掉归宿指针；已经下架说明这次是重复动作。
	if locked.Status == "deprecated" {
		if locked.MergedIntoID != 0 {
			return api.Model{}, h.mergedConflict(ctx, q, id, "下架")
		}
		return api.Model{}, governFail(http.StatusConflict, api.Conflict,
			"这条模型已经下架，不需要再下一次")
	}

	// 还是别人的归宿？下架它会让那些「已合并到它」的模型跟着变成已下架（读侧沿指针
	// 解析到一条 deprecated 且没有归宿的终点），而 #598 的写侧明令禁止「归宿已退役」
	// 这个形状。两条写路径对同一条不变量必须同一口径，所以这里先挡。
	descendants, err := q.CountModelsMergedInto(ctx, pgtype.Int8{Int64: id, Valid: true})
	if err != nil {
		return api.Model{}, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
	if descendants > 0 {
		return api.Model{}, governFail(http.StatusConflict, api.Conflict,
			"这条模型还是 "+strconv.FormatInt(descendants, 10)+
				" 条模型的合并归宿；下架它会把那几条一起带下去。先撤销那些合并，或把它们改指别处")
	}

	if _, err := q.DelistModel(ctx, id); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			// 锁到手之后状态还能被改：只有一种可能——并发的另一个事务刚提交。
			return api.Model{}, governFail(http.StatusConflict, api.Conflict,
				"这条模型刚被别的请求改过，请刷新后重试")
		}
		return api.Model{}, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}

	if failure := h.insertModelStatusAudit(ctx, q, actor, id, locked.Status, "deprecated", reason); failure != nil {
		return api.Model{}, failure
	}

	row, err := q.GetModelByID(ctx, id)
	if err != nil {
		return api.Model{}, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
	if err := tx.Commit(ctx); err != nil {
		return api.Model{}, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
	return modelOfDetailRow(row, nil), nil
}

// restoreModel 是重新上架的事务：锁行 → 判定「正好是已下架」→ 条件写 → 审计 → 回读。
func (h *Handler) restoreModel(
	ctx context.Context,
	actor demo.Actor,
	id int64,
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

	locked, err := q.LockModelForGovern(ctx, id)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return api.Model{}, governFail(http.StatusNotFound, api.NotFound, "模型不存在")
	case err != nil:
		return api.Model{}, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}

	switch {
	case locked.Status != "deprecated":
		// 只有「已下架」才谈得上重新上架：静默成功会让「一次点击把候选变成可用」
		// 这种跳步看起来像正常操作（那一步是确认端点的职责）。
		return api.Model{}, governFail(http.StatusConflict, api.Conflict,
			"只有已下架的模型可以重新上架：这条现在不是退役状态（"+locked.Status+"）")
	case locked.MergedIntoID != 0:
		return api.Model{}, h.mergedConflict(ctx, q, id, "恢复")
	}

	if _, err := q.RestoreModel(ctx, id); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return api.Model{}, governFail(http.StatusConflict, api.Conflict,
				"这条模型刚被别的请求改过，请刷新后重试")
		}
		return api.Model{}, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}

	// 上架不需要理由：留痕靠 before / after，而下架的「为什么」已经在下架那条审计上。
	if failure := h.insertModelStatusAudit(ctx, q, actor, id, "deprecated", "active", ""); failure != nil {
		return api.Model{}, failure
	}

	row, err := q.GetModelByID(ctx, id)
	if err != nil {
		return api.Model{}, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
	if err := tx.Commit(ctx); err != nil {
		return api.Model{}, governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
	return modelOfDetailRow(row, nil), nil
}

// mergedConflict 是「已合并」那个 409 的文案：点名归宿，并指向正确的下一步。
//
// 从文案里抠 slug 是不允许的（那等于把展示文案变成协议），所以这里把归宿 slug 读出来
// 拼进句子——它只是给人看的指引，机器判分支用的是 HTTP 状态。
func (h *Handler) mergedConflict(
	ctx context.Context,
	q *store.Queries,
	id int64,
	action string,
) *modelGovernFailure {
	row, err := q.GetModelByID(ctx, id)
	if err != nil || row.MergedIntoSlug == "" {
		return governFail(http.StatusConflict, api.Conflict,
			"这条模型已合并到别的模型，不能"+action+"：要改回来请先撤销合并")
	}
	// 归宿用 existingSlug 带出去，不留给人从文案里抠：界面据此给一个能点过去的链接。
	// 契约里这个字段的语义就是「另一条模型的 slug」，合并那条 409 用的也正是它。
	failure := governFail(http.StatusConflict, api.Conflict,
		"这条模型已合并到「"+row.MergedIntoSlug+"」，不能"+action+"：要改回来请先撤销合并")
	failure.existingSlug = row.MergedIntoSlug
	return failure
}

// insertModelStatusAudit 写一条 status_set 审计（动作复用注册表既有值）。
//
// 与确认那条审计同形（before / after 都只记状态）：要回答的是「谁在什么时候把它从
// X 改成了 Y、为什么」，不是整行快照。
func (h *Handler) insertModelStatusAudit(
	ctx context.Context,
	q *store.Queries,
	actor demo.Actor,
	modelID int64,
	from, to, reason string,
) *modelGovernFailure {
	before, err := json.Marshal(map[string]string{"status": from})
	if err != nil {
		return governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
	after, err := json.Marshal(map[string]string{"status": to})
	if err != nil {
		return governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
	if err := q.InsertAuditLog(ctx, store.InsertAuditLogParams{
		ActorID:    pgtype.Int8{Int64: actor.AccountID, Valid: true},
		ActorRole:  actor.Role,
		Action:     "status_set",
		EntityType: "model",
		EntityID:   modelID,
		Before:     before,
		After:      after,
		Reason:     reason,
	}); err != nil {
		return governFail(http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
	}
	return nil
}
