package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func emptyEnv(string) string { return "" }

func TestParseCLIValidation(t *testing.T) {
	var stderr bytes.Buffer
	if _, err := parseCLI([]string{"bogus"}, &stderr); err == nil {
		t.Fatal("unknown subcommand must fail")
	}
	if _, err := parseCLI([]string{"inspect"}, &stderr); err == nil {
		t.Fatal("inspect needs --package")
	}
	opts, err := parseCLI([]string{"inspect", "--package", "incoming"}, &stderr)
	if err != nil || opts.pkgDir != "incoming" {
		t.Fatalf("inspect parse: %+v err=%v", opts, err)
	}
	if _, err := parseCLI([]string{"rollback", "--env", "pre", "--target-id", "p", "--recovery-point", "rp.json"}, &stderr); err == nil {
		t.Fatal("rollback needs --batch")
	}
	if _, err := parseCLI([]string{"plan", "--package", "p", "--env", "pre", "--target-id", "p", "--recovery-point", "rp.json", "--adapter", "unknown"}, &stderr); err == nil {
		t.Fatal("unknown adapter must fail")
	}
	opts, err = parseCLI([]string{"plan", "--package", "p", "--env", "pre", "--target-id", "p", "--recovery-point", "rp.json", "--adapter", "fixture", "--min-free-mib", "512"}, &stderr)
	if err != nil || opts.adapter != "fixture" || opts.minFreeMiB != 512 || opts.source != "legacy" {
		t.Fatalf("plan parse unexpected: %+v err=%v", opts, err)
	}
}

func TestRunCLIHelpAndMissingEnv(t *testing.T) {
	var stdout, stderr bytes.Buffer
	if code := runCLI(context.Background(), []string{"--help"}, &stdout, &stderr, emptyEnv); code != 0 {
		t.Fatalf("--help code=%d", code)
	}
	if !strings.Contains(stdout.String(), "inspect") || !strings.Contains(stdout.String(), "rollback") {
		t.Fatalf("help output unexpected: %s", stdout.String())
	}
	stdout.Reset()
	stderr.Reset()
	code := runCLI(context.Background(), []string{
		"plan", "--package", "incoming", "--env", "pre", "--target-id", "pre-01", "--recovery-point", "rp.json", "--adapter", "fixture",
	}, &stdout, &stderr, emptyEnv)
	if code != 1 || !strings.Contains(stderr.String(), "DATABASE_URL") {
		t.Fatalf("missing env should fail: code=%d stderr=%s", code, stderr.String())
	}
}

func TestRunCLIInspectSyntheticPackage(t *testing.T) {
	root := t.TempDir()
	incoming := filepath.Join(root, "incoming")
	dataDir := filepath.Join(incoming, "data")
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		t.Fatal(err)
	}
	demoLine := `{"id":1,"slug":"alpha","title":"Alpha","demo_type":"web","view_count":1,"download_count":0}` + "\n"
	if err := os.WriteFile(filepath.Join(dataDir, "demos.jsonl"), []byte(demoLine), 0o644); err != nil {
		t.Fatal(err)
	}
	emptySHA := "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
	shaA := strings.Repeat("a", 64)
	shaB := strings.Repeat("b", 64)
	// 用领域包 LoadPackage 校验同构清单结构；这里直接构造最小完整 manifest。
	manifest := map[string]any{
		"format": "legacy-export-manifest/v1", "batch": "batch-cli", "createdAt": "2026-12-18T08:00:00Z",
		"allowlistVersion": "old-stack-docs-v2",
		"source": map[string]any{
			"capturedAt": "2026-12-18T07:59:00Z", "journalMode": "wal", "walPresent": true, "walSizeAtCapture": 0,
			"first":  map[string]any{"label": "snapshot-1", "capturedAt": "2026-12-18T07:59:00Z", "size": 1, "sha256": shaA},
			"second": map[string]any{"label": "snapshot-2", "capturedAt": "2026-12-18T07:59:01Z", "size": 1, "sha256": shaB},
		},
		"tables": []map[string]any{
			{"name": "demos", "columns": []string{"id", "slug", "title"}, "rows": 1, "bytes": len(demoLine), "sha256": sha256HexTest([]byte(demoLine)), "archivePath": "data/demos.jsonl"},
			{"name": "prompts", "columns": []string{"id"}, "rows": 0, "bytes": 0, "sha256": emptySHA, "archivePath": nil},
			{"name": "users", "columns": []string{"id"}, "rows": 0, "bytes": 0, "sha256": emptySHA, "archivePath": nil},
			{"name": "models", "columns": []string{"id"}, "rows": 0, "bytes": 0, "sha256": emptySHA, "archivePath": nil},
			{"name": "model_aliases", "columns": []string{"id"}, "rows": 0, "bytes": 0, "sha256": emptySHA, "archivePath": nil},
			{"name": "demo_models", "columns": []string{"id"}, "rows": 0, "bytes": 0, "sha256": emptySHA, "archivePath": nil},
			{"name": "tags", "columns": []string{"id"}, "rows": 0, "bytes": 0, "sha256": emptySHA, "archivePath": nil},
			{"name": "demo_tags", "columns": []string{"id"}, "rows": 0, "bytes": 0, "sha256": emptySHA, "archivePath": nil},
			{"name": "tasks", "columns": []string{"id"}, "rows": 0, "bytes": 0, "sha256": emptySHA, "archivePath": nil},
			{"name": "demo_tasks", "columns": []string{"id"}, "rows": 0, "bytes": 0, "sha256": emptySHA, "archivePath": nil},
		},
		"files":        map[string]any{"count": 0, "bytes": 0, "digest": sha256HexTest(nil), "entries": []any{}},
		"quarantine":   map[string]any{"count": 0},
		"missingFiles": []any{},
		"skipped":      map[string]any{"demos": []any{}},
		"recheck":      map[string]any{"changes": []any{}, "appeared": []any{}, "summary": map[string]any{}},
		"summary": map[string]any{
			"candidateWorks": 1, "exportedWorks": 1, "quarantinedWorks": 0, "excludedDemos": 0,
			"tables": map[string]any{"count": 10, "rows": 1, "byTable": map[string]any{"demos": 1}},
			"files":  map[string]any{"count": 0, "bytes": 0, "digest": sha256HexTest(nil)},
		},
	}
	raw, _ := json.Marshal(manifest)
	if err := os.WriteFile(filepath.Join(incoming, "manifest.json"), raw, 0o644); err != nil {
		t.Fatal(err)
	}
	var stdout, stderr bytes.Buffer
	code := runCLI(context.Background(), []string{"inspect", "--package", incoming}, &stdout, &stderr, emptyEnv)
	if code != 0 {
		t.Fatalf("inspect code=%d stderr=%s stdout=%s", code, stderr.String(), stdout.String())
	}
	var out map[string]any
	if err := json.Unmarshal(stdout.Bytes(), &out); err != nil {
		t.Fatalf("stdout not JSON: %v\n%s", err, stdout.String())
	}
	if out["status"] != "planned" || out["complete"] != true || out["batch"] != "batch-cli" {
		t.Fatalf("inspect output unexpected: %+v", out)
	}
	// 不完整导出：inspect 输出 incomplete-export 且退出码 2。
	manifest["source"].(map[string]any)["second"] = nil
	raw, _ = json.Marshal(manifest)
	if err := os.WriteFile(filepath.Join(incoming, "manifest.json"), raw, 0o644); err != nil {
		t.Fatal(err)
	}
	stdout.Reset()
	stderr.Reset()
	code = runCLI(context.Background(), []string{"inspect", "--package", incoming}, &stdout, &stderr, emptyEnv)
	if code != 2 {
		t.Fatalf("incomplete inspect code=%d stderr=%s", code, stderr.String())
	}
	if err := json.Unmarshal(stdout.Bytes(), &out); err != nil || out["status"] != "incomplete-export" {
		t.Fatalf("incomplete inspect output unexpected: %v %+v", err, out)
	}
}

func sha256HexTest(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}
