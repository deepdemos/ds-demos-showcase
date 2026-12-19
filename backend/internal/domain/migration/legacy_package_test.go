package migration

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/entity"
)

type legacyFixtureData struct {
	Demos        []LegacyDemoRow
	Prompts      []map[string]any
	Users        []map[string]any
	Models       []LegacyModelRow
	ModelAliases []LegacyModelAliasRow
	DemoModels   []LegacyDemoModelRow
	Tags         []LegacyTagRow
	DemoTags     []LegacyDemoTagRow
	Tasks        []LegacyTaskRow
	DemoTasks    []LegacyDemoTaskRow
}

func legacyMarshalRows(t *testing.T, rows any) [][]byte {
	t.Helper()
	raw, err := json.Marshal(rows)
	if err != nil {
		t.Fatalf("序列化夹具行失败: %v", err)
	}
	var list []json.RawMessage
	if err := json.Unmarshal(raw, &list); err != nil {
		t.Fatalf("反序列化夹具行数组失败: %v", err)
	}
	out := make([][]byte, 0, len(list))
	for _, row := range list {
		out = append(out, []byte(row))
	}
	return out
}

func writeLegacyFixture(t *testing.T, batch string, data legacyFixtureData) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "data"), 0o755); err != nil {
		t.Fatal(err)
	}
	tables := []struct {
		name string
		rows [][]byte
	}{
		{"demos", legacyMarshalRows(t, data.Demos)},
		{"prompts", legacyMarshalRows(t, data.Prompts)},
		{"users", legacyMarshalRows(t, data.Users)},
		{"models", legacyMarshalRows(t, data.Models)},
		{"model_aliases", legacyMarshalRows(t, data.ModelAliases)},
		{"demo_models", legacyMarshalRows(t, data.DemoModels)},
		{"tags", legacyMarshalRows(t, data.Tags)},
		{"demo_tags", legacyMarshalRows(t, data.DemoTags)},
		{"tasks", legacyMarshalRows(t, data.Tasks)},
		{"demo_tasks", legacyMarshalRows(t, data.DemoTasks)},
	}
	manifestTables := make([]map[string]any, 0, len(tables))
	for _, table := range tables {
		spec := map[string]any{"name": table.name, "rows": len(table.rows), "bytes": 0, "sha256": legacyDigestBytes(nil)}
		if len(table.rows) > 0 {
			var buf []byte
			for _, row := range table.rows {
				buf = append(buf, row...)
				buf = append(buf, '\n')
			}
			if err := os.WriteFile(filepath.Join(dir, "data", table.name+".jsonl"), buf, 0o644); err != nil {
				t.Fatal(err)
			}
			sum := sha256.Sum256(buf)
			spec["bytes"] = len(buf)
			spec["sha256"] = hex.EncodeToString(sum[:])
			spec["archivePath"] = "data/" + table.name + ".jsonl"
		}
		manifestTables = append(manifestTables, spec)
	}
	manifest := map[string]any{
		"format":           legacyManifestFormat,
		"batch":            batch,
		"createdAt":        "2026-12-20T00:00:00Z",
		"allowlistVersion": "old-stack-docs-v3",
		"tables":           manifestTables,
	}
	raw, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "manifest.json"), raw, 0o644); err != nil {
		t.Fatal(err)
	}
	return dir
}

func TestLegacyTitleKeyMatchesEntity(t *testing.T) {
	samples := []string{
		"画一个3D坦克！",
		"画一个3D坦克...",
		"  用 C++ 写一个排序  ",
		"GPT-4o",
		"GPT 4o",
		"《画一个3D坦克》",
		"Ｆｕｌｌ　Ｗｉｄｔｈ",
		"",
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

func TestLoadLegacyPackageCompleteAndRejectsTamper(t *testing.T) {
	dir := writeLegacyFixture(t, "batch-001", legacyFixtureData{
		Demos:  []LegacyDemoRow{{ID: "1", Slug: "demo-one", Title: "作品一", ModelHint: "hint"}},
		Models: []LegacyModelRow{{ID: "7", Slug: "m-seven", Name: "Model Seven", Status: "active", Resolution: "exact"}},
		Tasks:  []LegacyTaskRow{{ID: "3", Slug: "task-three", Title: "题目三", Status: "active"}},
		Tags:   []LegacyTagRow{{ID: "9", Key: "type", Value: "game"}},
	})
	pkg, err := LoadLegacyPackage(dir)
	if err != nil {
		t.Fatalf("加载合成批次包失败: %v", err)
	}
	if pkg.Batch != "batch-001" || len(pkg.Demos) != 1 || pkg.Models[0].ID.String() != "7" ||
		len(pkg.Tasks) != 1 || len(pkg.Tags) != 1 {
		t.Fatalf("批次包解析结果不符合预期: %+v", pkg)
	}

	// 篡改数据文件但不改清单：摘要校验必须拒绝。
	tamperPath := filepath.Join(dir, "data", "models.jsonl")
	raw, _ := os.ReadFile(tamperPath)
	if err := os.WriteFile(tamperPath, append(raw, '\n'), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadLegacyPackage(dir); err == nil {
		t.Fatal("数据文件被篡改后 LoadLegacyPackage 应失败")
	}

	// 清单声明目录逃逸路径：应被安全路径校验拒绝。
	dir2 := writeLegacyFixture(t, "batch-002", legacyFixtureData{})
	manifestPath := filepath.Join(dir2, "manifest.json")
	var manifest map[string]any
	rawManifest, _ := os.ReadFile(manifestPath)
	if err := json.Unmarshal(rawManifest, &manifest); err != nil {
		t.Fatal(err)
	}
	manifest["tables"].([]any)[3].(map[string]any)["archivePath"] = "../escape.jsonl"
	badManifest, _ := json.Marshal(manifest)
	if err := os.WriteFile(manifestPath, badManifest, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadLegacyPackage(dir2); err == nil {
		t.Fatal("清单路径逃逸应失败")
	}

	// 缺少必需表：应拒绝。
	dir3 := writeLegacyFixture(t, "batch-003", legacyFixtureData{})
	manifestPath3 := filepath.Join(dir3, "manifest.json")
	var manifest3 map[string]any
	rawManifest3, _ := os.ReadFile(manifestPath3)
	_ = json.Unmarshal(rawManifest3, &manifest3)
	manifest3["tables"] = manifest3["tables"].([]any)[:9]
	badManifest3, _ := json.Marshal(manifest3)
	if err := os.WriteFile(manifestPath3, badManifest3, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadLegacyPackage(dir3); err == nil {
		t.Fatal("缺少必需表的清单应失败")
	}
}

func TestLegacyPackageRejectsSymlinkedIntermediateDir(t *testing.T) {
	base := t.TempDir()
	outside := filepath.Join(base, "outside")
	if err := os.MkdirAll(outside, 0o755); err != nil {
		t.Fatal(err)
	}
	dir := writeLegacyFixture(t, "batch-link", legacyFixtureData{
		Models: []LegacyModelRow{{ID: "1", Slug: "m", Name: "M", Status: "active", Resolution: "exact"}},
	})
	realData := filepath.Join(dir, "real-data")
	if err := os.Rename(filepath.Join(dir, "data"), realData); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(filepath.Join(realData, "models.jsonl"), filepath.Join(outside, "models.jsonl")); err != nil {
		t.Fatal(err)
	}
	// 让 data 成为指向包外目录的符号链接/junction。
	if err := os.Symlink(outside, filepath.Join(dir, "data")); err != nil {
		t.Skipf("当前环境无法创建符号链接/junction: %v", err)
	}
	if _, err := LoadLegacyPackage(dir); err == nil {
		t.Fatal("中间目录为符号链接时 LoadLegacyPackage 应拒绝")
	}
	_ = fmt.Sprintf("%v", realData)
}
