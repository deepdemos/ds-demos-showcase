package identity

import (
	"strings"
	"testing"
	"time"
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
		name string
		raw  string
		def  string
		want int64
	}{
		{"账户默认值", "30", "30", 30},
		{"网络默认值", "60", "60", 60},
		{"收紧到 1", "1", "30", 1},
		{"收紧到 7", "7", "30", 7},
		{"整数值小数写法", "10.0", "30", 10},
		{"整数值指数写法", "1e1", "30", 10},
		// 只能收紧：高于默认值、非法值或缺失值都回退注册表默认值，绝不放宽。
		{"高于默认值回退", "31", "30", 30},
		{"高于网络默认值回退", "61", "60", 60},
		{"零回退", "0", "30", 30},
		{"负数回退", "-5", "30", 30},
		{"小数回退", "12.5", "30", 30},
		{"高精度小数回退", "1.0000000000000000001", "30", 30},
		{"溢出回退", "99999999999999999999", "30", 30},
		{"字符串回退", `"10"`, "30", 30},
		{"空值回退", "", "30", 30},
		// 注册表默认值本身不可用时该附加层不启用（0），固定三层仍照常执行。
		{"默认值缺失", "10", "", 0},
		{"默认值非法", "10", "0", 0},
		{"默认值非整数", "10", "12.5", 0},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := resolveLoginRateLimit([]byte(tc.raw), []byte(tc.def)); got != tc.want {
				t.Fatalf("resolveLoginRateLimit(%q, %q) = %d, want %d", tc.raw, tc.def, got, tc.want)
			}
		})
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
