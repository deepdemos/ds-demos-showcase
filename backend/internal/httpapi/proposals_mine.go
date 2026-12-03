package httpapi

import (
	"errors"
	"net/http"

	"github.com/jackc/pgx/v5"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// 提交人读自己的提案（#633）。
//
// 驳回通知（#595）的对象是提案，作者点过来要能看到「这是什么提案、现在什么状态、
// 为什么被驳回」。在此之前仓库里只有管理端能读提案，通知页只能不给链接。

// GetMyProposal 对应 GET /api/v1/me/proposals/{id}。
//
// 可见性只按一条轴判：`created_by` 是不是当前登录用户的 `users.id`，与撤回
// （WithdrawProposal）同一口径。「不是你的」「不存在」「已擦除」回同一个 404 ——
// 提案的存在性本身就不该让非提交人知道，所以这里不区分，也不给页面区分的依据。
//
// 不查 `proposal.review`：管理员看别人的提案走 GetAdminProposal；管理员自己提交的
// 提案，以提交人身份在这里照常可读。
func (h *Handler) GetMyProposal(w http.ResponseWriter, r *http.Request, id int) {
	if h.queries == nil {
		unavailable(w, errors.New("database not configured"))
		return
	}
	account, ctx, cancel, ok := h.requireAccount(w, r)
	if !ok {
		return
	}
	defer cancel()

	if id < 1 {
		writeError(w, http.StatusBadRequest, api.InvalidParam, "提案编号必须是正整数")
		return
	}

	// 复用管理端那条查询：它已经排除了已擦除的行，也带上了来源作品。
	row, err := h.queries.GetProposalByID(ctx, int64(id))
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, api.NotFound, "提案不存在")
		return
	}
	if err != nil {
		unavailable(w, err)
		return
	}
	if !row.CreatedBy.Valid || row.CreatedBy.Int64 != account.UserID {
		writeError(w, http.StatusNotFound, api.NotFound, "提案不存在")
		return
	}
	writeJSON(w, http.StatusOK, myProposal(row))
}

// myProposal 是提交人视角的投影：比 proposalDetail 窄。
//
// 刻意不带 createdBy / reviewedBy（内部用户 id）与 source / confidence（机器来源）：
// 作者页用不上它们，少给就少一层可被拿去对照的信息。
func myProposal(row store.GetProposalByIDRow) api.MyProposal {
	// 契约承诺 payload 总是对象：proposalPayloadMap 对空值与非法 JSON 都给 `{}`；能让它返回 nil 的
	// 只有 JSON 字面量 null，而 ck_proposals_payload 把那种值挡在库外。
	payload := proposalPayloadMap(row.Payload)
	out := api.MyProposal{
		Id:         int(row.ID),
		Kind:       row.Kind,
		Status:     api.MyProposalStatus(row.Status),
		Payload:    payload,
		SourceDemo: proposalSourceDemo(row.SourceDemoSlug, row.SourceDemoTitle),
		CreatedAt:  row.CreatedAt.Time,
		UpdatedAt:  row.UpdatedAt.Time,
	}
	if row.RejectReason.Valid {
		reason := row.RejectReason.String
		out.RejectReason = &reason
	}
	if row.ReviewedAt.Valid {
		at := row.ReviewedAt.Time
		out.ReviewedAt = &at
	}
	return out
}
