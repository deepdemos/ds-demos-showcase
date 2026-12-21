package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
)

// testLegacyHighPrecisionSiteRetention 是 TestIntegrationNotificationRetention 的子场景（#796 F1）：
// 历史站点值用原始数字写入为 180.0000000000000001，管理员经设置接口重新提交 180。
// 旧实现按 float64 解码旧值，舍入后与 180 相等而跳过更新，数据库仍保留非整数，
// 读取侧回退默认 90 天并提前清理 120 天前的通知；这里断言值真正落库、期限实际生效。
func testLegacyHighPrecisionSiteRetention(t *testing.T, h *Handler, pool *pgxpool.Pool, adminSID string, idSvc *identity.Service) {
	t.Helper()
	ctx := context.Background()

	if _, err := pool.Exec(ctx, `DELETE FROM site_settings WHERE key = 'notify.retention_days'`); err != nil {
		t.Fatalf("重置站点通知保留期失败: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM site_settings WHERE key = 'notify.retention_days'`)
	})

	// 绕过设置 API 用原始 JSON 数字写入历史高精度值，不能先经过 float64 转换。
	if _, err := pool.Exec(ctx, `
INSERT INTO site_settings (key, value_type, value)
VALUES ('notify.retention_days', 'number', '180.0000000000000001'::jsonb)`); err != nil {
		t.Fatalf("写入历史高精度站点值失败: %v", err)
	}
	var legacyRaw string
	if err := pool.QueryRow(ctx, `SELECT value::text FROM site_settings WHERE key = 'notify.retention_days'`).Scan(&legacyRaw); err != nil {
		t.Fatalf("读取历史高精度站点值失败: %v", err)
	}
	if legacyRaw != "180.0000000000000001" {
		t.Fatalf("历史高精度站点值原文 = %s，想要 180.0000000000000001", legacyRaw)
	}

	account, sid := newRetentionAccount(t, pool, idSvc, "legacy-hp")
	insertAgedNotification(t, pool, account.ID, "expired-legacy-high-precision", 200*24)
	insertAgedNotification(t, pool, account.ID, "kept-legacy-high-precision", 120*24)

	rec := putAdminSettingsForTest(t, h, adminSID, `{"notify.retention_days":180}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT /api/v1/admin/settings 提交 180 = %d，想要 200（body=%s）", rec.Code, rec.Body.String())
	}
	var resp api.AdminSettingsList
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("设置响应不是合法 JSON: %v", err)
	}
	var respValue any
	for _, item := range resp.Items {
		if item.Key == "notify.retention_days" {
			respValue = item.Value
		}
	}
	if respValue != float64(180) {
		t.Fatalf("设置响应中 notify.retention_days = %#v，想要 180", respValue)
	}

	var storedRaw string
	if err := pool.QueryRow(ctx, `SELECT value::text FROM site_settings WHERE key = 'notify.retention_days'`).Scan(&storedRaw); err != nil {
		t.Fatalf("读取修正后的站点值失败: %v", err)
	}
	if storedRaw != "180" {
		t.Fatalf("修正后数据库原始值 = %s，想要合法整数 180（不能保留历史高精度小数）", storedRaw)
	}

	// 测试账号使用无个人覆盖配置的新账号。
	var userPrefs int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM user_preferences WHERE account_id = $1 AND key = 'notify.retention_days'`, account.ID).Scan(&userPrefs); err != nil {
		t.Fatalf("查询用户保留期偏好行失败: %v", err)
	}
	if userPrefs != 0 {
		t.Fatalf("测试账号不应有个人保留期覆盖，实际 %d 行", userPrefs)
	}

	got := listNotifications(t, h, sid)
	if got.Total != 1 || got.UnreadCount != 1 || len(got.Items) != 1 || got.Items[0].ObjectKey != "kept-legacy-high-precision" {
		t.Fatalf("修正为 180 天后清理结果 = total %d / unread %d / items %+v，想要保留 120 天通知并清理超过 180 天的通知",
			got.Total, got.UnreadCount, got.Items)
	}
	assertRemainingNotificationKeys(t, pool, account.ID, "kept-legacy-high-precision")
}
