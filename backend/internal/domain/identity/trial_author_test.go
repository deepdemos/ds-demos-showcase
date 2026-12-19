package identity

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestNormalizeTrialAuthorUsername(t *testing.T) {
	if got, ok := NormalizeTrialAuthorUsername("  Alice_01  "); !ok || got != "Alice_01" {
		t.Fatalf("合法旧用户名应原样保留: got=%q ok=%v", got, ok)
	}
	if got, ok := NormalizeTrialAuthorUsername("a-b_c"); !ok || got != "a-b_c" {
		t.Fatalf("新版允许的连字符用户名应原样保留: got=%q ok=%v", got, ok)
	}
	// 旧栈用户名可到 32 字符，新版 profiles.username 最多 20；必须得到稳定的 20 字符 slug。
	long := "legacy_author_name_over_twenty"
	first, ok := NormalizeTrialAuthorUsername(long)
	if !ok {
		t.Fatalf("超过 20 字符的旧用户名应生成稳定 slug")
	}
	if len(first) != 20 || !trialAuthorUsernamePattern.MatchString(first) {
		t.Fatalf("超长旧用户名的 slug 应为 20 字符合法形态，got=%q len=%d", first, len(first))
	}
	second, ok := NormalizeTrialAuthorUsername(long)
	if !ok || second != first {
		t.Fatalf("同一旧用户名的 slug 必须稳定: first=%q second=%q ok=%v", first, second, ok)
	}
	other, ok := NormalizeTrialAuthorUsername("legacy_author_name_over_twenty2")
	if !ok || other == first {
		t.Fatalf("不同旧用户名不应映射到同一 slug: first=%q other=%q ok=%v", first, other, ok)
	}
	for _, bad := range []string{"", "ab", "bad name", "中文名", strings.Repeat("a", 33), "bad!name"} {
		if got, ok := NormalizeTrialAuthorUsername(bad); ok {
			t.Fatalf("非法旧用户名 %q 不应被接受，实际映射为 %q", bad, got)
		}
	}
}

func TestTrialAuthorSubDeterministicAndScoped(t *testing.T) {
	sub := TrialAuthorSub("pre", "legacy", "42")
	if len(sub) != 26 {
		t.Fatalf("试迁作者 sub 应为 26 字符，got=%q len=%d", sub, len(sub))
	}
	for _, r := range sub {
		if !(r >= 'A' && r <= 'Z') && !(r >= '2' && r <= '7') {
			t.Fatalf("sub 含 base32 字母表外字符 %q: %s", r, sub)
		}
	}
	if again := TrialAuthorSub("pre", "legacy", "42"); again != sub {
		t.Fatalf("同环境/来源/旧 ID 必须得到同一个 sub: %q != %q", again, sub)
	}
	for _, other := range []string{
		TrialAuthorSub("prod", "legacy", "42"),
		TrialAuthorSub("pre", "other", "42"),
		TrialAuthorSub("pre", "legacy", "43"),
	} {
		if other == sub {
			t.Fatalf("不同环境/来源/旧 ID 不应生成相同 sub: %q", other)
		}
	}
}

func TestNormalizeTrialAuthorDisplayName(t *testing.T) {
	if got, ok := normalizeTrialAuthorDisplayName("旧站昵称"); !ok || got != "旧站昵称" {
		t.Fatalf("合法昵称应保留: got=%q ok=%v", got, ok)
	}
	if _, ok := normalizeTrialAuthorDisplayName(strings.Repeat("名", 50)); !ok {
		t.Fatalf("50 个字符的昵称应接受")
	}
	if _, ok := normalizeTrialAuthorDisplayName(strings.Repeat("名", 51)); ok {
		t.Fatalf("51 个字符的昵称应拒绝")
	}
	for _, bad := range []string{"bad\x00name", string([]byte{0xff, 0xfe})} {
		if _, ok := normalizeTrialAuthorDisplayName(bad); ok {
			t.Fatalf("非法昵称 %q 应拒绝", bad)
		}
	}
}

func TestTrialAuthorConflictJSONHasNoPrivateFields(t *testing.T) {
	res := TrialAuthorImportResult{
		Status: TrialAuthorImportPartial,
		Counts: TrialAuthorImportCounts{Conflicts: 1},
		Conflicts: []TrialAuthorConflict{{
			OldID: "17", Username: "old_name", Reason: "username-taken",
		}},
	}
	raw, err := json.Marshal(res)
	if err != nil {
		t.Fatalf("编码冲突报告失败: %v", err)
	}
	text := string(raw)
	for _, forbidden := range []string{"email", "password", "secret", "session", "token", "ip"} {
		if strings.Contains(text, `"`+forbidden) {
			t.Fatalf("脱敏冲突报告不应含字段 %q: %s", forbidden, text)
		}
	}
	if !strings.Contains(text, `"oldId":"17"`) || !strings.Contains(text, `"reason":"username-taken"`) {
		t.Fatalf("冲突报告缺少定位字段: %s", text)
	}
}
