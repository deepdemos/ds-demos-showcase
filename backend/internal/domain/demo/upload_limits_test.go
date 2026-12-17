package demo

import (
	"encoding/json"
	"strconv"
	"strings"
	"testing"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/platform/storage"
)

func int64Ptr(v int64) *int64 { return &v }

func TestParseUploadSettingMiB(t *testing.T) {
	okCases := map[string]int64{
		"200":   200,
		" 1 ":   1,
		"200.0": 200,
		"2e2":   200,
		strconv.FormatInt(maxUploadSettingMiB, 10): maxUploadSettingMiB,
	}
	for raw, want := range okCases {
		got, err := parseUploadSettingMiB(raw)
		if err != nil {
			t.Fatalf("parseUploadSettingMiB(%q) 返回错误：%v", raw, err)
		}
		if got != want {
			t.Fatalf("parseUploadSettingMiB(%q) = %d，想要 %d", raw, got, want)
		}
	}

	badCases := []string{
		"",
		"   ",
		"abc",
		"NaN",
		"Inf",
		"0",
		"-1",
		"12.5",
		"0.5",
		"1.0000000000000000001",
		"0.99999999999999999",
		strconv.FormatInt(maxUploadSettingMiB+1, 10),
		"999999999999999999999999999999",
		"1/2",
		"0x10",
	}
	for _, raw := range badCases {
		if got, err := parseUploadSettingMiB(raw); err == nil {
			t.Fatalf("parseUploadSettingMiB(%q) 应拒绝，实际返回 %d", raw, got)
		}
	}
}

func TestValidateUploadSettingValue(t *testing.T) {
	for _, key := range []string{UploadPackageSettingKey, UploadExtractedSettingKey} {
		okCases := []string{"1", "200", "200.0", "2e2", strconv.FormatInt(maxUploadSettingMiB, 10)}
		for _, raw := range okCases {
			if err := ValidateUploadSettingValue(key, json.RawMessage(raw)); err != nil {
				t.Fatalf("%s=%s 应合法，实际 %v", key, raw, err)
			}
		}
		badCases := []string{
			"0", "-1", "-200", "12.5", "0.5",
			// 贴近整数的非整数字面量：float64 会舍入成 1，必须按原始字面量拒绝。
			"1.0000000000000000001", "0.99999999999999999",
			"1e30", "99999999999999999999",
			`"200"`, "true", "null", "abc", "",
		}
		for _, raw := range badCases {
			if err := ValidateUploadSettingValue(key, json.RawMessage(raw)); err == nil {
				t.Fatalf("%s=%s 应被拒绝", key, raw)
			}
		}
	}
	// 其它键不走上传上限约束，避免误伤 12.5 这类合法 number。
	if err := ValidateUploadSettingValue("demo.auto_approve", json.RawMessage("true")); err != nil {
		t.Fatalf("非上传键不该被校验：%v", err)
	}
	if err := ValidateUploadSettingValue("collection.max_items", json.RawMessage("12.5")); err != nil {
		t.Fatalf("非上传键不该被校验：%v", err)
	}
}

func TestResolveUploadLimitsPriority(t *testing.T) {
	baseLimits := storage.DefaultLimits()
	base := UploadLimits{MaxPackageBytes: 200 << 20, Extract: baseLimits}

	t.Run("未配置保留部署与安全上限", func(t *testing.T) {
		got := resolveUploadLimits(base, nil, nil)
		if got.MaxPackageBytes != 200<<20 || got.Extract.MaxUncompressed != 500<<20 {
			t.Fatalf("未配置应保留基线上限，实际 %+v", got)
		}
	})

	t.Run("站点值可收紧", func(t *testing.T) {
		got := resolveUploadLimits(base, int64Ptr(50), int64Ptr(120))
		if got.MaxPackageBytes != 50<<20 {
			t.Fatalf("MaxPackageBytes = %d，想要 50 MiB", got.MaxPackageBytes)
		}
		if got.Extract.MaxUncompressed != 120<<20 {
			t.Fatalf("MaxUncompressed = %d，想要 120 MiB", got.Extract.MaxUncompressed)
		}
		if got.Extract.MaxMembers != baseLimits.MaxMembers || got.Extract.MaxRatio != baseLimits.MaxRatio ||
			got.Extract.RatioMinBytes != baseLimits.RatioMinBytes {
			t.Fatalf("其余解压安全闸不该被站点值改动：%+v", got.Extract)
		}
	})

	t.Run("站点值不能突破部署上限与解压安全硬上限", func(t *testing.T) {
		got := resolveUploadLimits(base, int64Ptr(300), int64Ptr(999))
		if got.MaxPackageBytes != 200<<20 {
			t.Fatalf("部署上限被突破：MaxPackageBytes = %d", got.MaxPackageBytes)
		}
		if got.Extract.MaxUncompressed != 500<<20 {
			t.Fatalf("安全硬上限被突破：MaxUncompressed = %d", got.Extract.MaxUncompressed)
		}
	})

	t.Run("部署上限低于站点默认值", func(t *testing.T) {
		deploy := UploadLimits{MaxPackageBytes: 10 << 20, Extract: baseLimits}
		got := resolveUploadLimits(deploy, int64Ptr(200), int64Ptr(500))
		if got.MaxPackageBytes != 10<<20 {
			t.Fatalf("MaxPackageBytes = %d，想要部署上限 10 MiB", got.MaxPackageBytes)
		}
	})
}

func TestValidateUploadSettingValueErrorMentionsKeyAndPositiveInteger(t *testing.T) {
	err := ValidateUploadSettingValue(UploadExtractedSettingKey, json.RawMessage("0"))
	if err == nil {
		t.Fatal("0 应被拒绝")
	}
	for _, want := range []string{UploadExtractedSettingKey, "正整数"} {
		if !strings.Contains(err.Error(), want) {
			t.Fatalf("错误信息应包含 %q，实际 %q", want, err.Error())
		}
	}
}
