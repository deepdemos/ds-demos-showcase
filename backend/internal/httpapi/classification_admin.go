package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/demo"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// 分类词表的管理写路径（#434）。
//
// 三条动作都只改 `classifications` 自身与 `demo_classifications` 的指向，
// **不删任何 classification 行**：历史引用、审计快照与 `merged_into_id`
// 都要还能指回原行。合并把自己的引用搬走；退役只改状态。
//
// 读列表带两个计数：`demoCount` 数全部引用（合并要搬的就是它们），
// `childCount` 只数 **active** 子项（有活着的子项时合并与退役都要先改挂；
// 已退役的子项不挡路，否则它们会永久锁死父项）。

const permClassificationEdit = "classification.edit"

const classificationLabelMax = 100

// ListAdminClassifications 对应 GET /api/v1/admin/classifications。
func (h *Handler) ListAdminClassifications(w http.ResponseWriter, r *http.Request) {
	if h.queries == nil || h.identity == nil {
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()

	if _, err := h.requirePermission(ctx, r, permClassificationEdit); err != nil {
		h.writePermissionError(w, err, permClassificationEdit)
		return
	}

	rows, err := h.queries.ListAdminClassifications(ctx)
	if err != nil {
		unavailable(w, err)
		return
	}

	items := make([]api.AdminClassification, 0, len(rows))
	for _, row := range rows {
		items = append(items, adminClassificationOf(
			row.ID, row.Dimension, row.Slug, row.Label, row.Description,
			row.ParentID, row.MergedIntoID, row.Aliases, row.Sort, row.Status,
			row.DemoCount, row.ChildCount,
		))
	}
	writeJSON(w, http.StatusOK, api.AdminClassificationList{Items: items})
}

// UpdateAdminClassification 对应 PATCH /api/v1/admin/classifications/{id}。
//
// 只改 label。slug 是投稿与链接的稳定键，改名不能让它失效。
func (h *Handler) UpdateAdminClassification(w http.ResponseWriter, r *http.Request, id int64) {
	if h.queries == nil || h.identity == nil || h.pool == nil {
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()

	actor, err := h.requirePermission(ctx, r, permClassificationEdit)
	if err != nil {
		h.writePermissionError(w, err, permClassificationEdit)
		return
	}
	if id < 1 {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "分类项编号必须是正整数")
		return
	}

	var body api.AdminClassificationUpdate
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "请求体不是合法的 JSON")
		return
	}
	label := strings.TrimSpace(body.Label)
	if label == "" {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "展示名不能为空")
		return
	}
	if len([]rune(label)) > classificationLabelMax {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "展示名最多 100 字")
		return
	}

	tx, err := h.pool.Begin(ctx)
	if err != nil {
		unavailable(w, err)
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()
	q := h.queries.WithTx(tx)

	before, err := q.GetClassificationForUpdate(ctx, id)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, api.NotFound, "分类项不存在")
		return
	}
	if err != nil {
		unavailable(w, err)
		return
	}

	if err := q.RenameClassification(ctx, store.RenameClassificationParams{ID: id, Label: label}); err != nil {
		unavailable(w, err)
		return
	}
	if err := insertClassificationAudit(ctx, q, actor, "update", id,
		map[string]any{"label": before.Label},
		map[string]any{"label": label},
	); err != nil {
		unavailable(w, err)
		return
	}

	updated, err := q.GetAdminClassification(ctx, id)
	if err != nil {
		unavailable(w, err)
		return
	}
	if err := tx.Commit(ctx); err != nil {
		unavailable(w, err)
		return
	}

	writeJSON(w, http.StatusOK, adminClassificationFromRow(updated))
}

// MergeAdminClassification 对应 POST /api/v1/admin/classifications/{id}/merge。
//
// 设计 §4.4：先拒绝维度不同 / 自合并 / 源有活着的子项；再把引用搬到目标（撞主键的先删）；
// 然后把源标成 deprecated 并写 merged_into_id；最后把「已经指向源项」的行改指目标，
// 多跳链收敛成单跳。源行不删。
func (h *Handler) MergeAdminClassification(w http.ResponseWriter, r *http.Request, id int64) {
	if h.queries == nil || h.identity == nil || h.pool == nil {
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()

	actor, err := h.requirePermission(ctx, r, permClassificationEdit)
	if err != nil {
		h.writePermissionError(w, err, permClassificationEdit)
		return
	}
	if id < 1 {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "分类项编号必须是正整数")
		return
	}

	var body api.AdminClassificationMerge
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "请求体不是合法的 JSON")
		return
	}
	if body.TargetId < 1 {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "目标分类项编号必须是正整数")
		return
	}
	if body.TargetId == id {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "不能把分类项合并到它自己")
		return
	}

	tx, err := h.pool.Begin(ctx)
	if err != nil {
		unavailable(w, err)
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()
	q := h.queries.WithTx(tx)

	// 按 id 排序一次锁两行：与另一条反向合并并发时不会互相等待成死锁。
	locked, err := q.LockClassificationsForUpdate(ctx, []int64{id, body.TargetId})
	if err != nil {
		unavailable(w, err)
		return
	}
	var source, target *store.LockClassificationsForUpdateRow
	for i := range locked {
		switch locked[i].ID {
		case id:
			source = &locked[i]
		case body.TargetId:
			target = &locked[i]
		}
	}
	if source == nil {
		writeError(w, http.StatusNotFound, api.NotFound, "分类项不存在")
		return
	}
	if target == nil {
		writeError(w, http.StatusNotFound, api.NotFound, "目标分类项不存在")
		return
	}

	if source.Dimension != target.Dimension {
		writeError(w, http.StatusConflict, api.Conflict, "不能合并到不同维度的分类项")
		return
	}
	if source.Status != "active" {
		writeError(w, http.StatusConflict, api.Conflict, "这个分类项已经退役或已合并，不能再次合并")
		return
	}
	if target.Status != "active" || target.MergedIntoID.Valid {
		writeError(w, http.StatusConflict, api.Conflict, "目标分类项已经退役或已合并")
		return
	}

	children, err := q.CountClassificationChildren(ctx, pgtype.Int8{Int64: id, Valid: true})
	if err != nil {
		unavailable(w, err)
		return
	}
	if children > 0 {
		writeError(w, http.StatusConflict, api.Conflict, "这个分类项还有子项，请先把子项改挂到别处")
		return
	}

	if err := q.DeleteDuplicateDemoClassificationRefs(ctx, store.DeleteDuplicateDemoClassificationRefsParams{
		ClassificationID:   id,
		ClassificationID_2: target.ID,
	}); err != nil {
		unavailable(w, err)
		return
	}
	if err := q.MoveDemoClassificationRefs(ctx, store.MoveDemoClassificationRefsParams{
		ClassificationID:   id,
		ClassificationID_2: target.ID,
	}); err != nil {
		unavailable(w, err)
		return
	}
	moved, err := q.MergeClassification(ctx, store.MergeClassificationParams{
		ID:           id,
		MergedIntoID: pgtype.Int8{Int64: target.ID, Valid: true},
	})
	if err != nil {
		unavailable(w, err)
		return
	}
	if moved != 1 {
		// 行是按 id 锁住的，正常走不到这里；真到了就是状态在判定与写入之间变了，
		// 此时写审计等于承认一次没发生的动作。
		writeError(w, http.StatusConflict, api.Conflict, "分类项状态已变化，请重试")
		return
	}
	// 多跳收敛：之前已经指向源项的行改指目标项，`merged_into_id` 永远是终点。
	if err := q.RedirectMergedInto(ctx, store.RedirectMergedIntoParams{
		SourceID: pgtype.Int8{Int64: id, Valid: true},
		TargetID: pgtype.Int8{Int64: target.ID, Valid: true},
	}); err != nil {
		unavailable(w, err)
		return
	}
	if err := insertClassificationAudit(ctx, q, actor, "merge", id,
		map[string]any{"status": source.Status, "mergedIntoId": nil},
		map[string]any{"status": "deprecated", "mergedIntoId": target.ID, "mergedIntoSlug": target.Slug},
	); err != nil {
		unavailable(w, err)
		return
	}

	updated, err := q.GetAdminClassification(ctx, id)
	if err != nil {
		unavailable(w, err)
		return
	}
	if err := tx.Commit(ctx); err != nil {
		unavailable(w, err)
		return
	}

	writeJSON(w, http.StatusOK, adminClassificationFromRow(updated))
}

// RetireAdminClassification 对应 POST /api/v1/admin/classifications/{id}/retire。
//
// 退役不动引用：已有作品仍然在详情页显示这个值并标注「已退役」（TAG-008）。
func (h *Handler) RetireAdminClassification(w http.ResponseWriter, r *http.Request, id int64) {
	if h.queries == nil || h.identity == nil || h.pool == nil {
		writeError(w, http.StatusServiceUnavailable, api.Unavailable, "服务暂时不可用")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()

	actor, err := h.requirePermission(ctx, r, permClassificationEdit)
	if err != nil {
		h.writePermissionError(w, err, permClassificationEdit)
		return
	}
	if id < 1 {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "分类项编号必须是正整数")
		return
	}

	tx, err := h.pool.Begin(ctx)
	if err != nil {
		unavailable(w, err)
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()
	q := h.queries.WithTx(tx)

	before, err := q.GetClassificationForUpdate(ctx, id)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, api.NotFound, "分类项不存在")
		return
	}
	if err != nil {
		unavailable(w, err)
		return
	}
	if before.Status != "active" {
		writeError(w, http.StatusConflict, api.Conflict, "分类项已经退役或已合并")
		return
	}

	children, err := q.CountClassificationChildren(ctx, pgtype.Int8{Int64: id, Valid: true})
	if err != nil {
		unavailable(w, err)
		return
	}
	if children > 0 {
		writeError(w, http.StatusConflict, api.Conflict, "这个分类项还有子项，请先把子项改挂到别处")
		return
	}

	retired, err := q.RetireClassification(ctx, id)
	if err != nil {
		unavailable(w, err)
		return
	}
	if retired != 1 {
		// 与合并同一口径：没改到行就不写审计。
		writeError(w, http.StatusConflict, api.Conflict, "分类项状态已变化，请重试")
		return
	}
	if err := insertClassificationAudit(ctx, q, actor, "status_set", id,
		map[string]any{"status": before.Status},
		map[string]any{"status": "deprecated"},
	); err != nil {
		unavailable(w, err)
		return
	}

	updated, err := q.GetAdminClassification(ctx, id)
	if err != nil {
		unavailable(w, err)
		return
	}
	if err := tx.Commit(ctx); err != nil {
		unavailable(w, err)
		return
	}

	writeJSON(w, http.StatusOK, adminClassificationFromRow(updated))
}

// insertClassificationAudit 写一条分类项的审计。
//
// before / after 只存关键字段快照（不存整行）：审计要能回答「做了什么」，
// 不是第二份词表。
func insertClassificationAudit(
	ctx context.Context,
	q *store.Queries,
	actor demo.Actor,
	action string,
	id int64,
	before any,
	after any,
) error {
	beforeJSON, err := json.Marshal(before)
	if err != nil {
		return err
	}
	afterJSON, err := json.Marshal(after)
	if err != nil {
		return err
	}
	return q.InsertAuditLog(ctx, store.InsertAuditLogParams{
		ActorID:    pgtype.Int8{Int64: actor.AccountID, Valid: true},
		ActorRole:  actor.Role,
		Action:     action,
		EntityType: "classification",
		EntityID:   id,
		Before:     beforeJSON,
		After:      afterJSON,
		Reason:     "",
	})
}

// adminClassificationFromRow / adminClassificationOf 把同一列集的两个 sqlc 行型
// 映射成同一个契约对象。列表与动作回读共用，避免两边字段漂移。
func adminClassificationFromRow(row store.GetAdminClassificationRow) api.AdminClassification {
	return adminClassificationOf(
		row.ID, row.Dimension, row.Slug, row.Label, row.Description,
		row.ParentID, row.MergedIntoID, row.Aliases, row.Sort, row.Status,
		row.DemoCount, row.ChildCount,
	)
}

func adminClassificationOf(
	id int64,
	dimension, slug, label, description string,
	parentID, mergedIntoID pgtype.Int8,
	aliases []string,
	sort int32,
	status string,
	demoCount, childCount int32,
) api.AdminClassification {
	if aliases == nil {
		aliases = []string{}
	}
	return api.AdminClassification{
		Id:           id,
		Dimension:    dimension,
		Slug:         slug,
		Label:        label,
		Description:  description,
		ParentId:     int64Ptr(parentID),
		MergedIntoId: int64Ptr(mergedIntoID),
		Aliases:      aliases,
		Sort:         int(sort),
		Status:       status,
		DemoCount:    int(demoCount),
		ChildCount:   int(childCount),
	}
}
