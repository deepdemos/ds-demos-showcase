package httpapi

import (
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgtype"
)

// descriptionExcerpt（契约 DemoSummary.descriptionExcerpt）的截断口径：
// 最多 120 个字符、按 rune 截、不截出半个字、不加省略号、没写简介为 null。
// 这些是纯函数行为，不起数据库就能钉住。

func TestTruncateRunes(t *testing.T) {
	cases := []struct {
		name  string
		in    string
		limit int
		want  string
	}{
		// 快路径：字节长不超 limit，原样返回（同一个字符串，不是拷贝）。
		{"空串", "", 120, ""},
		{"短英文", "hello", 120, "hello"},
		{"短中文", "简介有三行", 120, "简介有三行"},
		// 刚好 120：不截。
		{"刚好 120 个 ASCII", strings.Repeat("a", 120), 120, strings.Repeat("a", 120)},
		{"刚好 120 个汉字", strings.Repeat("汉", 120), 120, strings.Repeat("汉", 120)},
		// 超过 120：截到 120。
		{"121 个汉字", strings.Repeat("汉", 121) + "尾", 120, strings.Repeat("汉", 120)},
		// 字节数超了但字符数没超的中间地带：120 个汉字 360 字节 > 120，不能按字节切。
		{"120 个汉字按字节看超限", strings.Repeat("汉", 120), 120, strings.Repeat("汉", 120)},
		// 多字节字符必须整个保留，不能切出半个字。
		{"表情符号在边界", strings.Repeat("汉", 119) + "🙂🙂", 120, strings.Repeat("汉", 119) + "🙂"},
		{"组合字符后置", strings.Repeat("a", 120) + "汉字", 120, strings.Repeat("a", 120)},
		// limit 为 0：什么都不要。
		{"limit 0", "简介", 0, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := truncateRunes(tc.in, tc.limit)
			if got != tc.want {
				t.Fatalf("truncateRunes(%q, %d) = %q（%d rune），想要 %q（%d rune）",
					tc.in, tc.limit, got, len([]rune(got)), tc.want, len([]rune(tc.want)))
			}
			// 无论输入是什么，结果必须是合法 UTF-8——切出半个字的第一信号就是它失效。
			if !utf8.ValidString(got) {
				t.Fatalf("结果不是合法 UTF-8：%q", got)
			}
			if len([]rune(got)) > tc.limit {
				t.Fatalf("结果 %d rune 超过上限 %d", len([]rune(got)), tc.limit)
			}
			// 契约写明不省略号：结果必须是输入的前缀（截断之外不加东西）。
			if !strings.HasPrefix(tc.in, got) {
				t.Fatalf("结果 %q 不是输入的前缀——截断之外加了东西", got)
			}
		})
	}
}

func TestExcerptOf(t *testing.T) {
	// 没写简介 = null（契约原文），几种「没写」都要给 null：列是 NULL、空串、只有空白字符。
	for name, blank := range map[string]pgtype.Text{
		"NULL":   {},
		"空串":     {String: "", Valid: true},
		"只有换行":   {String: "\n\n", Valid: true},
		"只有全角空格": {String: "　 ", Valid: true},
	} {
		if got := excerptOf(blank); got != nil {
			t.Fatalf("%s 简介应返回 nil，实际 %v", name, *got)
		}
	}

	short := pgtype.Text{String: "一句话简介", Valid: true}
	if got := excerptOf(short); got == nil || *got != short.String {
		t.Fatalf("不超限的简介应原样返回，实际 %v", got)
	}

	long := strings.Repeat("汉", 300)
	got := excerptOf(pgtype.Text{String: long, Valid: true})
	if got == nil {
		t.Fatal("长简介应返回摘要，实际 nil")
	}
	if len([]rune(*got)) != descriptionExcerptMax {
		t.Fatalf("摘要 %d rune，想要 %d", len([]rune(*got)), descriptionExcerptMax)
	}
	if !utf8.ValidString(*got) || !strings.HasPrefix(long, *got) {
		t.Fatalf("摘要不是合法 UTF-8 的前缀：%q", *got)
	}
}
