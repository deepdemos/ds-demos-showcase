package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

func newUpgradeTestDB(t *testing.T) *pgx.Conn {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL 未设置，跳过真实升级测试（CI 会设置）")
	}
	ctx := context.Background()
	admin, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatalf("连接迁移测试库失败: %v", err)
	}
	dbName := fmt.Sprintf("migration_upgrade_%d", time.Now().UnixNano())
	identifier := pgx.Identifier{dbName}.Sanitize()
	if _, err := admin.Exec(ctx, "CREATE DATABASE "+identifier); err != nil {
		admin.Close(ctx)
		t.Fatalf("创建升级测试库失败: %v", err)
	}
	t.Cleanup(func() {
		_, _ = admin.Exec(context.Background(), "DROP DATABASE IF EXISTS "+identifier+" WITH (FORCE)")
		_ = admin.Close(context.Background())
	})
	config, err := pgx.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	config.Database = dbName
	conn, err := pgx.ConnectConfig(ctx, config)
	if err != nil {
		t.Fatalf("连接升级测试库失败: %v", err)
	}
	t.Cleanup(func() { _ = conn.Close(context.Background()) })
	return conn
}

// 真实升级：0043 旧库存在空 raw_json 与旧同步指纹，许可证迁移（现 0045）必须安全执行并触发自愈。
func TestIntegrationCatalogLicenseUpgradeWithExistingRows(t *testing.T) {
	ctx := t.Context()
	conn := newUpgradeTestDB(t)
	dir := t.TempDir()
	schemaDir := filepath.Join(dir, "schema")
	migrationDir := filepath.Join(dir, "migrations")
	copySQLFiles(t, "../../../db/schema", schemaDir)
	copySQLFilesThrough(t, "../../../db/migrations", migrationDir, 43)
	applyUp(ctx, conn, schemaDir, migrationDir)

	if _, err := conn.Exec(ctx, `
		INSERT INTO model_catalog_items
			(source, provider_id, provider_name, external_id, name, raw_json)
		VALUES
			('models.dev', 'empty', 'Legacy', 'empty', 'Empty', ''),
			('models.dev', 'blank', 'Legacy', 'blank', 'Blank', '   '),
			('models.dev', 'valid', 'Legacy', 'valid', 'Valid',
			 '{"license":" Apache-2.0 ","future":{"enabled":true}}');
		INSERT INTO model_source_sync (source, status, payload_hash)
		VALUES ('models.dev', 'ok', repeat('a',64)), ('other', 'ok', 'keep')`); err != nil {
		t.Fatalf("写入升级前存量行失败: %v", err)
	}
	copySQLFilesThrough(t, "../../../db/migrations", migrationDir, 45)
	applyUp(ctx, conn, schemaDir, migrationDir)

	for _, tc := range []struct{ provider, want string }{
		{"empty", ""}, {"blank", ""}, {"valid", "Apache-2.0"},
	} {
		var got *string
		if err := conn.QueryRow(ctx,
			"SELECT license FROM model_catalog_items WHERE provider_id=$1", tc.provider).Scan(&got); err != nil {
			t.Fatalf("读取 %s 的迁移结果失败: %v", tc.provider, err)
		}
		if tc.want == "" && got != nil {
			t.Fatalf("%s 的空 raw_json 不应产生许可证: %q", tc.provider, *got)
		}
		if tc.want != "" && (got == nil || *got != tc.want) {
			t.Fatalf("%s 的许可证 = %v，想要 %s", tc.provider, got, tc.want)
		}
	}
	var reset bool
	if err := conn.QueryRow(ctx,
		"SELECT payload_hash IS NULL FROM model_source_sync WHERE source='models.dev'").Scan(&reset); err != nil || !reset {
		t.Fatalf("models.dev 的旧同步指纹未失效: %v err=%v", reset, err)
	}
	var other string
	if err := conn.QueryRow(ctx,
		"SELECT payload_hash FROM model_source_sync WHERE source='other'").Scan(&other); err != nil || other != "keep" {
		t.Fatalf("其他来源不应被重置: %q err=%v", other, err)
	}
}

func copySQLFiles(t *testing.T, from, to string) {
	t.Helper()
	files, err := filepath.Glob(filepath.Join(from, "*.sql"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(to, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, file := range files {
		body, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(to, filepath.Base(file)), body, 0o600); err != nil {
			t.Fatal(err)
		}
	}
}

func copySQLFilesThrough(t *testing.T, from, to string, maxVersion int) {
	t.Helper()
	copySQLFiles(t, from, to)
	entries, err := os.ReadDir(to)
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		var version int
		if _, err := fmt.Sscanf(entry.Name(), "%04d_", &version); err != nil || version > maxVersion {
			if err := os.Remove(filepath.Join(to, entry.Name())); err != nil {
				t.Fatal(err)
			}
		}
	}
}
