package identity

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

func TestParseLoginRateInteger(t *testing.T) {
	cases := []struct {
		raw  string
		want int64
		ok   bool
	}{
		{"1", 1, true},
		{"30", 30, true},
		{"60", 60, true},
		{"30.0", 30, true},
		{"1e1", 10, true},
		{" 7 ", 7, true},
		{"0", 0, false},
		{"-1", 0, false},
		{"12.5", 0, false},
		// 贴近整数的高精度字面量不能先舍入成 1 再通过整数校验。
		{"1.0000000000000000001", 0, false},
		{"0.99999999999999999", 0, false},
		{"99999999999999999999", 0, false},
		{"1e30", 0, false},
		{"1e-1", 0, false},
		{"", 0, false},
		{"1/2", 0, false},
		{"0x10", 0, false},
		{"1e", 0, false},
		{".5", 0, false},
		{"5.", 0, false},
		{`"30"`, 0, false},
		{"true", 0, false},
		{"null", 0, false},
		{"{}", 0, false},
		{"[1]", 0, false},
	}
	for _, tc := range cases {
		got, ok := parseLoginRateInteger([]byte(tc.raw))
		if got != tc.want || ok != tc.ok {
			t.Errorf("parseLoginRateInteger(%q) = (%d, %v), want (%d, %v)", tc.raw, got, ok, tc.want, tc.ok)
		}
	}
}

func TestResolveLoginRateLimit(t *testing.T) {
	cases := []struct {
		name     string
		raw      string
		def      string
		failSafe int64
		want     int64
	}{
		{"账户默认值", "30", "30", 30, 30},
		{"网络默认值", "60", "60", 60, 60},
		{"收紧到 1", "1", "30", 30, 1},
		{"收紧到 7", "7", "30", 30, 7},
		{"整数值小数写法", "10.0", "30", 30, 10},
		{"整数值指数写法", "1e1", "30", 30, 10},
		// 只能收紧：高于默认值、非法值或缺失值都回退注册表默认值，绝不放宽。
		{"高于默认值回退", "31", "30", 30, 30},
		{"高于网络默认值回退", "61", "60", 60, 60},
		{"零回退", "0", "30", 30, 30},
		{"负数回退", "-5", "30", 30, 30},
		{"小数回退", "12.5", "30", 30, 30},
		{"高精度小数回退", "1.0000000000000000001", "30", 30, 30},
		{"溢出回退", "99999999999999999999", "30", 30, 30},
		{"字符串回退", `"10"`, "30", 30, 30},
		{"空值回退", "", "30", 30, 30},
		// 注册表默认值本身损坏/缺失时回退 fail-safe 默认 30/60，不再返回 0 跳过附加层。
		{"账户默认值缺失回退 fail-safe", "10", "", 30, 30},
		{"账户默认值 0 回退 fail-safe", "10", "0", 30, 30},
		{"账户默认值小数回退 fail-safe", "10", "12.5", 30, 30},
		{"账户默认值负数回退 fail-safe", "10", "-1", 30, 30},
		{"网络默认值缺失回退 fail-safe 60", "10", "", 60, 60},
		{"网络默认值损坏回退 fail-safe 60", "10", "0", 60, 60},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := resolveLoginRateLimit([]byte(tc.raw), []byte(tc.def), tc.failSafe); got != tc.want {
				t.Fatalf("resolveLoginRateLimit(%q, %q, %d) = %d, want %d", tc.raw, tc.def, tc.failSafe, got, tc.want)
			}
		})
	}
}

func TestDefaultLoginRateLimits(t *testing.T) {
	got := defaultLoginRateLimits()
	if loginRateAccountFailSafeDefault != 30 || loginRateNetworkFailSafeDefault != 60 {
		t.Fatalf("fail-safe 默认常量 = %d/%d，想要 30/60", loginRateAccountFailSafeDefault, loginRateNetworkFailSafeDefault)
	}
	if got.account != 30 || got.network != 60 {
		t.Fatalf("defaultLoginRateLimits() = %+v，想要 30/60", got)
	}
}

func TestReadLoginRateLimitsFailSafe(t *testing.T) {
	row := func(key, value, def string) store.ListActiveSiteSettingsRow {
		return store.ListActiveSiteSettingsRow{Key: key, Value: []byte(value), DefaultValue: []byte(def)}
	}
	cases := []struct {
		name string
		rows []store.ListActiveSiteSettingsRow
		err  error
		want loginRateLimits
	}{
		{
			name: "查询失败回退 fail-safe 30/60",
			err:  errors.New("settings query failed"),
			want: loginRateLimits{account: 30, network: 60},
		},
		{
			name: "注册表行缺失回退 fail-safe 30/60",
			rows: nil,
			want: loginRateLimits{account: 30, network: 60},
		},
		{
			name: "注册表默认值损坏回退 fail-safe 30/60",
			rows: []store.ListActiveSiteSettingsRow{
				row(LoginRateAccountSettingKey, "10", "0"),
				row(LoginRateNetworkSettingKey, "20", "12.5"),
			},
			want: loginRateLimits{account: 30, network: 60},
		},
		{
			name: "正常读取覆盖值",
			rows: []store.ListActiveSiteSettingsRow{
				row(LoginRateAccountSettingKey, "10", "30"),
				row(LoginRateNetworkSettingKey, "20", "60"),
			},
			want: loginRateLimits{account: 10, network: 20},
		},
		{
			name: "存量越界回退注册表默认值",
			rows: []store.ListActiveSiteSettingsRow{
				row(LoginRateAccountSettingKey, "31", "30"),
				row(LoginRateNetworkSettingKey, "61", "60"),
			},
			want: loginRateLimits{account: 30, network: 60},
		},
		{
			name: "仅缺一个键时只回退该键",
			rows: []store.ListActiveSiteSettingsRow{
				row(LoginRateNetworkSettingKey, "20", "60"),
			},
			want: loginRateLimits{account: 30, network: 20},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			s := &Service{
				listActiveSiteSettings: func(context.Context) ([]store.ListActiveSiteSettingsRow, error) {
					return tc.rows, tc.err
				},
			}
			if got := s.readLoginRateLimits(context.Background()); got != tc.want {
				t.Fatalf("readLoginRateLimits() = %+v, want %+v", got, tc.want)
			}
		})
	}
}

func TestReadLoginRateLimitsUnwiredFallsBackToDefaults(t *testing.T) {
	var s Service
	got := s.readLoginRateLimits(context.Background())
	if got != (loginRateLimits{account: 30, network: 60}) {
		t.Fatalf("未接线 Service 应回退 fail-safe 30/60，实际 %+v", got)
	}
}

func TestValidateLoginRateSettingValue(t *testing.T) {
	okCases := []struct {
		name string
		key  string
		raw  string
		def  string
	}{
		{"账户默认上限", LoginRateAccountSettingKey, "30", "30"},
		{"账户收紧", LoginRateAccountSettingKey, "1", "30"},
		{"账户整数值小数", LoginRateAccountSettingKey, "20.0", "30"},
		{"网络默认上限", LoginRateNetworkSettingKey, "60", "60"},
		{"网络收紧", LoginRateNetworkSettingKey, "20", "60"},
		{"非登录限流键不拦", "demo.upload_package_mib", "anything", "30"},
	}
	for _, tc := range okCases {
		t.Run(tc.name, func(t *testing.T) {
			if err := ValidateLoginRateSettingValue(tc.key, []byte(tc.raw), []byte(tc.def)); err != nil {
				t.Fatalf("ValidateLoginRateSettingValue(%s, %q, %q) = %v, want nil", tc.key, tc.raw, tc.def, err)
			}
		})
	}

	badCases := []struct {
		name   string
		key    string
		raw    string
		def    string
		needle string
	}{
		{"账户 0", LoginRateAccountSettingKey, "0", "30", "正整数"},
		{"账户负数", LoginRateAccountSettingKey, "-1", "30", "正整数"},
		{"账户小数", LoginRateAccountSettingKey, "12.5", "30", "正整数"},
		{"账户高精度小数", LoginRateAccountSettingKey, "1.0000000000000000001", "30", "正整数"},
		{"账户溢出", LoginRateAccountSettingKey, "99999999999999999999", "30", "正整数"},
		{"账户超默认值", LoginRateAccountSettingKey, "31", "30", "默认值 30"},
		{"账户字符串", LoginRateAccountSettingKey, `"10"`, "30", "正整数"},
		{"账户 null", LoginRateAccountSettingKey, "null", "30", "正整数"},
		{"网络 0", LoginRateNetworkSettingKey, "0", "60", "正整数"},
		{"网络小数", LoginRateNetworkSettingKey, "60.5", "60", "正整数"},
		{"网络超默认值", LoginRateNetworkSettingKey, "61", "60", "默认值 60"},
		{"注册表默认值损坏", LoginRateAccountSettingKey, "10", "0", "注册表默认值"},
	}
	for _, tc := range badCases {
		t.Run(tc.name, func(t *testing.T) {
			err := ValidateLoginRateSettingValue(tc.key, []byte(tc.raw), []byte(tc.def))
			if err == nil {
				t.Fatalf("ValidateLoginRateSettingValue(%s, %q, %q) = nil, want error", tc.key, tc.raw, tc.def)
			}
			if !strings.Contains(err.Error(), tc.needle) {
				t.Fatalf("error = %q, want contains %q", err.Error(), tc.needle)
			}
		})
	}
}

func TestLoginRateWindowConstant(t *testing.T) {
	if loginRateWindow != 5*time.Minute || loginRateWindow.Seconds() != 300 {
		t.Fatalf("loginRateWindow = %v, want 5m / 300s", loginRateWindow)
	}
}
