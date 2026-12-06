package httpapi

import "testing"

// new_classification 的 payload 形状是契约的一部分：dimension / slug 必填，
// label 缺省用 slug；三字段之外的键一律拒绝，避免提交人以为它被记下了。
func TestNormalizeClassificationPayload(t *testing.T) {
	got, key, err := normalizeClassificationPayload(map[string]interface{}{
		"dimension": "subject",
		"slug":      "霓虹都市",
	})
	if err != nil {
		t.Fatalf("合法 payload 报错: %v", err)
	}
	if key != "subject:霓虹都市" {
		t.Fatalf("去重键 = %q，想要 subject:霓虹都市", key)
	}
	if got["label"] != "霓虹都市" {
		t.Fatalf("缺省 label = %v，想要 slug 兜底", got["label"])
	}

	got, _, err = normalizeClassificationPayload(map[string]interface{}{
		"dimension": "subject",
		"slug":      "霓虹都市",
		"label":     " 赛博都市 ",
	})
	if err != nil {
		t.Fatalf("带 label 的 payload 报错: %v", err)
	}
	if got["label"] != "赛博都市" {
		t.Fatalf("label 未去空白: %v", got["label"])
	}

	for name, payload := range map[string]map[string]interface{}{
		"未登记维度":    {"dimension": "mood", "slug": "x"},
		"缺维度":      {"slug": "x"},
		"缺 slug":   {"dimension": "subject"},
		"多余字段":     {"dimension": "subject", "slug": "x", "scores": []any{}},
		"label 类型": {"dimension": "subject", "slug": "x", "label": 1},
	} {
		if _, _, err := normalizeClassificationPayload(payload); err == nil {
			t.Fatalf("%s：应当报错", name)
		}
	}
}
