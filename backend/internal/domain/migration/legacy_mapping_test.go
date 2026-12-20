package migration

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/entity"
)

type legacyFixtureData struct {
	Demos        []LegacyDemoRef
	Models       []LegacyModelRow
	ModelAliases []LegacyModelAliasRow
	DemoModels   []LegacyDemoModelRow
	Tags         []LegacyTagRow
	DemoTags     []LegacyDemoTagRow
	Tasks        []LegacyTaskRow
	DemoTasks    []LegacyDemoTaskRow
}

func legacyJSONL(t *testing.T, rows any) []byte {
	t.Helper()
	raw, err := json.Marshal(rows)
	if err != nil {
		t.Fatalf("序列化夹具行失败: %v", err)
	}
	var list []json.RawMessage
	if err := json.Unmarshal(raw, &list); err != nil {
		t.Fatalf("反序列化夹具行数组失败: %v", err)
	}
	var out []byte
	for _, row := range list {
		out = append(out, row...)
		out = append(out, '\n')
	}
	return out
}

// writeLegacyMappingPackage 生成完整、可通过 #842 LoadPackage 校验的 #841 incoming/ 合成批次包。
func writeLegacyMappingPackage(t *testing.T, batch string, data legacyFixtureData) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "data"), 0o755); err != nil {
		t.Fatal(err)
	}
	tableRows := []struct {
		name string
		rows []byte
	}{
		{"demos", legacyJSONL(t, data.Demos)},
		{"prompts", nil},
		{"users", nil},
		{"models", legacyJSONL(t, data.Models)},
		{"model_aliases", legacyJSONL(t, data.ModelAliases)},
		{"demo_models", legacyJSONL(t, data.DemoModels)},
		{"tags", legacyJSONL(t, data.Tags)},
		{"demo_tags", legacyJSONL(t, data.DemoTags)},
		{"tasks", legacyJSONL(t, data.Tasks)},
		{"demo_tasks", legacyJSONL(t, data.DemoTasks)},
	}
	emptySum := sha256.Sum256(nil)
	emptySHA := hex.EncodeToString(emptySum[:])
	manifestTables := make([]map[string]any, 0, len(tableRows))
	byTable := map[string]int64{}
	var totalRows int64
	for _, table := range tableRows {
		rows := 0
		if len(table.rows) > 0 {
			rows = 0
			for _, b := range table.rows {
				if b == '\n' {
					rows++
				}
			}
		}
		spec := map[string]any{
			"name": table.name, "columns": []string{"id"}, "rows": rows, "bytes": len(table.rows),
			"sha256": emptySHA, "archivePath": nil,
		}
		if rows > 0 {
			if err := os.WriteFile(filepath.Join(dir, "data", table.name+".jsonl"), table.rows, 0o644); err != nil {
				t.Fatal(err)
			}
			sum := sha256.Sum256(table.rows)
			spec["sha256"] = hex.EncodeToString(sum[:])
			spec["archivePath"] = "data/" + table.name + ".jsonl"
		}
		manifestTables = append(manifestTables, spec)
		byTable[table.name] = int64(rows)
		totalRows += int64(rows)
	}
	snap := func(label string) map[string]any {
		sum := sha256.Sum256([]byte(label))
		return map[string]any{
			"label": label, "capturedAt": "2026-12-20T00:00:00Z", "size": 1,
			"sha256": hex.EncodeToString(sum[:]),
		}
	}
	files := map[string]any{"count": 0, "bytes": 0, "digest": emptySHA, "entries": []any{}}
	manifest := map[string]any{
		"format": "legacy-export-manifest/v1", "batch": batch,
		"createdAt": "2026-12-20T00:00:00Z", "allowlistVersion": "old-stack-docs-v3",
		"source": map[string]any{
			"capturedAt": "2026-12-20T00:00:00Z", "journalMode": "wal", "walPresent": true,
			"walSizeAtCapture": 0, "first": snap("first"), "second": snap("second"),
		},
		"tables":       manifestTables,
		"files":        files,
		"quarantine":   map[string]any{"count": 0},
		"missingFiles": []any{},
		"skipped": map[string]any{
			"items": 0, "byReason": map[string]any{}, "filesystem": []any{}, "demos": []any{}, "tables": []any{},
		},
		"recheck": map[string]any{"changes": []any{}, "appeared": []any{}, "summary": map[string]any{}},
		"summary": map[string]any{
			"candidateWorks": byTable["demos"], "exportedWorks": byTable["demos"], "quarantinedWorks": 0,
			"excludedDemos": 0,
			"tables":        map[string]any{"count": len(tableRows), "rows": totalRows, "byTable": byTable},
			"files":         map[string]any{"count": 0, "bytes": 0, "digest": emptySHA},
		},
	}
	raw, err := json.Marshal(manifest)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "manifest.json"), raw, 0o644); err != nil {
		t.Fatal(err)
	}
	return dir
}

func legacyPendingSum(c *LegacyCounts) int {
	return c.Models.Pending + c.ModelAliases.Pending + c.ModelTags.Pending + c.Classifications.Pending +
		c.Tasks.Pending + c.ModelClaims.Pending + c.ClassificationClaims.Pending + c.TaskClaims.Pending +
		c.TagClaims.Pending + c.ModelHints.Pending
}

func TestLegacyTitleKeyMatchesEntity(t *testing.T) {
	samples := []string{
		"画一个3D坦克！", "画一个3D坦克...", "  用 C++ 写一个排序  ", "GPT-4o", "GPT 4o",
		"《画一个3D坦克》", "Ｆｕｌｌ　Ｗｉｄｔｈ", "",
	}
	for _, s := range samples {
		if got, want := legacyTitleKey(s), entity.TitleKey(s); got != want {
			t.Fatalf("TitleKey(%q)=%q，运行时=%q", s, got, want)
		}
		if got, want := legacyTitleNorm(s), entity.TitleNorm(s); got != want {
			t.Fatalf("TitleNorm(%q)=%q，运行时=%q", s, got, want)
		}
	}
}

func TestExtractLegacyEntitiesFromValidatedPackage(t *testing.T) {
	dir := writeLegacyMappingPackage(t, "batch-843-unit", legacyFixtureData{
		Demos:        []LegacyDemoRef{{ID: "1", Slug: "alpha", Title: "Alpha", ModelHint: "hint"}},
		Models:       []LegacyModelRow{{ID: "7", Slug: "m-seven", Name: "Model Seven", Status: "active", Resolution: "exact"}},
		ModelAliases: []LegacyModelAliasRow{{Alias: "seven", ModelID: "7"}},
		DemoModels:   []LegacyDemoModelRow{{DemoID: "1", ModelID: "7"}},
		Tags:         []LegacyTagRow{{ID: "9", Key: "type", Value: "game"}},
		DemoTags:     []LegacyDemoTagRow{{DemoID: "1", TagID: "9"}},
		Tasks:        []LegacyTaskRow{{ID: "3", Slug: "task-three", Title: "题目三", Status: "active"}},
		DemoTasks:    []LegacyDemoTaskRow{{DemoID: "1", TaskID: "3"}},
	})
	pkg, err := LoadPackage(dir)
	if err != nil {
		t.Fatalf("LoadPackage: %v", err)
	}
	if !pkg.Complete {
		t.Fatalf("合成批次包应完整: %v", pkg.CompletenessReasons)
	}
	src, err := ExtractLegacyEntities(pkg)
	if err != nil {
		t.Fatalf("ExtractLegacyEntities: %v", err)
	}
	if len(src.Demos) != 1 || len(src.Models) != 1 || len(src.ModelAliases) != 1 ||
		len(src.DemoModels) != 1 || len(src.Tags) != 1 || len(src.DemoTags) != 1 ||
		len(src.Tasks) != 1 || len(src.DemoTasks) != 1 {
		t.Fatalf("多实体抽取结果不完整: %+v", src)
	}
	if src.Models[0].ID.String() != "7" || src.Models[0].Slug != "m-seven" ||
		src.Tags[0].Key != "type" || src.Tasks[0].Title != "题目三" ||
		src.Demos[0].ModelHint != "hint" || src.EntityCount() != 8 {
		t.Fatalf("抽取字段不符合预期: %+v", src)
	}
	// 不完整包（缺第二快照）由引擎在映射前拒绝，不会进入抽取/写入。
	_ = os.WriteFile(filepath.Join(dir, "manifest.json"), []byte(`{"format":"legacy-export-manifest/v1","batch":"x"}`), 0o644)
	bad, err := LoadPackage(dir)
	if err != nil {
		t.Fatalf("LoadPackage 应返回不完整结果而非解码错误: %v", err)
	}
	if bad.Complete {
		t.Fatal("不完整清单不应判定为完整")
	}
}
