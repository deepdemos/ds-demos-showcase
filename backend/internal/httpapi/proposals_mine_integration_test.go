package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
)

// 提交人读自己的提案（#633，#595 验收里「能点回去」那一条）。
//
// 这组用例钉四件事：
//  1. 驳回通知里的对象键拿到本端点，读到的是**被驳回的那条提案**与驳回理由 —— 作者点得回去。
//  2. 别人的、不存在的、已擦除的提案回逐字节相同的 404（不泄露存在性）。
//  3. 管理员身份在这里不加分：看别人的提案照样 404（管理员走管理端端点）。
//  4. 响应是收窄过的投影：不带内部用户 id 与机器来源字段。
//
// # 为什么提案要走真投稿而不是直接 INSERT
//
// 与驳回通知那组同一个理由：`created_by` 只有真投稿才会写上，而它是这条端点唯一的判据。

func getMyProposal(t *testing.T, h *Handler, sid string, id int) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	h.GetMyProposal(rec, proposalPublicReq(http.MethodGet, "/api/v1/me/proposals/x", sid, ""), id)
	return rec
}

func decodeMyProposal(t *testing.T, rec *httptest.ResponseRecorder) api.MyProposal {
	t.Helper()
	if rec.Code != http.StatusOK {
		t.Fatalf("状态 = %d，想要 200（body=%s）", rec.Code, rec.Body.String())
	}
	var out api.MyProposal
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("响应不是合法的 MyProposal: %v（body=%s）", err, rec.Body.String())
	}
	return out
}

func TestIntegrationGetMyProposalFollowsRejectNotification(t *testing.T) {
	h, idSvc, pool := newRejectNotifyHandler(t)
	author, authorSID := registerVerified(t, pool, idSvc, registerInputFor(t, "提案入口作者"))
	t.Cleanup(func() { cleanupAuthor(t, pool, author.Sub) })
	adminSID := mkAdmin(t, pool, idSvc, "mine")

	proposalID := submitModelProposal(t, h, pool, authorSID, author.Sub, "提案入口作品", "提案入口模型")

	// 待审时也读得到：没有裁决就没有理由与裁决时间。
	pending := decodeMyProposal(t, getMyProposal(t, h, authorSID, int(proposalID)))
	if pending.Status != api.MyProposalStatusPending || pending.RejectReason != nil || pending.ReviewedAt != nil {
		t.Fatalf("待审提案 = status %q / reason %v / reviewedAt %v，想要 pending 且后两者为空",
			pending.Status, pending.RejectReason, pending.ReviewedAt)
	}

	rec := httptest.NewRecorder()
	h.ReviewAdminProposal(rec, proposalReq(http.MethodPost, "/api/v1/admin/proposals/x/review", adminSID,
		`{"decision":"reject","reason":"和已有条目重复"}`), int(proposalID))
	if rec.Code != http.StatusOK {
		t.Fatalf("驳回 = %d，想要 200（body=%s）", rec.Code, rec.Body.String())
	}

	// 通知里的对象键就是本端点的路径参数：作者点通知 = GET /me/proposals/{objectKey}。
	got := listNotifications(t, h, authorSID)
	if got.Total != 1 || got.Items[0].Kind != "model.proposal.rejected" {
		t.Fatalf("通知 = %d 条（首条 kind %q），想要恰好一条驳回通知", got.Total, got.Items[0].Kind)
	}
	id, err := strconv.Atoi(got.Items[0].ObjectKey)
	if err != nil || int64(id) != proposalID {
		t.Fatalf("通知对象键 = %q，想要提案 id %d", got.Items[0].ObjectKey, proposalID)
	}
	mine := getMyProposal(t, h, authorSID, id)
	proposal := decodeMyProposal(t, mine)
	if proposal.Status != api.MyProposalStatusRejected {
		t.Fatalf("status = %q，想要 rejected", proposal.Status)
	}
	if proposal.RejectReason == nil || *proposal.RejectReason != "和已有条目重复" {
		t.Fatalf("rejectReason = %v，想要「和已有条目重复」（作者要能看到理由）", proposal.RejectReason)
	}
	if proposal.ReviewedAt == nil {
		t.Fatal("reviewedAt 为空，想要裁决时间")
	}
	if proposal.Payload["name"] != "提案入口模型" {
		t.Fatalf("payload = %v，想要带模型名的原文", proposal.Payload)
	}

	// 来源作品跟着回来：作者要知道「这是哪件作品的提案」。
	var slug string
	if err := pool.QueryRow(context.Background(), `
SELECT d.slug FROM proposal_refs pr
  JOIN demos d ON d.id = pr.demo_id
 WHERE pr.proposal_id = $1 AND pr.role = 'subject'`, proposalID).Scan(&slug); err != nil {
		t.Fatalf("读来源作品失败: %v", err)
	}
	if proposal.SourceDemo == nil || proposal.SourceDemo.Slug != slug {
		t.Fatalf("sourceDemo = %+v，想要来源作品 %s", proposal.SourceDemo, slug)
	}

	// 投影是收窄过的。要在驳回**之后**查：这时库里 reviewed_by 已经有值，
	// 响应里没有它才算数 —— 待审时查到「没有」什么也证明不了。
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(mine.Body.Bytes(), &raw); err != nil {
		t.Fatalf("响应不是合法 JSON: %v", err)
	}
	for _, field := range []string{"createdBy", "reviewedBy", "source", "confidence"} {
		if _, ok := raw[field]; ok {
			t.Fatalf("提交人视角的响应带了内部字段 %q：%s", field, mine.Body.String())
		}
	}

	// 契约承诺 payload 总是对象。库里的 CHECK 允许未擦除的行 payload 为 NULL（数据异常），
	// 这时也不能把它读成 null。
	if string(raw["payload"]) == "null" {
		t.Fatalf("payload = null，想要 JSON 对象：%s", mine.Body.String())
	}
	if _, err := pool.Exec(context.Background(),
		`UPDATE proposals SET payload = NULL WHERE id = $1`, proposalID); err != nil {
		t.Fatalf("清空 payload 失败: %v", err)
	}
	if body := decodeMyProposal(t, getMyProposal(t, h, authorSID, id)).Payload; body == nil || len(body) != 0 {
		t.Fatalf("库里 payload 为空时读到 %+v，想要空对象", body)
	}
}

func TestIntegrationGetMyProposalHidesWhatIsNotMine(t *testing.T) {
	h, idSvc, pool := newRejectNotifyHandler(t)
	author, authorSID := registerVerified(t, pool, idSvc, registerInputFor(t, "提案作者"))
	t.Cleanup(func() { cleanupAuthor(t, pool, author.Sub) })
	other, otherSID := registerVerified(t, pool, idSvc, registerInputFor(t, "无关用户"))
	t.Cleanup(func() { cleanupAuthor(t, pool, other.Sub) })
	// 管理员有 proposal.review，但这条提案不是他提交的。
	adminSID := mkAdmin(t, pool, idSvc, "mineadmin")

	proposalID := int(submitModelProposal(t, h, pool, authorSID, author.Sub, "不是你的提案", "不是你的模型"))

	// 未登录：401。
	if rec := getMyProposal(t, h, "", proposalID); rec.Code != http.StatusUnauthorized {
		t.Fatalf("未登录 = %d，想要 401：%s", rec.Code, rec.Body.String())
	}

	// 基准：读一条不存在的提案。
	want := getMyProposal(t, h, authorSID, 999999)
	if want.Code != http.StatusNotFound {
		t.Fatalf("不存在的提案 = %d，想要 404：%s", want.Code, want.Body.String())
	}

	// 别人的提案、管理员读别人的提案：与「不存在」逐字节相同。
	// 响应体里的任何差异都是在告诉对方「这条提案存在，只是不给你看」。
	for name, sid := range map[string]string{"别人的提案": otherSID, "管理员读别人的提案": adminSID} {
		rec := getMyProposal(t, h, sid, proposalID)
		if rec.Code != http.StatusNotFound || rec.Body.String() != want.Body.String() {
			t.Fatalf("%s = %d %q，想要与「不存在」相同的 404 %q",
				name, rec.Code, rec.Body.String(), want.Body.String())
		}
	}

	// 提案被擦除（照 ck_proposals_payload 的口径：erased_at 非空、payload 置空）：
	// 提交人自己的旧链接也回同一个 404，而不是 500 或一条空壳提案。
	if _, err := pool.Exec(context.Background(),
		`UPDATE proposals SET erased_at = now(), payload = NULL WHERE id = $1`, proposalID); err != nil {
		t.Fatalf("擦除提案失败: %v", err)
	}
	erased := getMyProposal(t, h, authorSID, proposalID)
	if erased.Code != http.StatusNotFound || erased.Body.String() != want.Body.String() {
		t.Fatalf("已擦除的提案 = %d %q，想要与「不存在」相同的 404 %q",
			erased.Code, erased.Body.String(), want.Body.String())
	}

	// 编号不是正整数：400，而不是拿 0 去查库。
	if rec := getMyProposal(t, h, authorSID, 0); rec.Code != http.StatusBadRequest {
		t.Fatalf("编号 0 = %d，想要 400：%s", rec.Code, rec.Body.String())
	}
}
