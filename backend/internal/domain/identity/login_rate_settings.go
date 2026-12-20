package identity

import (
	"context"
	"fmt"
	"log/slog"
	"math/big"
	"strings"
	"time"
)

// 登录限流的两项站点参数（IDN-005，设置域设计 §4.2）。
//
// 它们不是固定安全下限的替代品：login.go 的三层固定阈值始终先执行，
// 这两项只在固定层之上追加 5 分钟窗口的附加门槛，且只能收紧（保存值
// 不得超过 setting_keys.default_value）。默认值只存在注册表里，本文件
// 不保存第二份默认阈值。
const (
	LoginRateAccountSettingKey = "auth.login_rate_account"
	LoginRateNetworkSettingKey = "auth.login_rate_network"

	// loginRateWindow 是两项附加层的统计窗口；与注册表 description 的
	// 「5 分钟内」一致，触发时作为 RetryAfter 写回 Retry-After。
	// 运行手册 §7.11 第 67 条登记。
	loginRateWindow = 5 * time.Minute
)

// loginRateLimits 是本次登录读到的附加限流阈值。0 表示该项不可用
// （注册表行缺失或默认值损坏），对应附加层跳过，固定三层仍生效。
type loginRateLimits struct {
	account int64
	network int64
}

// readLoginRateLimits 每次登录读取两项站点参数的当前生效值。
//
// 用 ListActiveSiteSettings 一次取两键与各自默认值，保证同一快照且只
// 认启用中的键；修改保存后下一次登录立即生效。读取失败时记日志并跳过
// 附加层——附加层是加固，不能因为多读一张表失败而把固定三层也停掉。
// 存量值非法/越界（非正整数、小数、超出 int64、高于默认值）回退注册表
// 默认值，绝不回退成更松的值。
func (s *Service) readLoginRateLimits(ctx context.Context) loginRateLimits {
	if s.q == nil {
		return loginRateLimits{}
	}
	rows, err := s.q.ListActiveSiteSettings(ctx)
	if err != nil {
		slog.Warn("读取登录限流站点参数失败，跳过附加限流层", "err", err)
		return loginRateLimits{}
	}
	var out loginRateLimits
	for _, row := range rows {
		switch row.Key {
		case LoginRateAccountSettingKey:
			out.account = resolveLoginRateLimit(row.Value, row.DefaultValue)
		case LoginRateNetworkSettingKey:
			out.network = resolveLoginRateLimit(row.Value, row.DefaultValue)
		}
	}
	return out
}

// resolveLoginRateLimit 把站点生效值解析成有效阈值。
//
// 默认值本身不可用时返回 0（跳过该附加层）；生效值非法或高于默认值时
// 回退默认值（只能收紧，不能放宽）。
func resolveLoginRateLimit(raw, defaultRaw []byte) int64 {
	def, ok := parseLoginRateInteger(defaultRaw)
	if !ok {
		return 0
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
