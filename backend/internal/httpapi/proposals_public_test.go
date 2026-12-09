package httpapi

import "testing"

// new_classification 的 payload 形状是契约的一部分：dimension / slug 必填，
// label 缺省用 slug；三字段之外的键一律拒绝，避免提交人以为它被记下了。
//
// **维度存在与否、open 还是 fixed 不在这里验**：那是 GetClassificationDimensionMode
// 一处的事，拒绝的形状见 proposals_public_integration_test.go 的
// TestIntegrationSubmitProposalNewClassification（未登记维度 400、fixed 维度 422）。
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

	// 归一化只折大小写与首尾空白：中文题材的 slug 原样保留，ASCII 折成小写，
	// 去重键跟着走 —— 键与入库值的归一化必须是同一份，否则同一个词会提两次。
	got, key, err = normalizeClassificationPayload(map[string]interface{}{
		"dimension": "subject",
		"slug":      "  Neon-City  ",
	})
	if err != nil {
		t.Fatalf("大小写混排的 slug 报错: %v", err)
	}
	if got["slug"] != "neon-city" || key != "subject:neon-city" {
		t.Fatalf("slug = %v key = %q，想要都折成小写", got["slug"], key)
	}

	for name, payload := range map[string]map[string]interface{}{
		"缺维度":      {"slug": "x"},
		"缺 slug":   {"dimension": "subject"},
		"多余字段":     {"dimension": "subject", "slug": "x", "scores": []any{}},
		"label 类型": {"dimension": "subject", "slug": "x", "label": 1},
		// 冒号是去重键 `dimension:slug` 的分隔符；空白与控制字符会让同一个分类
		// 在库里长出两个写法。三种都不收。
		"slug 带冒号":   {"dimension": "subject", "slug": "CS:GO"},
		"slug 带空白":   {"dimension": "subject", "slug": "霓虹 都市"},
		"slug 带换行":   {"dimension": "subject", "slug": "霓虹\n都市"},
		"slug 带控制字符": {"dimension": "subject", "slug": "霓虹\u0007都市"},
		"slug 只有空白":  {"dimension": "subject", "slug": "   "},
	} {
		if _, _, err := normalizeClassificationPayload(payload); err == nil {
			t.Fatalf("%s：应当报错", name)
		}
	}
}
