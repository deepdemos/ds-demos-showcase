package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/migration"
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
		"allowlistVersion": "old-stack-docs-v3",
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
		"skipped":      map[string]any{"items": 0, "byReason": map[string]any{}, "filesystem": []any{}, "demos": []any{}, "tables": []any{}},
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

// writeCLIIncoming 构造最小完整 #841 incoming/（仅 demos + 可选 excluded），供 CLI 集成断言使用。
func writeCLIIncoming(t *testing.T, root, batch string, demoIDs []int, excluded map[int]string) string {
	t.Helper()
	dir := filepath.Join(root, batch)
	if err := os.MkdirAll(filepath.Join(dir, "data"), 0o755); err != nil {
		t.Fatal(err)
	}
	ids := append([]int(nil), demoIDs...)
	sort.Ints(ids)
	var lines []string
	for _, id := range ids {
		row, err := json.Marshal(map[string]any{
			"id": id, "slug": fmt.Sprintf("demo-%d", id), "title": fmt.Sprintf("Demo %d", id),
			"description": "", "demo_type": "web", "status": "approved", "sites": "deep",
			"view_count": 0, "download_count": 0,
		})
		if err != nil {
			t.Fatal(err)
		}
		lines = append(lines, string(row))
	}
	demosText := ""
	if len(lines) > 0 {
		demosText = strings.Join(lines, "\n") + "\n"
		if err := os.WriteFile(filepath.Join(dir, "data", "demos.jsonl"), []byte(demosText), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	names := []string{"demos", "prompts", "users", "models", "model_aliases", "demo_models", "tags", "demo_tags", "tasks", "demo_tasks"}
	emptySHA := sha256HexTest(nil)
	tables := make([]map[string]any, 0, len(names))
	for _, name := range names {
		if name == "demos" {
			var archive any
			if len(ids) > 0 {
				archive = "data/demos.jsonl"
			}
			tables = append(tables, map[string]any{
				"name": "demos", "columns": []string{"id", "slug", "title"}, "rows": len(ids),
				"bytes": len(demosText), "sha256": sha256HexTest([]byte(demosText)), "archivePath": archive,
			})
			continue
		}
		tables = append(tables, map[string]any{
			"name": name, "columns": []string{"id"}, "rows": 0, "bytes": 0, "sha256": emptySHA, "archivePath": nil,
		})
	}
	exIDs := make([]int, 0, len(excluded))
	for id := range excluded {
		exIDs = append(exIDs, id)
	}
	sort.Ints(exIDs)
	excludedDemos := make([]map[string]any, 0, len(exIDs))
	byReason := map[string]int{}
	for _, id := range exIDs {
		reason := excluded[id]
		byReason[reason]++
		excludedDemos = append(excludedDemos, map[string]any{
			"id": id, "slug": fmt.Sprintf("demo-%d", id), "reason": reason, "scope": "demo",
		})
	}
	shaA, shaB := strings.Repeat("a", 64), strings.Repeat("b", 64)
	manifest := map[string]any{
		"format": migration.ManifestFormat, "batch": batch, "createdAt": "2026-12-19T08:00:00Z",
		"allowlistVersion": "old-stack-docs-v3",
		"source": map[string]any{
			"capturedAt": "2026-12-19T07:59:00Z", "journalMode": "wal", "walPresent": true, "walSizeAtCapture": 0,
			"first":  map[string]any{"label": "snapshot-1", "capturedAt": "2026-12-19T07:59:00Z", "size": 1, "sha256": shaA},
			"second": map[string]any{"label": "snapshot-2", "capturedAt": "2026-12-19T07:59:01Z", "size": 1, "sha256": shaB},
		},
		"tables":       tables,
		"files":        map[string]any{"count": 0, "bytes": 0, "digest": emptySHA, "entries": []any{}},
		"quarantine":   map[string]any{"count": 0},
		"missingFiles": []any{},
		"skipped":      map[string]any{"items": len(excludedDemos), "byReason": byReason, "filesystem": []any{}, "demos": excludedDemos, "tables": []any{}},
		"recheck":      map[string]any{"changes": []any{}, "appeared": []any{}, "summary": map[string]any{}},
		"summary": map[string]any{
			"candidateWorks": len(ids) + len(excludedDemos), "exportedWorks": len(ids), "quarantinedWorks": 0, "excludedDemos": len(excludedDemos),
			"tables": map[string]any{"count": len(names), "rows": len(ids), "byTable": map[string]any{"demos": len(ids)}},
			"files":  map[string]any{"count": 0, "bytes": 0, "digest": emptySHA},
		},
	}
	raw, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "manifest.json"), append(raw, '\n'), 0o644); err != nil {
		t.Fatal(err)
	}
	return dir
}

func writeCLIRecoveryPoint(t *testing.T, root, env, targetID, backupID string) string {
	t.Helper()
	artifactName := backupID + ".backup"
	content := "SYNTHETIC_BACKUP_" + backupID
	if err := os.WriteFile(filepath.Join(root, artifactName), []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	spec := map[string]any{
		"format": migration.RecoveryPointFormat, "env": env, "targetId": targetID,
		"createdAt": "2026-12-19T07:00:00Z", "backupId": backupID,
		"artifact": artifactName, "sha256": sha256HexTest([]byte(content)),
	}
	raw, err := json.MarshalIndent(spec, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	specPath := filepath.Join(root, backupID+".json")
	if err := os.WriteFile(specPath, append(raw, '\n'), 0o644); err != nil {
		t.Fatal(err)
	}
	return specPath
}

type cliTestEnv struct {
	t           *testing.T
	root        string
	storageRoot string
	recovery    string
	getenv      func(string) string
	pool        *pgxpool.Pool
}

func newCLITestEnv(t *testing.T) *cliTestEnv {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL 未设置，跳过 CLI 账本集成测试（CI 会设）")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("连接测试库失败: %v", err)
	}
	t.Cleanup(pool.Close)
	cleanup := func() {
		if _, err := pool.Exec(ctx, `TRUNCATE migration_file_refs, migration_changes, migration_records, migration_batches RESTART IDENTITY CASCADE`); err != nil {
			t.Fatalf("清理迁移账本失败: %v", err)
		}
		if _, err := pool.Exec(ctx, `DELETE FROM migration_target_identity`); err != nil {
			t.Fatalf("清理目标身份失败: %v", err)
		}
		if _, err := pool.Exec(ctx, `INSERT INTO migration_target_identity (env, target_id) VALUES ('pre', 'pre-test')`); err != nil {
			t.Fatalf("写目标身份失败: %v", err)
		}
	}
	cleanup()
	t.Cleanup(cleanup)
	root := t.TempDir()
	storageRoot := filepath.Join(root, "storage")
	recovery := writeCLIRecoveryPoint(t, root, "pre", "pre-test", "rp-cli")
	vars := map[string]string{"DATABASE_URL": dsn, "STORAGE_ROOT": storageRoot}
	return &cliTestEnv{
		t: t, root: root, storageRoot: storageRoot, recovery: recovery, pool: pool,
		getenv: func(k string) string { return vars[k] },
	}
}

func (e *cliTestEnv) runJSON(args ...string) (int, map[string]any) {
	e.t.Helper()
	var stdout, stderr bytes.Buffer
	code := runCLI(context.Background(), args, &stdout, &stderr, e.getenv)
	var out map[string]any
	if err := json.Unmarshal(stdout.Bytes(), &out); err != nil {
		e.t.Fatalf("stdout 不是 JSON（code=%d stderr=%s stdout=%s）: %v", code, stderr.String(), stdout.String(), err)
	}
	return code, out
}

func (e *cliTestEnv) importBatch(dir string) {
	e.t.Helper()
	code, out := e.runJSON("import", "--package", dir, "--env", "pre", "--target-id", "pre-test",
		"--recovery-point", e.recovery, "--adapter", "fixture")
	if code != 0 || out["status"] != migration.StatusCompleted {
		e.t.Fatalf("import %s unexpected: code=%d out=%+v", dir, code, out)
	}
}

func (e *cliTestEnv) rollback(batch string) (int, map[string]any) {
	e.t.Helper()
	return e.runJSON("rollback", "--batch", batch, "--env", "pre", "--target-id", "pre-test",
		"--recovery-point", e.recovery, "--adapter", "fixture")
}

func rollbackCounts(t *testing.T, out map[string]any) map[string]any {
	t.Helper()
	counts, ok := out["counts"].(map[string]any)
	if !ok {
		t.Fatalf("rollback output missing counts: %+v", out)
	}
	return counts
}

func rollbackItems(t *testing.T, out map[string]any) []map[string]any {
	t.Helper()
	raw, ok := out["items"].([]any)
	if !ok {
		t.Fatalf("rollback output missing items: %+v", out)
	}
	items := make([]map[string]any, 0, len(raw))
	for _, item := range raw {
		items = append(items, item.(map[string]any))
	}
	return items
}

func TestCLIRollbackExitCodesAndSkipReporting(t *testing.T) {
	ctx := context.Background()

	t.Run("protected only skip exits 2", func(t *testing.T) {
		e := newCLITestEnv(t)
		dir := writeCLIIncoming(t, e.root, "batch-protected", []int{1}, nil)
		e.importBatch(dir)
		if _, err := e.pool.Exec(ctx, `UPDATE migration_records SET protected = true WHERE old_id = '1' AND entity_type = 'fixture_demo'`); err != nil {
			t.Fatal(err)
		}
		code, out := e.rollback("batch-protected")
		counts := rollbackCounts(t, out)
		if code != 2 || out["status"] != migration.StatusRollbackPartial || counts["protected"] != float64(1) ||
			counts["deleted"] != float64(0) || counts["tombstonesHidden"] != float64(0) {
			t.Fatalf("protected-only rollback unexpected: code=%d out=%+v", code, out)
		}
		items := rollbackItems(t, out)
		if len(items) != 1 || items[0]["status"] != migration.ChangeSkipped || items[0]["reason"] != "protected-original" {
			t.Fatalf("protected-only items unexpected: %+v", items)
		}
		var state, batchStatus string
		if err := e.pool.QueryRow(ctx, `SELECT state FROM migration_records WHERE old_id = '1' AND entity_type = 'fixture_demo'`).Scan(&state); err != nil || state != migration.RecordActive {
			t.Fatalf("protected record must stay active: state=%s err=%v", state, err)
		}
		if err := e.pool.QueryRow(ctx, `SELECT status FROM migration_batches WHERE batch = 'batch-protected'`).Scan(&batchStatus); err != nil || batchStatus != migration.BatchRollbackPartial {
			t.Fatalf("batch status must be rollback_partial: %s err=%v", batchStatus, err)
		}
	})

	t.Run("tombstone only skip exits 2", func(t *testing.T) {
		e := newCLITestEnv(t)
		e.importBatch(writeCLIIncoming(t, e.root, "batch-1", []int{1}, nil))
		e.importBatch(writeCLIIncoming(t, e.root, "batch-2", nil, map[int]string{1: "status-rejected"}))
		code, out := e.rollback("batch-1")
		counts := rollbackCounts(t, out)
		if code != 2 || out["status"] != migration.StatusRollbackPartial || counts["protected"] != float64(1) ||
			counts["tombstonesHidden"] != float64(1) || counts["deleted"] != float64(0) {
			t.Fatalf("tombstone-only rollback unexpected: code=%d out=%+v", code, out)
		}
		items := rollbackItems(t, out)
		if len(items) != 1 || items[0]["status"] != migration.ChangeSkipped || items[0]["reason"] != "withdrawn-tombstone-protected" {
			t.Fatalf("tombstone-only items unexpected: %+v", items)
		}
		var state string
		if err := e.pool.QueryRow(ctx, `SELECT state FROM migration_records WHERE old_id = '1' AND entity_type = 'fixture_demo'`).Scan(&state); err != nil || state != migration.RecordWithdrawn {
			t.Fatalf("withdrawn record must stay withdrawn: state=%s err=%v", state, err)
		}
		adapter, err := migration.NewFixtureAdapter(e.storageRoot)
		if err != nil {
			t.Fatal(err)
		}
		obj, err := adapter.Read(ctx, migration.FixtureEntityType, migration.NewFixtureID("pre", "legacy", "1"))
		if err != nil || obj.Visible {
			t.Fatalf("withdrawn target must stay hidden: visible=%v err=%v", obj.Visible, err)
		}
	})

	t.Run("mixed rolled-back and skipped batch exits 2", func(t *testing.T) {
		e := newCLITestEnv(t)
		e.importBatch(writeCLIIncoming(t, e.root, "batch-1", []int{1, 2, 3}, nil))
		e.importBatch(writeCLIIncoming(t, e.root, "batch-2", []int{1, 3}, map[int]string{2: "status-rejected"}))
		if _, err := e.pool.Exec(ctx, `UPDATE migration_records SET protected = true WHERE old_id = '3' AND entity_type = 'fixture_demo'`); err != nil {
			t.Fatal(err)
		}
		code, out := e.rollback("batch-1")
		counts := rollbackCounts(t, out)
		if code != 2 || out["status"] != migration.StatusRollbackPartial || counts["deleted"] != float64(1) ||
			counts["protected"] != float64(2) || counts["tombstonesHidden"] != float64(1) || counts["skipped"] != float64(0) {
			t.Fatalf("mixed rollback unexpected: code=%d out=%+v", code, out)
		}
		reasons := map[string]string{}
		for _, item := range rollbackItems(t, out) {
			reasons[item["oldId"].(string)] = item["status"].(string) + ":" + item["reason"].(string)
		}
		if reasons["1"] != migration.ChangeRolledBack+":created-item-removed" ||
			reasons["2"] != migration.ChangeSkipped+":withdrawn-tombstone-protected" ||
			reasons["3"] != migration.ChangeSkipped+":protected-original" {
			t.Fatalf("mixed rollback items unexpected: %+v", reasons)
		}
	})

	t.Run("complete rollback without skips exits 0", func(t *testing.T) {
		e := newCLITestEnv(t)
		e.importBatch(writeCLIIncoming(t, e.root, "batch-complete", []int{1, 2}, nil))
		code, out := e.rollback("batch-complete")
		counts := rollbackCounts(t, out)
		if code != 0 || out["status"] != migration.StatusRolledBack || counts["deleted"] != float64(2) ||
			counts["protected"] != float64(0) || counts["skipped"] != float64(0) ||
			counts["tombstonesHidden"] != float64(0) || counts["conflicts"] != float64(0) || counts["failed"] != float64(0) {
			t.Fatalf("complete rollback unexpected: code=%d out=%+v", code, out)
		}
		var batchStatus string
		if err := e.pool.QueryRow(ctx, `SELECT status FROM migration_batches WHERE batch = 'batch-complete'`).Scan(&batchStatus); err != nil || batchStatus != migration.BatchRolledBack {
			t.Fatalf("complete rollback batch status unexpected: %s err=%v", batchStatus, err)
		}
		adapter, err := migration.NewFixtureAdapter(e.storageRoot)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := adapter.Read(ctx, migration.FixtureEntityType, migration.NewFixtureID("pre", "legacy", "1")); err == nil {
			t.Fatal("complete rollback must remove created target object")
		}
	})
}
