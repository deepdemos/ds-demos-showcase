package httpapi

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/demo"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/platform/storage"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// 收录提案被驳回时给提交人发通知（#595 / NTF-002、NTF-004、NTF-007）。
//
// 这组用例钉四件事：
//  1. 驳回后提交人收到一条通知、未读 +1；对象是**提案**（驳回那一刻还没有模型可指），
//     标题取提案里的模型名，payload 带驳回理由。
//  2. 操作者就是提交人本人时不发（既有不变量 NTF-004），裁决本身照常生效。
//  3. 别的 kind 的提案驳回保持原样（本票只接 new_model，不顺手把所有提案都变成会通知的）。
//  4. 对象（提案行）没了通知仍在、标题快照还在（NTF-007）。
//
// # 为什么提案要走真投稿而不是直接 INSERT
//
// 「收件人是谁」这件事只由 `proposals.created_by` 决定，而这一列只有真投稿才会写上。
// 直接 INSERT 一条带 created_by 的提案能骗过收件人查询，却绕开了「投稿时提案是怎么
// 挂到人身上的」——那正是这条通知唯一可能接错的地方。

// newRejectNotifyHandler 与 model_proposals 那组同一套组装：要能真投稿（存储 + demo svc）。
func newRejectNotifyHandler(t *testing.T) (*Handler, *identity.Service, *pgxpool.Pool) {
	t.Helper()
	pool := integrationPool(t)
	q := store.New(pool)
	idSvc := integrationIdentity(t, pool)
	files, err := storage.NewLocal(t.TempDir())
	if err != nil {
		t.Fatalf("初始化存储失败: %v", err)
	}
	demoSvc := demo.New(pool, q, files, storage.DefaultLimits(), 200<<20, nil)
	return New(pool, q, idSvc, nil, demoSvc), idSvc, pool
}

// submitModelProposal 真投稿一件带「收录该模型」提案的作品，返回刚落库的提案 id。
func submitModelProposal(
	t *testing.T,
	h *Handler,
	pool *pgxpool.Pool,
	sid, sub, title, modelName string,
) int64 {
	t.Helper()
	rec := submitDemoWithModelProposals(t, h, sid, title, nil, []string{`{"name":"` + modelName + `"}`})
	if rec.Code != http.StatusCreated {
		t.Fatalf("带模型提案的投稿 = %d，想要 201；body=%s", rec.Code, rec.Body.String())
	}
	var id int64
	if err := pool.QueryRow(context.Background(), `
SELECT p.id FROM proposals p
  JOIN users u ON u.id = p.created_by
 WHERE p.kind = 'new_model' AND u.sub = $1
 ORDER BY p.id DESC LIMIT 1`, sub).Scan(&id); err != nil {
		t.Fatalf("读刚落库的提案失败: %v", err)
	}
	return id
}

func TestIntegrationRejectModelProposalNotifiesAuthor(t *testing.T) {
	h, idSvc, pool := newRejectNotifyHandler(t)
	author, authorSID := registerVerified(t, pool, idSvc, registerInputFor(t, "驳回通知作者"))
	t.Cleanup(func() { cleanupAuthor(t, pool, author.Sub) })
	adminSID := mkAdmin(t, pool, idSvc, "notify")

	proposalID := submitModelProposal(t, h, pool, authorSID, author.Sub, "驳回通知作品", "驳回通知模型")

	// 驳回前一条通知都没有：否则下面「未读 +1」证明不了任何事。
	if got := listNotifications(t, h, authorSID); got.Total != 0 {
		t.Fatalf("驳回前通知 = %d 条，想要 0", got.Total)
	}

	rec := httptest.NewRecorder()
	h.ReviewAdminProposal(rec, proposalReq(http.MethodPost, "/api/v1/admin/proposals/x/review", adminSID,
		`{"decision":"reject","reason":"和已有条目重复"}`), int(proposalID))
	if rec.Code != http.StatusOK {
		t.Fatalf("驳回 = %d，想要 200（body=%s）", rec.Code, rec.Body.String())
	}

	got := listNotifications(t, h, authorSID)
	if got.Total != 1 || got.UnreadCount != 1 {
		t.Fatalf("驳回后通知 = total %d / unread %d，想要 1/1", got.Total, got.UnreadCount)
	}
	item := got.Items[0]
	if item.Kind != "model.proposal.rejected" {
		t.Fatalf("kind = %q，想要 model.proposal.rejected", item.Kind)
	}
	// 对象是提案，不是模型：驳回时还没有模型可指。
	if item.ObjectType != "proposal" {
		t.Fatalf("objectType = %q，想要 proposal", item.ObjectType)
	}
	if item.ObjectKey != strconv.FormatInt(proposalID, 10) {
		t.Fatalf("objectKey = %q，想要提案 id 的十进制串 %d", item.ObjectKey, proposalID)
	}
	if item.ObjectTitle != "驳回通知模型" {
		t.Fatalf("objectTitle = %q，想要提案里的模型名", item.ObjectTitle)
	}
	if item.Payload["reason"] != "和已有条目重复" {
		t.Fatalf("payload = %+v，想要 reason=和已有条目重复", item.Payload)
	}
	// 非作品对象不套作品可见性：提案还在，就不该判成不可访问。
	if !item.Accessible {
		t.Fatal("提案还在，通知不该判成不可访问")
	}
	// 导航角标读的是未读计数端点，它也得看到这次 +1。
	if unread := unreadCount(t, h, authorSID); unread != 1 {
		t.Fatalf("未读数 = %d，想要 1", unread)
	}

	// 库里落的也是对象三列（不是把提案 id 摊进一个「作品」列）。
	var dbKind, dbType, dbKey, dbTitle string
	if err := pool.QueryRow(context.Background(), `
SELECT kind, object_type, object_key, object_title FROM notifications
WHERE account_id = (SELECT id FROM accounts WHERE sub = $1)`, author.Sub).
		Scan(&dbKind, &dbType, &dbKey, &dbTitle); err != nil {
		t.Fatalf("读通知行失败: %v", err)
	}
	if dbKind != "model.proposal.rejected" || dbType != "proposal" ||
		dbKey != strconv.FormatInt(proposalID, 10) || dbTitle != "驳回通知模型" {
		t.Fatalf("库里的通知 = %q / %q / %q / %q", dbKind, dbType, dbKey, dbTitle)
	}

	// 对象没了通知仍在（NTF-007）：删掉提案行，标题快照与对象键原样可读。
	if _, err := pool.Exec(context.Background(), `DELETE FROM proposals WHERE id = $1`, proposalID); err != nil {
		t.Fatalf("删提案失败: %v", err)
	}
	after := listNotifications(t, h, authorSID)
	if after.Total != 1 {
		t.Fatalf("提案删掉后通知 = %d 条，想要 1（NTF-007）", after.Total)
	}
	if after.Items[0].ObjectTitle != "驳回通知模型" || after.Items[0].ObjectKey != strconv.FormatInt(proposalID, 10) {
		t.Fatalf("对象快照 = %q / %q，想要保留删除前的标题与键",
			after.Items[0].ObjectTitle, after.Items[0].ObjectKey)
	}
}

func TestIntegrationRejectOwnModelProposalDoesNotNotify(t *testing.T) {
	h, idSvc, pool := newRejectNotifyHandler(t)
	// 同一个账号既是提案作者又是裁决人：`mkAdmin` 只给会话 id，这里要拿账号本身。
	acc, sid := registerVerified(t, pool, idSvc, registerInputFor(t, "自审提案管理员"))
	t.Cleanup(func() { cleanupAuthor(t, pool, acc.Sub) })
	if _, err := pool.Exec(context.Background(),
		`UPDATE accounts SET role = 'admin' WHERE sub = $1`, acc.Sub); err != nil {
		t.Fatalf("提权失败: %v", err)
	}

	proposalID := submitModelProposal(t, h, pool, sid, acc.Sub, "自审作品", "自审模型")

	rec := httptest.NewRecorder()
	h.ReviewAdminProposal(rec, proposalReq(http.MethodPost, "/api/v1/admin/proposals/x/review", sid,
		`{"decision":"reject","reason":"自己撤回"}`), int(proposalID))
	if rec.Code != http.StatusOK {
		t.Fatalf("驳回自己的提案 = %d，想要 200（body=%s）", rec.Code, rec.Body.String())
	}

	// 裁决照常生效，只是不给自己发通知（NTF-004）。
	var status string
	if err := pool.QueryRow(context.Background(),
		`SELECT status FROM proposals WHERE id = $1`, proposalID).Scan(&status); err != nil {
		t.Fatalf("读提案失败: %v", err)
	}
	if status != "rejected" {
		t.Fatalf("提案 status = %q，想要 rejected", status)
	}
	if got := listNotifications(t, h, sid); got.Total != 0 {
		t.Fatalf("自己驳回自己的提案发了 %d 条通知，想要 0（NTF-004）", got.Total)
	}
}

func TestIntegrationRejectOtherProposalKindDoesNotNotify(t *testing.T) {
	h, idSvc, pool := newRejectNotifyHandler(t)
	author, authorSID := registerVerified(t, pool, idSvc, registerInputFor(t, "别的 kind 作者"))
	t.Cleanup(func() { cleanupAuthor(t, pool, author.Sub) })
	adminSID := mkAdmin(t, pool, idSvc, "okind")

	// new_task 的驳回走同一条 reviewProposalOne，但本票只接 new_model。
	var proposalID int64
	if err := pool.QueryRow(context.Background(), `
INSERT INTO proposals (kind, payload, created_by, source)
VALUES ('new_task', '{"title":"别的 kind 提案"}'::jsonb,
        (SELECT id FROM users WHERE sub = $1), 'user')
RETURNING id`, author.Sub).Scan(&proposalID); err != nil {
		t.Fatalf("插入提案失败: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM proposals WHERE id = $1`, proposalID)
	})

	rec := httptest.NewRecorder()
	h.ReviewAdminProposal(rec, proposalReq(http.MethodPost, "/api/v1/admin/proposals/x/review", adminSID,
		`{"decision":"reject","reason":"题目重复"}`), int(proposalID))
	if rec.Code != http.StatusOK {
		t.Fatalf("驳回 = %d，想要 200（body=%s）", rec.Code, rec.Body.String())
	}
	if got := listNotifications(t, h, authorSID); got.Total != 0 {
		t.Fatalf("别的 kind 的提案驳回发了 %d 条通知，想要 0（本票只接 new_model）", got.Total)
	}
}
