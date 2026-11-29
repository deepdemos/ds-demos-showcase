package catalog

import (
	"encoding/json"
	"testing"
)

func TestParsePreservesUnknownSourceFields(t *testing.T) {
	entries, err := Parse([]byte(`{"deepseek":{"models":{"deepseek-v3":{"id":"deepseek-v3","name":"DeepSeek V3","license":"Apache-2.0","future":{"enabled":true},"retries":3}}}}`))
	if err != nil {
		t.Fatalf("解析上游 JSON 失败: %v", err)
	}
	if len(entries) != 1 {
		t.Fatalf("条目数 = %d，想要 1", len(entries))
	}
	var got map[string]any
	if err := json.Unmarshal([]byte(entries[0].RawJSON), &got); err != nil {
		t.Fatalf("保存的源 JSON 不是合法 JSON: %v", err)
	}
	if entries[0].License != "Apache-2.0" {
		t.Fatalf("解析后的许可证 = %q，想要 Apache-2.0", entries[0].License)
	}
	if got["future"] == nil || got["retries"] != float64(3) {
		t.Fatalf("源 JSON 未知字段被裁剪：%s", entries[0].RawJSON)
	}
	want := `{"id":"deepseek-v3","name":"DeepSeek V3","license":"Apache-2.0","future":{"enabled":true},"retries":3}`
	if entries[0].RawJSON != want {
		t.Fatalf("原始片段不是字节级保留:\n%s\n想要:\n%s", entries[0].RawJSON, want)
	}
}
