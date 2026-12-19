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
// `notify.retention_days`。没有用户偏好行时沿用站点生效值；有用户偏好行时取
// 「站点生效值」与「用户值」的较小者——用户偏好只能更短，不能延长站点上限
// （管理员调小站点值不回溯已有偏好，见设置域 Q2）。保留天数必须是正整数。

func putAdminSettingsForTest(t *testing.T, h *Handler, adminSID, body string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodPut, "/api/v1/admin/settings", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(&http.Cookie{Name: sessionCookie, Value: adminSID})
	rec := httptest.NewRecorder()
	h.UpdateAdminSettings(rec, req)
	return rec
}

func setSiteSettingForTest(t *testing.T, h *Handler, adminSID, body string) {
	t.Helper()
	rec := putAdminSettingsForTest(t, h, adminSID, body)
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT /api/v1/admin/settings %s = %d，想要 200（body=%s）", body, rec.Code, rec.Body.String())
	}
}

func putUserPreferencesForTest(t *testing.T, h *Handler, sid, body string) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	h.UpdateMyPreferences(rec, historyReq(http.MethodPut, "/api/v1/me/preferences", sid, body))
	return rec
}

func setUserRetentionForTest(t *testing.T, h *Handler, sid string, days int) {
	t.Helper()
	body := fmt.Sprintf(`{"notify.retention_days":%d}`, days)
	rec := putUserPreferencesForTest(t, h, sid, body)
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

	t.Run("站点保留期只接受正整数", func(t *testing.T) {
		resetSiteRetention()
		for _, body := range []string{
			`{"notify.retention_days":0}`,
			`{"notify.retention_days":-1}`,
			`{"notify.retention_days":1.5}`,
			`{"notify.retention_days":2147483648}`,
		} {
			rec := putAdminSettingsForTest(t, h, adminSID, body)
			if rec.Code != http.StatusUnprocessableEntity {
				t.Fatalf("PUT /api/v1/admin/settings %s = %d，想要 422（body=%s）", body, rec.Code, rec.Body.String())
			}
		}
		var overrides int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM site_settings WHERE key = 'notify.retention_days'`).Scan(&overrides); err != nil {
			t.Fatalf("查询站点保留期覆盖行失败: %v", err)
		}
		if overrides != 0 {
			t.Fatalf("非法站点保留期不应落库，实际 %d 行", overrides)
		}

		// JSON 数字 1.0 在数值上就是正整数 1，必须能正常参与清理，不能因文本是 "1.0" 被跳过。
		setSiteSettingForTest(t, h, adminSID, `{"notify.retention_days":1.0}`)
		account, sid := newRetentionAccount(t, pool, idSvc, "site-float")
		insertAgedNotification(t, pool, account.ID, "expired-site-float", 48)
		insertAgedNotification(t, pool, account.ID, "fresh-site-float", 12)

		got := listNotifications(t, h, sid)
		if got.Total != 1 || got.UnreadCount != 1 || len(got.Items) != 1 || got.Items[0].ObjectKey != "fresh-site-float" {
			t.Fatalf("站点 1.0 天清理后 = total %d / unread %d / items %+v，想要只留 fresh-site-float",
				got.Total, got.UnreadCount, got.Items)
		}
		assertRemainingNotificationKeys(t, pool, account.ID, "fresh-site-float")
	})

	t.Run("站点高精度小数不能绕过正整数校验", func(t *testing.T) {
		resetSiteRetention()
		for _, body := range []string{
			`{"notify.retention_days":1.00000000000000001}`,
			`{"notify.retention_days":180.0000000000000001}`,
		} {
			rec := putAdminSettingsForTest(t, h, adminSID, body)
			if rec.Code != http.StatusUnprocessableEntity {
				t.Fatalf("PUT /api/v1/admin/settings %s = %d，想要 422（body=%s）", body, rec.Code, rec.Body.String())
			}
		}
		var overrides int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM site_settings WHERE key = 'notify.retention_days'`).Scan(&overrides); err != nil {
			t.Fatalf("查询站点保留期覆盖行失败: %v", err)
		}
		if overrides != 0 {
			t.Fatalf("高精度小数不应落库，实际 %d 行", overrides)
		}

		setSiteSettingForTest(t, h, adminSID, `{"notify.retention_days":30}`)
		account, sid := newRetentionAccount(t, pool, idSvc, "hp-user")
		rec := putUserPreferencesForTest(t, h, sid, `{"notify.retention_days":1.00000000000000001}`)
		if rec.Code != http.StatusUnprocessableEntity {
			t.Fatalf("PUT preferences 高精度小数 = %d，想要 422（body=%s）", rec.Code, rec.Body.String())
		}
		var rows int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM user_preferences WHERE account_id = $1 AND key = 'notify.retention_days'`, account.ID).Scan(&rows); err != nil {
			t.Fatalf("查询用户保留期偏好行失败: %v", err)
		}
		if rows != 0 {
			t.Fatalf("高精度小数用户偏好不应落库，实际 %d 行", rows)
		}
	})

	t.Run("保留期上限 36500 天可执行且超上限被拒绝", func(t *testing.T) {
		resetSiteRetention()
		for _, body := range []string{
			`{"notify.retention_days":36501}`,
			`{"notify.retention_days":3000000}`,
		} {
			rec := putAdminSettingsForTest(t, h, adminSID, body)
			if rec.Code != http.StatusUnprocessableEntity {
				t.Fatalf("PUT /api/v1/admin/settings %s = %d，想要 422（body=%s）", body, rec.Code, rec.Body.String())
			}
		}

		setSiteSettingForTest(t, h, adminSID, `{"notify.retention_days":36500}`)
		account, sid := newRetentionAccount(t, pool, idSvc, "max-site")
		insertAgedNotification(t, pool, account.ID, "expired-max-site", 36501*24)
		insertAgedNotification(t, pool, account.ID, "fresh-max-site", 36499*24)
		got := listNotifications(t, h, sid)
		if got.Total != 1 || got.UnreadCount != 1 || len(got.Items) != 1 || got.Items[0].ObjectKey != "fresh-max-site" {
			t.Fatalf("站点 36500 天清理后 = total %d / unread %d / items %+v，想要只留 fresh-max-site",
				got.Total, got.UnreadCount, got.Items)
		}
		assertRemainingNotificationKeys(t, pool, account.ID, "fresh-max-site")

		userAccount, userSID := newRetentionAccount(t, pool, idSvc, "max-user")
		for _, body := range []string{
			`{"notify.retention_days":36501}`,
			`{"notify.retention_days":3000000}`,
		} {
			rec := putUserPreferencesForTest(t, h, userSID, body)
			if rec.Code != http.StatusUnprocessableEntity {
				t.Fatalf("PUT preferences %s = %d，想要 422（body=%s）", body, rec.Code, rec.Body.String())
			}
		}
		setUserRetentionForTest(t, h, userSID, 36500)
		insertAgedNotification(t, pool, userAccount.ID, "expired-max-user", 36501*24)
		insertAgedNotification(t, pool, userAccount.ID, "fresh-max-user", 36499*24)
		gotUser := listNotifications(t, h, userSID)
		if gotUser.Total != 1 || gotUser.UnreadCount != 1 || len(gotUser.Items) != 1 || gotUser.Items[0].ObjectKey != "fresh-max-user" {
			t.Fatalf("用户 36500 天清理后 = total %d / unread %d / items %+v，想要只留 fresh-max-user",
				gotUser.Total, gotUser.UnreadCount, gotUser.Items)
		}
		assertRemainingNotificationKeys(t, pool, userAccount.ID, "fresh-max-user")
	})

	t.Run("用户偏好保留期只接受不超过站点值的正整数", func(t *testing.T) {
		resetSiteRetention()
		setSiteSettingForTest(t, h, adminSID, `{"notify.retention_days":30}`)
		account, sid := newRetentionAccount(t, pool, idSvc, "user-invalid")
		for _, body := range []string{
			`{"notify.retention_days":0}`,
			`{"notify.retention_days":-1}`,
			`{"notify.retention_days":1.5}`,
			`{"notify.retention_days":31}`,
			`{"notify.retention_days":2147483648}`,
		} {
			rec := putUserPreferencesForTest(t, h, sid, body)
			if rec.Code != http.StatusUnprocessableEntity {
				t.Fatalf("PUT preferences %s = %d，想要 422（body=%s）", body, rec.Code, rec.Body.String())
			}
		}
		var rows int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM user_preferences WHERE account_id = $1 AND key = 'notify.retention_days'`, account.ID).Scan(&rows); err != nil {
			t.Fatalf("查询用户保留期偏好行失败: %v", err)
		}
		if rows != 0 {
			t.Fatalf("非法用户保留期不应落库，实际 %d 行", rows)
		}

		// 用户写 1.0 等价于正整数 1，应接受且按 1 天清理。
		rec := putUserPreferencesForTest(t, h, sid, `{"notify.retention_days":1.0}`)
		if rec.Code != http.StatusNoContent {
			t.Fatalf("PUT preferences 1.0 = %d，想要 204（body=%s）", rec.Code, rec.Body.String())
		}
		insertAgedNotification(t, pool, account.ID, "expired-user-float", 48)
		insertAgedNotification(t, pool, account.ID, "fresh-user-float", 12)

		got := listNotifications(t, h, sid)
		if got.Total != 1 || got.UnreadCount != 1 || len(got.Items) != 1 || got.Items[0].ObjectKey != "fresh-user-float" {
			t.Fatalf("用户 1.0 天清理后 = total %d / unread %d / items %+v，想要只留 fresh-user-float",
				got.Total, got.UnreadCount, got.Items)
		}
		assertRemainingNotificationKeys(t, pool, account.ID, "fresh-user-float")
	})

	t.Run("站点值调高到 90 天以上时无用户偏好沿用站点值", func(t *testing.T) {
		resetSiteRetention()
		setSiteSettingForTest(t, h, adminSID, `{"notify.retention_days":180}`)
		account, sid := newRetentionAccount(t, pool, idSvc, "site-raise")
		insertAgedNotification(t, pool, account.ID, "expired-over-90", 200*24)
		insertAgedNotification(t, pool, account.ID, "fresh-over-90", 120*24)

		got := listNotifications(t, h, sid)
		if got.Total != 1 || got.UnreadCount != 1 || len(got.Items) != 1 || got.Items[0].ObjectKey != "fresh-over-90" {
			t.Fatalf("站点 180 天无用户偏好清理后 = total %d / unread %d / items %+v，想要只留 fresh-over-90（不能被用户默认 90 截断）",
				got.Total, got.UnreadCount, got.Items)
		}
		assertRemainingNotificationKeys(t, pool, account.ID, "fresh-over-90")

		// 用户显式选择 120 天（比站点 180 短）时按用户值 120 天清理。
		userAccount, userSID := newRetentionAccount(t, pool, idSvc, "user-raise")
		setUserRetentionForTest(t, h, userSID, 120)
		insertAgedNotification(t, pool, userAccount.ID, "expired-user-120", 150*24)
		insertAgedNotification(t, pool, userAccount.ID, "fresh-user-120", 100*24)

		gotUser := listNotifications(t, h, userSID)
		if gotUser.Total != 1 || gotUser.UnreadCount != 1 || len(gotUser.Items) != 1 || gotUser.Items[0].ObjectKey != "fresh-user-120" {
			t.Fatalf("站点 180 天用户 120 天清理后 = total %d / unread %d / items %+v，想要只留 fresh-user-120",
				gotUser.Total, gotUser.UnreadCount, gotUser.Items)
		}
		assertRemainingNotificationKeys(t, pool, userAccount.ID, "fresh-user-120")
	})

	t.Run("历史非法保留值不会让清理永久跳过", func(t *testing.T) {
		resetSiteRetention()
		// 绕过设置 API 模拟修复前已落库的非法站点值 0：读侧回退注册表默认 90，而不是跳过清理。
		if _, err := pool.Exec(ctx, `
INSERT INTO site_settings (key, value_type, value)
VALUES ('notify.retention_days', 'number', '0'::jsonb)`); err != nil {
			t.Fatalf("写入非法历史站点值失败: %v", err)
		}
		// 遗留非法站点值 0 未修正时，用户写入 30 天应按与读取一致的有效站点值 90 比较并被接受（F6）。
		fallbackAccount, fallbackSID := newRetentionAccount(t, pool, idSvc, "legacy-fb")
		if rec := putUserPreferencesForTest(t, h, fallbackSID, `{"notify.retention_days":30}`); rec.Code != http.StatusNoContent {
			t.Fatalf("遗留非法站点值下 PUT preferences 30 = %d，想要 204（body=%s）", rec.Code, rec.Body.String())
		}
		insertAgedNotification(t, pool, fallbackAccount.ID, "expired-legacy-fallback", 60*24)
		insertAgedNotification(t, pool, fallbackAccount.ID, "fresh-legacy-fallback", 10*24)
		gotFallback := listNotifications(t, h, fallbackSID)
		if gotFallback.Total != 1 || gotFallback.UnreadCount != 1 || len(gotFallback.Items) != 1 || gotFallback.Items[0].ObjectKey != "fresh-legacy-fallback" {
			t.Fatalf("遗留非法站点值下用户 30 天清理后 = total %d / unread %d / items %+v，想要只留 fresh-legacy-fallback",
				gotFallback.Total, gotFallback.UnreadCount, gotFallback.Items)
		}
		assertRemainingNotificationKeys(t, pool, fallbackAccount.ID, "fresh-legacy-fallback")

		account, sid := newRetentionAccount(t, pool, idSvc, "legacy-site")
		insertAgedNotification(t, pool, account.ID, "expired-legacy-site", 91*24)
		insertAgedNotification(t, pool, account.ID, "fresh-legacy-site", 89*24)

		got := listNotifications(t, h, sid)
		if got.Total != 1 || got.UnreadCount != 1 || len(got.Items) != 1 || got.Items[0].ObjectKey != "fresh-legacy-site" {
			t.Fatalf("非法历史站点值清理后 = total %d / unread %d / items %+v，想要按默认 90 天只留 fresh-legacy-site",
				got.Total, got.UnreadCount, got.Items)
		}
		assertRemainingNotificationKeys(t, pool, account.ID, "fresh-legacy-site")

		// 站点合法 30 天，但用户行是历史非法值 0：忽略非法用户值、沿用站点上限 30，仍正常清理。
		setSiteSettingForTest(t, h, adminSID, `{"notify.retention_days":30}`)
		userAccount, userSID := newRetentionAccount(t, pool, idSvc, "legacy-user")
		if _, err := pool.Exec(ctx, `
INSERT INTO user_preferences (account_id, key, value_type, value)
VALUES ($1, 'notify.retention_days', 'number', '0'::jsonb)`, userAccount.ID); err != nil {
			t.Fatalf("写入非法历史用户值失败: %v", err)
		}
		insertAgedNotification(t, pool, userAccount.ID, "expired-legacy-user", 60*24)
		insertAgedNotification(t, pool, userAccount.ID, "fresh-legacy-user", 10*24)

		gotUser := listNotifications(t, h, userSID)
		if gotUser.Total != 1 || gotUser.UnreadCount != 1 || len(gotUser.Items) != 1 || gotUser.Items[0].ObjectKey != "fresh-legacy-user" {
			t.Fatalf("非法历史用户值清理后 = total %d / unread %d / items %+v，想要按站点 30 天只留 fresh-legacy-user",
				gotUser.Total, gotUser.UnreadCount, gotUser.Items)
		}
		assertRemainingNotificationKeys(t, pool, userAccount.ID, "fresh-legacy-user")
	})

	t.Run("历史高精度站点值修正为整数后清理期限生效", func(t *testing.T) {
		testLegacyHighPrecisionSiteRetention(t, h, pool, adminSID, idSvc)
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
