package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
)

// 通知保留期（#796 / NTF-008）：清理与设置校验必须使用同一个注册键
// `notify.retention_days`，并取「站点生效值」与「用户生效值」的较小者——
// 用户偏好只能更短，不能延长站点上限（管理员调小站点值不回溯已有偏好，见设置域 Q2）。

func setSiteSettingForTest(t *testing.T, h *Handler, adminSID, body string) {
	t.Helper()
	req := httptest.NewRequest(http.MethodPut, "/api/v1/admin/settings", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(&http.Cookie{Name: sessionCookie, Value: adminSID})
	rec := httptest.NewRecorder()
	h.UpdateAdminSettings(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT /api/v1/admin/settings %s = %d，想要 200（body=%s）", body, rec.Code, rec.Body.String())
	}
}

func setUserRetentionForTest(t *testing.T, h *Handler, sid string, days int) {
	t.Helper()
	body := fmt.Sprintf(`{"notify.retention_days":%d}`, days)
	rec := httptest.NewRecorder()
	h.UpdateMyPreferences(rec, historyReq(http.MethodPut, "/api/v1/me/preferences", sid, body))
	if rec.Code != http.StatusNoContent {
		t.Fatalf("PUT preferences %s = %d，想要 204（body=%s）", body, rec.Code, rec.Body.String())
	}
}

func newRetentionAccount(t *testing.T, pool *pgxpool.Pool, idSvc *identity.Service, tag string) (identity.Account, string) {
	t.Helper()
	account, sid := registerVerified(t, pool, idSvc, identity.RegisterInput{
		Email:       "it-notif-retention-" + tag + "@example.com",
		Password:    "correct-horse-battery",
		Username:    "it-nr-" + tag,
		DisplayName: "保留期用户" + tag,
	})
	t.Cleanup(func() { cleanupAuthor(t, pool, account.Sub) })
	return account, sid
}

func insertAgedNotification(t *testing.T, pool *pgxpool.Pool, accountID int64, objectKey string, ageHours int) {
	t.Helper()
	if _, err := pool.Exec(context.Background(), `
INSERT INTO notifications (account_id, kind, object_type, object_key, object_title, created_at)
VALUES ($1, 'rating.received', 'demo', $2, $2, now() - make_interval(hours => $3))`,
		accountID, objectKey, ageHours); err != nil {
		t.Fatalf("插入通知 %s（%d 小时前）失败: %v", objectKey, ageHours, err)
	}
}

func remainingNotificationKeys(t *testing.T, pool *pgxpool.Pool, accountID int64) []string {
	t.Helper()
	rows, err := pool.Query(context.Background(), `
SELECT object_key FROM notifications WHERE account_id = $1 ORDER BY object_key`, accountID)
	if err != nil {
		t.Fatalf("查询通知失败: %v", err)
	}
	defer rows.Close()
	keys := make([]string, 0)
	for rows.Next() {
		var key string
		if err := rows.Scan(&key); err != nil {
			t.Fatalf("读通知 object_key 失败: %v", err)
		}
		keys = append(keys, key)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("遍历通知失败: %v", err)
	}
	return keys
}

func assertRemainingNotificationKeys(t *testing.T, pool *pgxpool.Pool, accountID int64, want ...string) {
	t.Helper()
	got := remainingNotificationKeys(t, pool, accountID)
	if !slices.Equal(got, want) {
		t.Fatalf("剩余通知 = %v，想要 %v", got, want)
	}
}

func TestIntegrationNotificationRetention(t *testing.T) {
	h, _, idSvc := newIdempotencyHandler(t)
	pool := integrationPool(t)
	ctx := context.Background()

	resetSiteRetention := func() {
		if _, err := pool.Exec(ctx, `DELETE FROM site_settings WHERE key = 'notify.retention_days'`); err != nil {
			t.Fatalf("重置站点通知保留期失败: %v", err)
		}
	}
	resetSiteRetention()
	t.Cleanup(resetSiteRetention)

	adminSID := mkAdmin(t, pool, idSvc, "nret")

	t.Run("站点缺省时按注册表默认 90 天清理", func(t *testing.T) {
		resetSiteRetention()
		account, sid := newRetentionAccount(t, pool, idSvc, "default")
		insertAgedNotification(t, pool, account.ID, "expired-default", 91*24)
		insertAgedNotification(t, pool, account.ID, "fresh-default", 89*24)

		got := listNotifications(t, h, sid)
		if got.Total != 1 || got.UnreadCount != 1 || len(got.Items) != 1 || got.Items[0].ObjectKey != "fresh-default" {
			t.Fatalf("默认 90 天清理后通知 = total %d / unread %d / items %+v，想要只留 fresh-default",
				got.Total, got.UnreadCount, got.Items)
		}
		assertRemainingNotificationKeys(t, pool, account.ID, "fresh-default")
	})

	t.Run("设置 API 把站点覆盖为 1 天后列表触发清理", func(t *testing.T) {
		resetSiteRetention()
		setSiteSettingForTest(t, h, adminSID, `{"notify.retention_days":1}`)
		account, sid := newRetentionAccount(t, pool, idSvc, "site-list")
		insertAgedNotification(t, pool, account.ID, "expired-list", 48)
		insertAgedNotification(t, pool, account.ID, "fresh-list", 12)

		got := listNotifications(t, h, sid)
		if got.Total != 1 || got.UnreadCount != 1 || len(got.Items) != 1 || got.Items[0].ObjectKey != "fresh-list" {
			t.Fatalf("站点 1 天列表清理后 = total %d / unread %d / items %+v，想要只留 fresh-list",
				got.Total, got.UnreadCount, got.Items)
		}
		assertRemainingNotificationKeys(t, pool, account.ID, "fresh-list")
	})

	t.Run("设置 API 把站点覆盖为 1 天后未读计数触发清理", func(t *testing.T) {
		resetSiteRetention()
		setSiteSettingForTest(t, h, adminSID, `{"notify.retention_days":1}`)
		account, sid := newRetentionAccount(t, pool, idSvc, "site-unread")
		insertAgedNotification(t, pool, account.ID, "expired-unread", 48)
		insertAgedNotification(t, pool, account.ID, "fresh-unread", 12)

		if got := unreadCount(t, h, sid); got != 1 {
			t.Fatalf("站点 1 天未读计数触发清理后 = %d，想要 1", got)
		}
		assertRemainingNotificationKeys(t, pool, account.ID, "fresh-unread")
	})

	t.Run("用户更短的保留期生效", func(t *testing.T) {
		resetSiteRetention()
		setSiteSettingForTest(t, h, adminSID, `{"notify.retention_days":30}`)
		account, sid := newRetentionAccount(t, pool, idSvc, "user-short")
		setUserRetentionForTest(t, h, sid, 2)
		insertAgedNotification(t, pool, account.ID, "expired-user-short", 10*24)
		insertAgedNotification(t, pool, account.ID, "fresh-user-short", 24)

		got := listNotifications(t, h, sid)
		if got.Total != 1 || got.UnreadCount != 1 || len(got.Items) != 1 || got.Items[0].ObjectKey != "fresh-user-short" {
			t.Fatalf("用户 2 天保留期清理后 = total %d / unread %d / items %+v，想要只留 fresh-user-short",
				got.Total, got.UnreadCount, got.Items)
		}
		assertRemainingNotificationKeys(t, pool, account.ID, "fresh-user-short")
	})

	t.Run("管理员调小站点值后用户旧偏好不能延长上限", func(t *testing.T) {
		resetSiteRetention()
		setSiteSettingForTest(t, h, adminSID, `{"notify.retention_days":30}`)
		account, sid := newRetentionAccount(t, pool, idSvc, "site-cap")
		setUserRetentionForTest(t, h, sid, 20)
		// 站点从 30 降到 3：用户偏好行不回溯改写（仍是 20），但有效保留期取 LEAST(3, 20) = 3。
		setSiteSettingForTest(t, h, adminSID, `{"notify.retention_days":3}`)
		rec := httptest.NewRecorder()
		h.GetMyPreferences(rec, historyReq(http.MethodGet, "/api/v1/me/preferences", sid, ""))
		if rec.Code != http.StatusOK {
			t.Fatalf("读取偏好 = %d，想要 200（body=%s）", rec.Code, rec.Body.String())
		}
		var prefs map[string]json.RawMessage
		if err := json.Unmarshal(rec.Body.Bytes(), &prefs); err != nil {
			t.Fatalf("偏好不是合法 JSON: %v", err)
		}
		if string(prefs["notify.retention_days"]) != "20" {
			t.Fatalf("站点调小后用户偏好行被改写为 %s，想要保持 20（不回溯）", prefs["notify.retention_days"])
		}

		insertAgedNotification(t, pool, account.ID, "expired-site-cap", 10*24)
		insertAgedNotification(t, pool, account.ID, "fresh-site-cap", 24)

		got := listNotifications(t, h, sid)
		if got.Total != 1 || got.UnreadCount != 1 || len(got.Items) != 1 || got.Items[0].ObjectKey != "fresh-site-cap" {
			t.Fatalf("站点上限 3 天清理后 = total %d / unread %d / items %+v，想要只留 fresh-site-cap",
				got.Total, got.UnreadCount, got.Items)
		}
		assertRemainingNotificationKeys(t, pool, account.ID, "fresh-site-cap")
	})

	t.Run("账号隔离", func(t *testing.T) {
		resetSiteRetention()
		setSiteSettingForTest(t, h, adminSID, `{"notify.retention_days":30}`)
		shortAccount, shortSID := newRetentionAccount(t, pool, idSvc, "iso-short")
		longAccount, longSID := newRetentionAccount(t, pool, idSvc, "iso-long")
		setUserRetentionForTest(t, h, shortSID, 2)
		insertAgedNotification(t, pool, shortAccount.ID, "expired-short-account", 10*24)
		insertAgedNotification(t, pool, longAccount.ID, "kept-long-account", 10*24)

		got := listNotifications(t, h, shortSID)
		if got.Total != 0 || got.UnreadCount != 0 {
			t.Fatalf("短保留期账号清理后 = total %d / unread %d，想要 0/0", got.Total, got.UnreadCount)
		}
		assertRemainingNotificationKeys(t, pool, shortAccount.ID)
		// 另一个账号的旧通知不能被这次清理波及。
		assertRemainingNotificationKeys(t, pool, longAccount.ID, "kept-long-account")

		gotLong := listNotifications(t, h, longSID)
		if gotLong.Total != 1 || gotLong.UnreadCount != 1 || len(gotLong.Items) != 1 || gotLong.Items[0].ObjectKey != "kept-long-account" {
			t.Fatalf("另一账号通知 = total %d / unread %d / items %+v，想要保留 kept-long-account",
				gotLong.Total, gotLong.UnreadCount, gotLong.Items)
		}
	})
}
