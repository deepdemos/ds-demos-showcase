package identity

import (
	"context"
	"fmt"
	"log/slog"
	"math/big"
	"strings"
	"time"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// 登录限流的两项站点参数（IDN-005，设置域设计 §4.2）。
//
// 它们不是固定安全下限的替代品：login.go 的三层固定阈值始终先执行，
// 这两项只在固定层之上追加 5 分钟窗口的附加门槛，且只能收紧（保存值
// 不得超过 setting_keys.default_value）。
//
// 默认值来源：正常路径只读 setting_keys.default_value，本文件不保存第二份
// 默认阈值；但按 HXHndj 已确认口径（#799），读取设置失败、setting_keys 行
// 缺失/停用或 default_value 损坏时必须回退 fail-safe 默认 30/60 生效，绝不
// 跳过附加层或放宽。下面两个 fail-safe 常量是设置域设计 §1.2「默认值只写
// 一次」的唯一例外，只用于这些异常路径，正常读取/保存校验仍以注册表为准。
const (
	LoginRateAccountSettingKey = "auth.login_rate_account"
	LoginRateNetworkSettingKey = "auth.login_rate_network"

	loginRateAccountFailSafeDefault int64 = 30
	loginRateNetworkFailSafeDefault int64 = 60

	// loginRateWindow 是两项附加层的统计窗口；与注册表 description 的
	// 「5 分钟内」一致，触发时作为 RetryAfter 写回 Retry-After。
	// 运行手册 §7.11 第 67 条登记。
	loginRateWindow = 5 * time.Minute
)

// loginRateLimits 是本次登录读到的附加限流阈值。readLoginRateLimits 在任何
// 异常路径都返回正阈值（fail-safe 30/60），不会返回 0 来跳过附加层。
type loginRateLimits struct {
	account int64
	network int64
}

func defaultLoginRateLimits() loginRateLimits {
	return loginRateLimits{
		account: loginRateAccountFailSafeDefault,
		network: loginRateNetworkFailSafeDefault,
	}
}

// readLoginRateLimits 每次登录读取两项站点参数的当前生效值。
//
// 用 ListActiveSiteSettings 一次取两键与各自默认值，保证同一快照且只认
// 启用中的键；修改保存后下一次登录立即生效。异常路径按已确认口径回退
// fail-safe 默认 30/60（绝不跳过附加层或放宽）：
//   - ListActiveSiteSettings 读取失败（含测试注入失败）：两项均回退 30/60；
//   - setting_keys 行缺失或 is_active=false：缺失/停用的那一项回退 30/60；
//   - setting_keys.default_value 缺失/非法/损坏：该项回退 30/60；
//   - site_settings 存量值非法/越界/类型不符（注册表默认值正常）：回退注册表默认值。
//
// 正常路径的默认值仍只来自 setting_keys.default_value；fail-safe 常量只覆盖
// 上述异常路径（设置域设计 §1.2 / §4.2）。
func (s *Service) readLoginRateLimits(ctx context.Context) loginRateLimits {
	out := defaultLoginRateLimits()
	var rows []store.ListActiveSiteSettingsRow
	var err error
	switch {
	case s.listActiveSiteSettings != nil:
		rows, err = s.listActiveSiteSettings(ctx)
	case s.q != nil:
		rows, err = s.q.ListActiveSiteSettings(ctx)
	default:
		slog.Warn("设置查询未接线，登录限流附加层回退 fail-safe 默认阈值",
			"account", loginRateAccountFailSafeDefault, "network", loginRateNetworkFailSafeDefault)
		return out
	}
	if err != nil {
		slog.Warn("读取登录限流站点参数失败，回退 fail-safe 默认阈值",
			"err", err, "account", loginRateAccountFailSafeDefault, "network", loginRateNetworkFailSafeDefault)
		return out
	}
	for _, row := range rows {
		switch row.Key {
		case LoginRateAccountSettingKey:
			out.account = resolveLoginRateLimit(row.Value, row.DefaultValue, loginRateAccountFailSafeDefault)
		case LoginRateNetworkSettingKey:
			out.network = resolveLoginRateLimit(row.Value, row.DefaultValue, loginRateNetworkFailSafeDefault)
		}
	}
	return out
}

// resolveLoginRateLimit 把站点生效值解析成有效阈值。
//
// 注册表默认值可用时，生效值非法或高于默认值都回退该默认值（只能收紧，
// 不能放宽）；注册表默认值本身损坏/缺失时回退 fail-safe 默认 30/60，绝不
// 跳过附加层。
func resolveLoginRateLimit(raw, defaultRaw []byte, failSafe int64) int64 {
	def, ok := parseLoginRateInteger(defaultRaw)
	if !ok {
		return failSafe
	}
	val, ok := parseLoginRateInteger(raw)
	if !ok || val > def {
		return def
	}
	return val
}

// ValidateLoginRateSettingValue 校验登录限流站点参数的保存值，供管理端
// 保存前拦截（PUT /api/v1/admin/settings）。
//
// 两项参数只能是正整数且不超过注册表默认值（只能收紧）。上限直接用
// setting_keys.default_value 的原始值，不在 Go 代码里复制一份默认阈值。
// 按原始 JSON 数值字节精确校验，先于 float64 舍入，与 #797 上传上限同口径。
func ValidateLoginRateSettingValue(key string, raw, defaultValue []byte) error {
	if key != LoginRateAccountSettingKey && key != LoginRateNetworkSettingKey {
		return nil
	}
	upper, ok := parseLoginRateInteger(defaultValue)
	if !ok {
		return fmt.Errorf("%s 的注册表默认值不是正整数，无法校验", key)
	}
	value, ok := parseLoginRateInteger(raw)
	if !ok {
		return fmt.Errorf("%s 必须是正整数（只能收紧，不能放宽）", key)
	}
	if value > upper {
		return fmt.Errorf("%s 只能收紧，不能超过默认值 %d", key, upper)
	}
	return nil
}

// parseLoginRateInteger 按原始 JSON 数字字面量精确解析正整数。
//
// 不能先解成 float64：1.0000000000000000001 会被舍入成 1 而绕过整数
// 校验；先校验十进制数字语法，再用 big.Rat 精确判定整数与 int64 范围。
func parseLoginRateInteger(raw []byte) (int64, bool) {
	s := strings.TrimSpace(string(raw))
	if s == "" || !isDecimalNumberLiteral(s) {
		return 0, false
	}
	r, ok := new(big.Rat).SetString(s)
	if !ok || r.Sign() <= 0 || !r.IsInt() || !r.Num().IsInt64() {
		return 0, false
	}
	return r.Num().Int64(), true
}

// isDecimalNumberLiteral 只接受十进制数字、小数与 e/E 指数（不允许分数、
// 十六进制等 big.Rat 也接受但 JSON number 不会出现的写法）。
func isDecimalNumberLiteral(s string) bool {
	i := 0
	if i < len(s) && (s[i] == '+' || s[i] == '-') {
		i++
	}
	digits := 0
	for i < len(s) && s[i] >= '0' && s[i] <= '9' {
		i++
		digits++
	}
	if digits == 0 {
		return false
	}
	if i < len(s) && s[i] == '.' {
		i++
		frac := 0
		for i < len(s) && s[i] >= '0' && s[i] <= '9' {
			i++
			frac++
		}
		if frac == 0 {
			return false
		}
	}
	if i < len(s) && (s[i] == 'e' || s[i] == 'E') {
		i++
		if i < len(s) && (s[i] == '+' || s[i] == '-') {
			i++
		}
		exp := 0
		for i < len(s) && s[i] >= '0' && s[i] <= '9' {
			i++
			exp++
		}
		if exp == 0 {
			return false
		}
	}
	return i == len(s)
}
