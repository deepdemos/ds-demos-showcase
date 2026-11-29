package httpapi

import (
	"context"
	"testing"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// 滚动发布期间，旧实例只写作品列，新实例只写对象列；两边都必须能继续工作。
func TestIntegrationNotificationLegacyColumnsCompatible(t *testing.T) {
	pool := integrationPool(t)
	ctx := context.Background()
	_, _, idSvc := newIdempotencyHandler(t)
	account, _ := registerVerified(t, pool, idSvc, identity.RegisterInput{
		Email: "it-notif-compat@example.com", Password: "correct-horse-battery",
		Username: "it-notif-compat", DisplayName: "通知兼容",
	})
	t.Cleanup(func() { cleanupAuthor(t, pool, account.Sub) })

	if _, err := pool.Exec(ctx, `
		INSERT INTO notifications (account_id, kind, demo_slug, demo_title)
		VALUES ($1, 'review.approved', 'it-notif-legacy', '旧实例通知')`, account.ID); err != nil {
		t.Fatalf("旧版写入在对象迁移后仍应成功: %v", err)
	}
	var objectType, objectKey, objectTitle string
	if err := pool.QueryRow(ctx, `
		SELECT object_type, object_key, object_title FROM notifications
		WHERE account_id = $1 AND demo_slug = 'it-notif-legacy'`, account.ID).
		Scan(&objectType, &objectKey, &objectTitle); err != nil {
		t.Fatalf("旧版写入未同步到新对象列: %v", err)
	}
	if objectType != "demo" || objectKey != "it-notif-legacy" || objectTitle != "旧实例通知" {
		t.Fatalf("对象列同步错误: %q %q %q", objectType, objectKey, objectTitle)
	}

	// 旧实例的列表查询仍读取旧作品列，不能因新增对象存储而 42703。
	var legacyListTitle string
	if err := pool.QueryRow(ctx, `
		SELECT n.demo_title FROM notifications n
		WHERE n.account_id = $1 AND n.demo_slug = 'it-notif-legacy'`, account.ID).
		Scan(&legacyListTitle); err != nil || legacyListTitle != "旧实例通知" {
		t.Fatalf("旧实例读取失败: title=%q err=%v", legacyListTitle, err)
	}

	h, _, _ := newIdempotencyHandler(t)
	if err := h.queries.InsertNotification(ctx, store.InsertNotificationParams{
		AccountID: account.ID, Kind: "model.proposal.approved",
		ObjectType: "model", ObjectKey: "it-notif-model", ObjectTitle: "模型通知", Payload: []byte("{}"),
	}); err != nil {
		t.Fatalf("新对象通知写入失败: %v", err)
	}
	if err := h.queries.InsertNotification(ctx, store.InsertNotificationParams{
		AccountID: account.ID, Kind: "review.approved",
		ObjectType: "demo", ObjectKey: "it-notif-new", ObjectTitle: "新实例通知", Payload: []byte("{}"),
	}); err != nil {
		t.Fatalf("新作品通知写入失败: %v", err)
	}
	var legacySlug, legacyTitle string
	if err := pool.QueryRow(ctx, `
		SELECT demo_slug, demo_title FROM notifications
		WHERE account_id = $1 AND object_key = 'it-notif-new'`, account.ID).
		Scan(&legacySlug, &legacyTitle); err != nil {
		t.Fatalf("新版写入未同步到旧作品列: %v", err)
	}
	if legacySlug != "it-notif-new" || legacyTitle != "新实例通知" {
		t.Fatalf("旧列同步错误: %q %q", legacySlug, legacyTitle)
	}

	// 标记已读只改 read_at，不能借机改写对象或把旧实例的标题覆盖掉。
	var unreadBefore int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM notifications
		WHERE account_id = $1 AND object_type = 'demo' AND object_key IN ('it-notif-legacy', 'it-notif-new')
		  AND read_at IS NULL`, account.ID).Scan(&unreadBefore); err != nil {
		t.Fatalf("读取本用例未读数失败: %v", err)
	}
	if _, err := h.queries.MarkAllNotificationsRead(ctx, account.ID); err != nil {
		t.Fatalf("标记通知已读失败: %v", err)
	}
	if unreadBefore != 2 {
		t.Fatalf("本用例应有两条未读，实际 %d", unreadBefore)
	}
	if err := pool.QueryRow(ctx,
		"SELECT demo_title FROM notifications WHERE account_id = $1 AND object_key = 'it-notif-legacy'", account.ID).
		Scan(&legacyTitle); err != nil {
		t.Fatalf("已读更新不应清空对象: %v", err)
	}
	if legacyTitle != "旧实例通知" {
		t.Fatalf("已读更新改变了对象标题: %q", legacyTitle)
	}
}
