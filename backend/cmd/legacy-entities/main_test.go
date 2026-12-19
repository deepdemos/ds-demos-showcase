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

	"github.com/jackc/pgx/v5/pgxpool"
)

func writeLegacyPackageCLI(t *testing.T, rowsByTable map[string][]string) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "data"), 0o755); err != nil {
		t.Fatal(err)
	}
	tables := []string{"demos", "prompts", "users", "models", "model_aliases", "demo_models", "tags", "demo_tags", "tasks", "demo_tasks"}
	specs := make([]map[string]any, 0, len(tables))
	for _, name := range tables {
		rows := rowsByTable[name]
		spec := map[string]any{
			"name": name, "rows": len(rows), "bytes": 0,
			"sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
		}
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
		specs = append(specs, spec)
	}
	manifest := map[string]any{
		"format": "legacy-export-manifest/v1", "batch": "cli-test", "createdAt": "2026-12-20T00:00:00Z",
		"allowlistVersion": "old-stack-docs-v3", "tables": specs,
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

func writeEmptyLegacyPackage(t *testing.T) string {
	return writeLegacyPackageCLI(t, nil)
}

func TestLegacyEntitiesCLIHelpAndValidation(t *testing.T) {
	emptyEnv := func(string) string { return "" }
	cases := []struct {
		name string
		args []string
		env  func(string) string
		want int
	}{
		{name: "无参数", args: nil, env: emptyEnv, want: 1},
		{name: "help", args: []string{"--help"}, env: emptyEnv, want: 0},
		{name: "未知子命令", args: []string{"apply"}, env: emptyEnv, want: 1},
		{name: "缺少 package", args: []string{"plan", "--env", "pre"}, env: emptyEnv, want: 1},
		{name: "缺少 env", args: []string{"import", "--package", "x"}, env: emptyEnv, want: 1},
		{name: "多余参数", args: []string{"plan", "--package", "x", "--env", "pre", "extra"}, env: emptyEnv, want: 1},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var out, errBuf bytes.Buffer
			if got := runLegacyCLI(context.Background(), tc.args, &out, &errBuf, tc.env); got != tc.want {
				t.Fatalf("退出码=%d，想要 %d；stderr=%s", got, tc.want, errBuf.String())
			}
		})
	}
	dir := writeEmptyLegacyPackage(t)
	var out, errBuf bytes.Buffer
	code := runLegacyCLI(context.Background(), []string{"plan", "--package", dir, "--env", "pre"}, &out, &errBuf, emptyEnv)
	if code != 1 || !strings.Contains(errBuf.String(), "DATABASE_URL") {
		t.Fatalf("缺少 DATABASE_URL 应退出 1 并提示，实际 code=%d stderr=%q", code, errBuf.String())
	}
	var planOut, planErr bytes.Buffer
	badDir := t.TempDir()
	if got := runLegacyCLI(context.Background(), []string{"plan", "--package", badDir, "--env", "pre"}, &planOut, &planErr, emptyEnv); got != 1 {
		t.Fatalf("无效批次包应退出 1，实际 %d", got)
	}
}

func TestIntegrationLegacyEntitiesCLIReportAndExitCodes(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL 未设置，跳过 CLI 集成测试（CI 提供）")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	env, source := "it-843-cli", "it-legacy-cli"
	cleanup := func() {
		for _, sql := range []string{
			`DELETE FROM legacy_pending_claims WHERE env=$1 AND source=$2`,
			`DELETE FROM legacy_entity_mappings WHERE env=$1 AND source=$2`,
		} {
			_, _ = pool.Exec(ctx, sql, env, source)
		}
		_, _ = pool.Exec(ctx, `DELETE FROM tasks WHERE slug LIKE 'it843cli-%'`)
		_, _ = pool.Exec(ctx, `DELETE FROM models WHERE slug LIKE 'it843cli-%'`)
	}
	cleanup()
	t.Cleanup(cleanup)

	dir := writeLegacyPackageCLI(t, map[string][]string{
		"models": {`{"id":1,"slug":"it843cli-model","name":"IT843 CLI Model","vendor":"IT843","status":"unverified","resolution":"guess"}`},
	})
	getenv := func(key string) string {
		if key == "DATABASE_URL" {
			return dsn
		}
		return ""
	}
	var out, errBuf bytes.Buffer
	code := runLegacyCLI(ctx, []string{"import", "--package", dir, "--env", env, "--source", source}, &out, &errBuf, getenv)
	if code != 2 {
		t.Fatalf("存在未核验待核项时 import 应退出 2，实际 %d；stderr=%s；stdout=%s", code, errBuf.String(), out.String())
	}
	var result struct {
		Status string `json:"status"`
		Counts struct {
			Models struct {
				Created int `json:"created"`
			} `json:"models"`
			Pending int `json:"pending"`
		} `json:"counts"`
		PendingByReason map[string]int `json:"pendingByReason"`
	}
	if err := json.Unmarshal(out.Bytes(), &result); err != nil {
		t.Fatalf("CLI stdout 不是合法 JSON: %v；%s", err, out.String())
	}
	if result.Status != "completed" || result.Counts.Models.Created != 1 || result.Counts.Pending != 1 ||
		result.PendingByReason["unverified-model:unverified/guess"] != 1 {
		t.Fatalf("CLI 报告不符合预期: %+v raw=%s", result, out.String())
	}
	out.Reset()
	errBuf.Reset()
	code = runLegacyCLI(ctx, []string{"import", "--package", dir, "--env", env, "--source", source}, &out, &errBuf, getenv)
	if code != 2 {
		t.Fatalf("重复导入仍应因待核项退出 2，实际 %d", code)
	}
	if err := json.Unmarshal(out.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if result.Counts.Models.Created != 0 || result.Counts.Pending != 1 {
		t.Fatalf("重复导入报告应幂等: %+v", result)
	}
	out.Reset()
	errBuf.Reset()
	code = runLegacyCLI(ctx, []string{"plan", "--package", dir, "--env", "it-843-cli-plan", "--source", "it-plan-cli"}, &out, &errBuf, getenv)
	if code != 0 {
		t.Fatalf("plan 应退出 0，实际 %d；stderr=%s", code, errBuf.String())
	}
}
