package identity

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	rateAccountIdentifier  = "it-rate-account@example.com"
	rateNetworkIdentifier  = "it-rate-network@example.com"
	rateLoweredIdentifier  = "it-rate-lowered@example.com"
	rateFallbackIdentifier = "it-rate-fallback@example.com"
	rateAccountIP          = "198.51.100.210"
	rateNetworkIP          = "198.51.100.211"
	rateLoweredIP          = "198.51.100.212"
	rateFallbackIP         = "198.51.100.213"
)

func resetLoginRateSettings(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()
	_, err := pool.Exec(context.Background(), `
		DELETE FROM site_settings
		WHERE key IN ('auth.login_rate_account', 'auth.login_rate_network')`)
	if err != nil {
		t.Fatalf("清理登录限流站点参数失败: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `
			DELETE FROM site_settings
			WHERE key IN ('auth.login_rate_account', 'auth.login_rate_network')`)
	})
}

func setLoginRateSetting(t *testing.T, pool *pgxpool.Pool, key, raw string) {
	t.Helper()
	_, err := pool.Exec(context.Background(), `
		INSERT INTO site_settings (key, value_type, value)
		VALUES ($1, 'number', $2::jsonb)
		ON CONFLICT (key) DO UPDATE
		SET value = EXCLUDED.value, updated_at = now()`, key, raw)
	if err != nil {
		t.Fatalf("写入站点参数 %s=%s 失败: %v", key, raw, err)
	}
}

func clearLoginRateSetting(t *testing.T, pool *pgxpool.Pool, key string) {
	t.Helper()
	if _, err := pool.Exec(context.Background(), `DELETE FROM site_settings WHERE key = $1`, key); err != nil {
		t.Fatalf("清除站点参数 %s 失败: %v", key, err)
	}
}

func clearRateAttempts(t *testing.T, pool *pgxpool.Pool, s *Service) {
	t.Helper()
	identifiers := []string{rateAccountIdentifier, rateNetworkIdentifier, rateLoweredIdentifier, rateFallbackIdentifier}
	ips := []string{rateAccountIP, rateNetworkIP, rateLoweredIP, rateFallbackIP}
	idHashes := make([]string, 0, len(identifiers))
	for _, id := range identifiers {
		idHashes = append(idHashes, s.identifierHash(id))
	}
	ipHashes := make([]string, 0, len(ips))
	for _, ip := range ips {
		ipHashes = append(ipHashes, s.hashIP(ip))
	}
	if _, err := pool.Exec(context.Background(),
		`DELETE FROM login_attempts WHERE identifier_hash = ANY($1::text[]) OR ip_hash = ANY($2::text[])`,
		idHashes, ipHashes); err != nil {
		t.Fatalf("清理限流测试尝试记录失败: %v", err)
	}
}

// seedLoginFailures 直接写入登录失败记录（kind='login', succeeded=false, account_id NULL），
// 避免为了凑 30/60 次阈值反复跑昂贵的密码哈希校验；account_id 为 NULL 时固定账号+IP 层不计。
func seedLoginFailures(t *testing.T, pool *pgxpool.Pool, ipHash string, identifierHash *string, count int) {
	t.Helper()
	var id any
	if identifierHash != nil {
		id = *identifierHash
	}
	_, err := pool.Exec(context.Background(), `
		INSERT INTO login_attempts (ip_hash, account_id, identifier_hash, succeeded, kind)
		SELECT $1::text, NULL, $2::text, false, 'login'
		FROM generate_series(1, $3::int)`, ipHash, id, count)
	if err != nil {
		t.Fatalf("写入 %d 条登录失败记录失败: %v", count, err)
	}
}

func requireRateLimited(t *testing.T, err error, wantRetryAfter time.Duration) {
	t.Helper()
	if !errors.Is(err, ErrRateLimited) {
		t.Fatalf("应返回 ErrRateLimited，实际 %v", err)
	}
	var limited *RateLimitError
	if !errors.As(err, &limited) {
		t.Fatalf("应返回 *RateLimitError，实际 %T", err)
	}
	if limited.RetryAfter != wantRetryAfter {
		t.Fatalf("RetryAfter = %v，想要 %v", limited.RetryAfter, wantRetryAfter)
	}
}

// #799：默认值 30/60 来自 setting_keys（无 site_settings 覆盖行），作为固定三层之上的
// 5 分钟附加层生效；默认 30 次同账号名失败后返回 429 + Retry-After 300 秒。
func TestIntegrationLoginRateSettingsDefaults(t *testing.T) {
	pool := testPool(t)
	s := testService(t, pool)
	resetLoginRateSettings(t, pool)
	clearRateAttempts(t, pool, s)
	t.Cleanup(func() { clearRateAttempts(t, pool, s) })

	// 账号名维度：先造 29 条失败；下一次登录仍由固定第②层要求验证码（401/verification_required），
	// 并把这第 30 次失败记下；再下一次达到默认 30 → 429。
	seedLoginFailures(t, pool, s.hashIP(rateAccountIP), ptrString(s.identifierHash(rateAccountIdentifier)), 29)
	_, _, err := s.Login(context.Background(), LoginInput{Identifier: rateAccountIdentifier, Password: "wrong-password", IP: rateAccountIP})
	if !errors.Is(err, ErrVerificationRequired) {
		t.Fatalf("第 30 次前应仍走固定第②层要求验证码，实际 %v", err)
	}
	_, _, err = s.Login(context.Background(), LoginInput{Identifier: rateAccountIdentifier, Password: "wrong-password", IP: rateAccountIP})
	requireRateLimited(t, err, 5*time.Minute)

	// 网络维度：造 60 条同 IP 的失败（identifier_hash 为空，不碰账号名附加层）；
	// 达到默认 60 → 429，且发生在固定第③层 50 次的 2 秒延迟之前。
	seedLoginFailures(t, pool, s.hashIP(rateNetworkIP), nil, 60)
	_, _, err = s.Login(context.Background(), LoginInput{Identifier: rateNetworkIdentifier, Password: "wrong-password", IP: rateNetworkIP})
	requireRateLimited(t, err, 5*time.Minute)
}

// #799：每次登录读取当前站点值，调小立即生效；调回/删除后恢复默认（只能收紧的旋钮仍可调回默认）。
func TestIntegrationLoginRateSettingsTightenImmediately(t *testing.T) {
	pool := testPool(t)
	s := testService(t, pool)
	resetLoginRateSettings(t, pool)
	clearRateAttempts(t, pool, s)
	t.Cleanup(func() { clearRateAttempts(t, pool, s) })

	// 账号名阈值从默认 30 调小到 3：3 条失败后下一次登录即 429（固定第②层 5 次门槛尚未到）。
	setLoginRateSetting(t, pool, LoginRateAccountSettingKey, "3")
	seedLoginFailures(t, pool, s.hashIP(rateLoweredIP), ptrString(s.identifierHash(rateLoweredIdentifier)), 3)
	_, _, err := s.Login(context.Background(), LoginInput{Identifier: rateLoweredIdentifier, Password: "wrong-password", IP: rateLoweredIP})
	requireRateLimited(t, err, 5*time.Minute)

	// 同一个进程内把阈值从 3 调到 4：当前 3 条不触发，下一次登录照常走凭据校验（401）并记下第 4 条，
	// 随后达到 4 → 再次 429。证明每次 Login 都重新读取设置、保存后立即生效。
	setLoginRateSetting(t, pool, LoginRateAccountSettingKey, "4")
	_, _, err = s.Login(context.Background(), LoginInput{Identifier: rateLoweredIdentifier, Password: "wrong-password", IP: rateLoweredIP})
	if !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("阈值调到 4 后第 4 次尝试（已有 3 条）应走普通 401，实际 %v", err)
	}
	_, _, err = s.Login(context.Background(), LoginInput{Identifier: rateLoweredIdentifier, Password: "wrong-password", IP: rateLoweredIP})
	requireRateLimited(t, err, 5*time.Minute)

	// 网络阈值调小到 2：2 条同 IP 失败后下一次登录即 429。
	setLoginRateSetting(t, pool, LoginRateNetworkSettingKey, "2")
	seedLoginFailures(t, pool, s.hashIP(rateAccountIP), nil, 2)
	_, _, err = s.Login(context.Background(), LoginInput{Identifier: rateNetworkIdentifier, Password: "wrong-password", IP: rateAccountIP})
	requireRateLimited(t, err, 5*time.Minute)
}

// #799：存量非法值或超过注册表默认值的存量值在运行时回退默认（30/60），绝不把阈值放宽。
func TestIntegrationLoginRateSettingsLegacyInvalidFallbackToDefault(t *testing.T) {
	pool := testPool(t)
	s := testService(t, pool)
	resetLoginRateSettings(t, pool)
	clearRateAttempts(t, pool, s)
	t.Cleanup(func() { clearRateAttempts(t, pool, s) })

	// 存量高于默认值 31（放宽）：运行时按默认 30 执行，30 条失败后下一次登录 429。
	setLoginRateSetting(t, pool, LoginRateAccountSettingKey, "31")
	seedLoginFailures(t, pool, s.hashIP(rateFallbackIP), ptrString(s.identifierHash(rateFallbackIdentifier)), 30)
	_, _, err := s.Login(context.Background(), LoginInput{Identifier: rateFallbackIdentifier, Password: "wrong-password", IP: rateFallbackIP})
	requireRateLimited(t, err, 5*time.Minute)

	// 存量非法小数 12.5（非正整数）：网络维度回退默认 60，60 条失败后下一次登录 429。
	setLoginRateSetting(t, pool, LoginRateNetworkSettingKey, "12.5")
	seedLoginFailures(t, pool, s.hashIP(rateLoweredIP), nil, 60)
	_, _, err = s.Login(context.Background(), LoginInput{Identifier: rateNetworkIdentifier, Password: "wrong-password", IP: rateLoweredIP})
	requireRateLimited(t, err, 5*time.Minute)

	// 清除覆盖后仍按注册表默认值 60 生效（不因缺行失效）。
	clearLoginRateSetting(t, pool, LoginRateNetworkSettingKey)
	_, _, err = s.Login(context.Background(), LoginInput{Identifier: rateNetworkIdentifier, Password: "wrong-password", IP: rateLoweredIP})
	requireRateLimited(t, err, 5*time.Minute)
}

func ptrString(s string) *string { return &s }
