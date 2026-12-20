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

	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/migration"
)

func TestParseCLILegacyAdapter(t *testing.T) {
	var stderr bytes.Buffer
	opts, err := parseCLI([]string{
		"plan", "--package", "p", "--env", "pre", "--target-id", "p", "--recovery-point", "rp.json",
		"--adapter", "legacy-entities", "--source", "legacy",
	}, &stderr)
	if err != nil || opts.adapter != "legacy-entities" {
		t.Fatalf("legacy-entities adapter parse: %+v err=%v", opts, err)
	}
	if _, err := parseCLI([]string{
		"plan", "--package", "p", "--env", "pre", "--target-id", "p", "--recovery-point", "rp.json",
		"--adapter", "legacy",
	}, &stderr); err == nil {
		t.Fatal("未知适配器应被拒绝")
	}
}

func cleanupCLILegacyBusiness(t *testing.T, e *cliTestEnv) {
	t.Helper()
	for _, q := range []string{
		`DELETE FROM demos WHERE slug LIKE 'it843cli-%'`,
		`DELETE FROM tasks WHERE slug LIKE 'it843cli-%'`,
		`DELETE FROM classifications WHERE slug LIKE 'it843cli-%'`,
		`DELETE FROM model_aliases WHERE alias LIKE 'it843cli-%' OR model_id IN (SELECT id FROM models WHERE slug LIKE 'it843cli-%')`,
		`DELETE FROM models WHERE slug LIKE 'it843cli-%'`,
	} {
		if _, err := e.pool.Exec(context.Background(), q); err != nil {
			t.Logf("清理失败（忽略）: %s: %v", q, err)
		}
	}
}

func writeCLILegacyPackage(t *testing.T, batch string, withHint bool) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "data"), 0o755); err != nil {
		t.Fatal(err)
	}
	demoRow := `{"id":1,"slug":"it843cli-demo","title":"IT843 CLI 作品","status":"approved","sites":"deep"}`
	if withHint {
		demoRow = `{"id":1,"slug":"it843cli-demo","title":"IT843 CLI 作品","status":"approved","sites":"deep","model_hint":"IT843 CLI Model"}`
	}
	rowsByTable := map[string][]string{
		"demos":         {demoRow},
		"models":        {`{"id":1,"slug":"it843cli-model","name":"IT843 CLI Model","vendor":"IT843","status":"active","resolution":"exact","merged_into_id":null}`},
		"model_aliases": {`{"alias":"it843cli-alias","model_id":1}`},
		"demo_models":   {`{"demo_id":1,"model_id":1}`},
		"tags":          {`{"id":1,"key":"type","value":"it843cli-genre"}`},
		"demo_tags":     {`{"demo_id":1,"tag_id":1}`},
		"tasks":         {`{"id":1,"slug":"it843cli-task","title":"IT843CLI题目","category":null,"status":"active","merged_into_id":null}`},
		"demo_tasks":    {`{"demo_id":1,"task_id":1}`},
	}
	tableNames := []string{"demos", "prompts", "users", "models", "model_aliases", "demo_models", "tags", "demo_tags", "tasks", "demo_tasks"}
	emptySum := sha256.Sum256(nil)
	emptySHA := hex.EncodeToString(emptySum[:])
	tables := make([]map[string]any, 0, len(tableNames))
	for _, name := range tableNames {
		rows := rowsByTable[name]
		spec := map[string]any{"name": name, "columns": []string{"id"}, "rows": len(rows), "bytes": 0, "sha256": emptySHA, "archivePath": nil}
		if len(rows) > 0 {
			var buf []byte
			for _, row := range rows {
				buf = append(buf, []byte(row)...)
				buf = append(buf, '\n')
			}
			if err := os.WriteFile(filepath.Join(dir, "data", name+".jsonl"), buf, 0o644); err != nil {
				t.Fatal(err)
			}
			sum := sha256.Sum256(buf)
			spec["bytes"], spec["sha256"], spec["archivePath"] = len(buf), hex.EncodeToString(sum[:]), "data/"+name+".jsonl"
		}
		tables = append(tables, spec)
	}
	snap := func(label string) map[string]any {
		sum := sha256.Sum256([]byte(label))
		return map[string]any{"label": label, "capturedAt": "2026-12-20T00:00:00Z", "size": 1, "sha256": hex.EncodeToString(sum[:])}
	}
	manifest := map[string]any{
		"format": "legacy-export-manifest/v1", "batch": batch,
		"createdAt": "2026-12-20T00:00:00Z", "allowlistVersion": "old-stack-docs-v3",
		"source": map[string]any{
			"capturedAt": "2026-12-20T00:00:00Z", "journalMode": "wal", "walPresent": true,
			"walSizeAtCapture": 0, "first": snap("first"), "second": snap("second"),
		},
		"tables": tables, "files": map[string]any{"count": 0, "bytes": 0, "digest": emptySHA, "entries": []any{}},
		"quarantine": map[string]any{"count": 0}, "missingFiles": []any{},
		"skipped": map[string]any{"items": 0, "byReason": map[string]any{}, "filesystem": []any{}, "demos": []any{}, "tables": []any{}},
		"recheck": map[string]any{"changes": []any{}, "appeared": []any{}, "summary": map[string]any{}},
		"summary": map[string]any{
			"candidateWorks": 1, "exportedWorks": 1, "quarantinedWorks": 0, "excludedDemos": 0,
			"tables": map[string]any{"count": len(tableNames), "rows": 8, "byTable": map[string]any{"demos": 1}},
			"files":  map[string]any{"count": 0, "bytes": 0, "digest": emptySHA},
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

func legacyEmptyPending(out map[string]any) bool {
	legacy, ok := out["legacy"].(map[string]any)
	if !ok {
		return false
	}
	arr, ok := legacy["pending"].([]any)
	return ok && arr != nil && len(arr) == 0
}

func legacyAssertRollbackPreflightFailed(t *testing.T, name string, code int, out map[string]any) {
	t.Helper()
	pre, _ := out["preflight"].(map[string]any)
	reasons, _ := pre["reasons"].([]any)
	if code != 1 || out["status"] != migration.StatusPreflightFailed || pre["ok"] != false || len(reasons) == 0 {
		t.Fatalf("%s 应先失败于启动前校验并退出 1: code=%d out=%+v", name, code, out)
	}
}

func legacyAssertEngineRollbackRejected(t *testing.T, e *cliTestEnv, src string) {
	t.Helper()
	engine := migration.NewEngine(e.pool, e.storageRoot, nil, migration.Hooks{})
	res, err := engine.Rollback(context.Background(), migration.TargetOptions{
		Env: "pre", TargetID: "pre-test", Source: src, Batch: "batch-legacy-rb",
		RecoveryPoint: e.recovery, MinFreeMiB: 1,
	})
	if err != nil || res == nil || res.Status != migration.StatusRollbackPartial || res.Counts.Skipped != 1 ||
		len(res.Items) != 1 || !strings.HasPrefix(res.Items[0].Reason, "legacy-rollback-unsupported") || !res.Preflight.OK {
		t.Fatalf("Engine.Rollback 直调应拒绝 legacy 批次且保留 preflight 报告: err=%v res=%+v", err, res)
	}
}

func legacyCheckOK(out map[string]any, name string) (found bool, ok bool) {
	checks, _ := out["checks"].([]any)
	for _, raw := range checks {
		check, _ := raw.(map[string]any)
		if check["name"] == name {
			value, _ := check["ok"].(bool)
			return true, value
		}
	}
	return false, false
}

func TestCLILegacyEntitiesPlanImportVerify(t *testing.T) {
	e := newCLITestEnv(t)
	ctx := context.Background()
	cleanupCLILegacyBusiness(t, e)
	t.Cleanup(func() { cleanupCLILegacyBusiness(t, e) })

	var demoID, revID int64
	if err := e.pool.QueryRow(ctx, `
		INSERT INTO demos (slug, title, moderation_state, lifecycle_state)
		VALUES ('it843cli-demo', 'IT843 CLI 作品', 'approved', 'published') RETURNING id`).Scan(&demoID); err != nil {
		t.Fatal(err)
	}
	if err := e.pool.QueryRow(ctx, `
		INSERT INTO demo_revisions (demo_id, rev_no, demo_type, source)
		VALUES ($1, 1, 'web', 'upload') RETURNING id`, demoID).Scan(&revID); err != nil {
		t.Fatal(err)
	}
	if _, err := e.pool.Exec(ctx, `UPDATE demos SET current_revision_id=$1 WHERE id=$2`, revID, demoID); err != nil {
		t.Fatal(err)
	}
	if _, err := e.pool.Exec(ctx, `
		INSERT INTO classifications (dimension, slug, label) VALUES ('genre', 'it843cli-genre', 'IT843CLI类型')`); err != nil {
		t.Fatal(err)
	}
	dir := writeCLILegacyPackage(t, "batch-cli-843", true)
	baseArgs := func(cmd, source, pkgDir string) []string {
		return []string{cmd, "--package", pkgDir, "--env", "pre", "--target-id", "pre-test",
			"--recovery-point", e.recovery, "--adapter", "legacy-entities", "--source", source}
	}

	// 未导入 verify 必须失败（退出 2、ok=false、verify-failed、批次不存在）。
	unimportedCode, unimportedOut := e.runJSON(baseArgs("verify", "it843cli-unimported", dir)...)
	if unimportedCode != 2 || unimportedOut["ok"] != false || unimportedOut["status"] != "verify-failed" ||
		!legacyEmptyPending(unimportedOut) {
		t.Fatalf("未导入 verify 应失败且 empty pending 为 []: code=%d out=%+v", unimportedCode, unimportedOut)
	}
	if found, ok := legacyCheckOK(unimportedOut, "legacy:batch"); !found || ok {
		t.Fatalf("未导入 verify 应报告 legacy:batch=false: %+v", unimportedOut["checks"])
	}

	planCode, planOut := e.runJSON(baseArgs("plan", "it843cli-plan", dir)...)
	legacy, _ := planOut["legacy"].(map[string]any)
	counts, _ := legacy["counts"].(map[string]any)
	models, _ := counts["models"].(map[string]any)
	if planCode != 0 || planOut["status"] != "planned" || legacy["dryRun"] != true || models["total"] != float64(1) {
		t.Fatalf("plan 输出不符合预期: code=%d out=%+v", planCode, planOut)
	}
	var planRows int64
	if err := e.pool.QueryRow(ctx, `SELECT count(*) FROM migration_records WHERE env='pre' AND source='it843cli-plan'`).Scan(&planRows); err != nil || planRows != 0 {
		t.Fatalf("plan 不应落账本: rows=%d err=%v", planRows, err)
	}

	importCode, importOut := e.runJSON(baseArgs("import", "it843cli", dir)...)
	legacy, _ = importOut["legacy"].(map[string]any)
	counts, _ = legacy["counts"].(map[string]any)
	ia, _ := counts["modelAliases"].(map[string]any)
	ic, _ := counts["classificationClaims"].(map[string]any)
	ih, _ := counts["modelHints"].(map[string]any)
	if importCode != 2 || importOut["status"] != "completed" || counts["pending"] != float64(1) ||
		ia["applied"] != float64(1) || ic["applied"] != float64(1) || ih["pending"] != float64(1) {
		t.Fatalf("import 输出不符合预期: code=%d out=%+v", importCode, importOut)
	}
	var formalModels, pendingRecords int64
	_ = e.pool.QueryRow(ctx, `SELECT count(*) FROM demo_revision_models WHERE revision_id=$1`, revID).Scan(&formalModels)
	_ = e.pool.QueryRow(ctx, `SELECT count(*) FROM migration_records WHERE env='pre' AND source='it843cli' AND entity_type='pending_claim' AND state='active'`).Scan(&pendingRecords)
	if formalModels != 1 || pendingRecords != 1 {
		t.Fatalf("正式模型声明/待核账本不符合预期: formal=%d pending=%d", formalModels, pendingRecords)
	}

	verifyCode, verifyOut := e.runJSON(baseArgs("verify", "it843cli", dir)...)
	if verifyCode != 0 || verifyOut["ok"] != true || verifyOut["status"] != "verified" {
		t.Fatalf("verify 输出不符合预期: code=%d out=%+v", verifyCode, verifyOut)
	}

	// 换未导入批次包、换同批名但不同 manifest 的包：verify 都必须失败（退出 2）。
	otherDir := writeCLILegacyPackage(t, "batch-cli-843-other", true)
	otherCode, otherOut := e.runJSON(baseArgs("verify", "it843cli", otherDir)...)
	if otherCode != 2 || otherOut["ok"] != false || otherOut["status"] != "verify-failed" {
		t.Fatalf("换批次包 verify 应失败: code=%d out=%+v", otherCode, otherOut)
	}
	sameBatchOtherDir := writeCLILegacyPackage(t, "batch-cli-843", false)
	mismatchCode, mismatchOut := e.runJSON(baseArgs("verify", "it843cli", sameBatchOtherDir)...)
	if mismatchCode != 2 || mismatchOut["ok"] != false || mismatchOut["status"] != "verify-failed" {
		t.Fatalf("同批名不同 manifest verify 应失败: code=%d out=%+v", mismatchCode, mismatchOut)
	}
	if found, ok := legacyCheckOK(mismatchOut, "legacy:batch"); !found || ok {
		t.Fatalf("manifest 不匹配应报告 legacy:batch=false: %+v", mismatchOut["checks"])
	}

	// 来源实体未覆盖（模拟新增源实体未导入）：删除模型映射记录后 verify 必须报 coverage 失败；重跑导入后恢复。
	if _, err := e.pool.Exec(ctx, `DELETE FROM migration_records WHERE env='pre' AND source='it843cli' AND entity_type='model' AND old_id='1'`); err != nil {
		t.Fatal(err)
	}
	uncoveredCode, uncoveredOut := e.runJSON(baseArgs("verify", "it843cli", dir)...)
	if uncoveredCode != 2 || uncoveredOut["ok"] != false || uncoveredOut["status"] != "verify-failed" {
		t.Fatalf("新增源实体未导入 verify 应失败: code=%d out=%+v", uncoveredCode, uncoveredOut)
	}
	if found, ok := legacyCheckOK(uncoveredOut, "legacy:coverage:models"); !found || ok {
		t.Fatalf("来源覆盖校验应报告 models 未覆盖: %+v", uncoveredOut["checks"])
	}
	if restoreCode, restoreOut := e.runJSON(baseArgs("import", "it843cli", dir)...); restoreCode != 2 || restoreOut["status"] != "completed" {
		t.Fatalf("恢复导入失败: code=%d out=%+v", restoreCode, restoreOut)
	}
	if verifyCode, verifyOut = e.runJSON(baseArgs("verify", "it843cli", dir)...); verifyCode != 0 || verifyOut["ok"] != true {
		t.Fatalf("恢复后 verify 应通过: code=%d out=%+v", verifyCode, verifyOut)
	}

	againCode, againOut := e.runJSON(baseArgs("import", "it843cli", dir)...)
	legacy, _ = againOut["legacy"].(map[string]any)
	counts, _ = legacy["counts"].(map[string]any)
	models, _ = counts["models"].(map[string]any)
	if againCode != 2 || models["created"] != float64(0) || models["unchanged"] != float64(1) ||
		counts["pending"] != float64(1) {
		t.Fatalf("重复导入输出不符合预期: code=%d out=%+v", againCode, againOut)
	}

	// 无待核场景：plan/import/verify 的 legacy.pending 都必须是 [] 而非 null。
	cleanDir := writeCLILegacyPackage(t, "batch-cli-clean", false)
	cleanPlanCode, cleanPlanOut := e.runJSON(baseArgs("plan", "it843cli-clean", cleanDir)...)
	if cleanPlanCode != 0 || !legacyEmptyPending(cleanPlanOut) {
		t.Fatalf("无待核 plan 的 legacy.pending 应为 []: code=%d out=%+v", cleanPlanCode, cleanPlanOut)
	}
	cleanImportCode, cleanImportOut := e.runJSON(baseArgs("import", "it843cli-clean", cleanDir)...)
	if cleanImportCode != 0 || cleanImportOut["status"] != "completed" || !legacyEmptyPending(cleanImportOut) {
		t.Fatalf("无待核 import 应退出 0 且 legacy.pending 为 []: code=%d out=%+v", cleanImportCode, cleanImportOut)
	}
	cleanVerifyCode, cleanVerifyOut := e.runJSON(baseArgs("verify", "it843cli-clean", cleanDir)...)
	if cleanVerifyCode != 0 || cleanVerifyOut["ok"] != true || !legacyEmptyPending(cleanVerifyOut) {
		t.Fatalf("无待核 verify 应通过且 legacy.pending 为 []: code=%d out=%+v", cleanVerifyCode, cleanVerifyOut)
	}

	// 仅含 model_hint 待核的包：dismissed/resolved/state=withdrawn 处置后 import 退出 0 且 verify 仍通过。
	for _, tc := range []struct{ name, mode string }{
		{"dismissed", "dismissed"}, {"resolved", "resolved"}, {"withdrawn", "withdrawn"},
	} {
		t.Run("disposed-"+tc.name, func(t *testing.T) {
			src := "it843cli-" + tc.mode
			pkgDir := writeCLILegacyPackage(t, "batch-cli-"+tc.mode, true)
			code, out := e.runJSON(baseArgs("import", src, pkgDir)...)
			if code != 2 || out["status"] != "completed" {
				t.Fatalf("首次导入应因 model_hint 待核退出 2: code=%d out=%+v", code, out)
			}
			if tc.mode == "withdrawn" {
				if _, err := e.pool.Exec(ctx, `UPDATE migration_records SET state='withdrawn'
					WHERE env='pre' AND source=$1 AND entity_type='pending_claim' AND metadata->>'claimKind'='model_hint'`, src); err != nil {
					t.Fatal(err)
				}
			} else if _, err := e.pool.Exec(ctx, `UPDATE migration_records SET metadata=jsonb_set(metadata,'{status}', to_jsonb($2::text))
				WHERE env='pre' AND source=$1 AND entity_type='pending_claim' AND metadata->>'claimKind'='model_hint'`, src, tc.mode); err != nil {
				t.Fatal(err)
			}
			code2, out2 := e.runJSON(baseArgs("import", src, pkgDir)...)
			legacy, _ := out2["legacy"].(map[string]any)
			counts, _ := legacy["counts"].(map[string]any)
			hints, _ := counts["modelHints"].(map[string]any)
			if code2 != 0 || out2["status"] != "completed" || !legacyEmptyPending(out2) ||
				counts["pending"] != float64(0) || hints["pending"] != float64(0) {
				t.Fatalf("处置后 import 应退出 0 且待核/分项为 0: code=%d out=%+v", code2, out2)
			}
			vc, vo := e.runJSON(baseArgs("verify", src, pkgDir)...)
			if vc != 0 || vo["ok"] != true || vo["status"] != "verified" || !legacyEmptyPending(vo) {
				t.Fatalf("处置后 verify 应通过且 pending 为 []: code=%d out=%+v", vc, vo)
			}
			if found, ok := legacyCheckOK(vo, "legacy:coverage:model-hints"); !found || !ok {
				t.Fatalf("已处置 model_hint 应视为已交代: %+v", vo["checks"])
			}
		})
	}
}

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

func sha256HexTest(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

// writeCLIIncoming 构造最小完整 #841 incoming/（仅 demos + 可选 excluded），供 CLI 集成断言使用。
