package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/identity"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/domain/migration"
)

func writeHTTPAPILegacyFixture(t *testing.T, batch string) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "data"), 0o755); err != nil {
		t.Fatal(err)
	}
	rowsByTable := map[string][]string{
		"demos":         {`{"id":1,"slug":"it843api-demo","title":"IT843 API 作品","status":"approved","sites":"deep","model_hint":"IT843 API Model"}`},
		"models":        {`{"id":1,"slug":"it843api-model","name":"IT843 API Model","vendor":"IT843","status":"active","resolution":"exact","merged_into_id":null}`},
		"model_aliases": {`{"alias":"it843api-alias","model_id":1}`},
		"demo_models":   {`{"demo_id":1,"model_id":1}`},
		"tags":          {`{"id":1,"key":"type","value":"it843api-genre"}`},
		"demo_tags":     {`{"demo_id":1,"tag_id":1}`},
		"tasks":         {`{"id":1,"slug":"it843api-task","title":"IT843API题目","category":null,"status":"active","merged_into_id":null}`},
		"demo_tasks":    {`{"demo_id":1,"task_id":1}`},
	}
	tables := []string{"demos", "prompts", "users", "models", "model_aliases", "demo_models", "tags", "demo_tags", "tasks", "demo_tasks"}
	emptySum := sha256.Sum256(nil)
	emptySHA := hex.EncodeToString(emptySum[:])
	specs := make([]map[string]any, 0, len(tables))
	byTable := map[string]int64{}
	var totalRows int64
	for _, name := range tables {
		rows := rowsByTable[name]
		spec := map[string]any{
			"name": name, "columns": []string{"id"}, "rows": len(rows), "bytes": 0,
			"sha256": emptySHA, "archivePath": nil,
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
		byTable[name] = int64(len(rows))
		totalRows += int64(len(rows))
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
		"tables":       specs,
		"files":        map[string]any{"count": 0, "bytes": 0, "digest": emptySHA, "entries": []any{}},
		"quarantine":   map[string]any{"count": 0},
		"missingFiles": []any{},
		"skipped":      map[string]any{"items": 0, "byReason": map[string]any{}, "filesystem": []any{}, "demos": []any{}, "tables": []any{}},
		"recheck":      map[string]any{"changes": []any{}, "appeared": []any{}, "summary": map[string]any{}},
		"summary": map[string]any{
			"candidateWorks": 1, "exportedWorks": 1, "quarantinedWorks": 0, "excludedDemos": 0,
			"tables": map[string]any{"count": len(tables), "rows": totalRows, "byTable": byTable},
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

func writeHTTPAPIRecoveryPoint(t *testing.T, env, targetID string) string {
	t.Helper()
	dir := t.TempDir()
	artifact := []byte("SYNTHETIC_BACKUP_843")
	if err := os.WriteFile(filepath.Join(dir, "backup.bin"), artifact, 0o644); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(artifact)
	spec := map[string]any{
		"format": "legacy-migration-recovery-point/v1", "env": env, "targetId": targetID,
		"createdAt": "2026-12-20T00:00:00Z", "backupId": "rp-843", "artifact": "backup.bin",
		"sha256": hex.EncodeToString(sum[:]),
	}
	raw, err := json.Marshal(spec)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "recovery.json")
	if err := os.WriteFile(path, raw, 0o644); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestIntegrationLegacyEntityImportSearchFilterAuthorPage(t *testing.T) {
	h, _, idSvc := newIdempotencyHandler(t)
	pool := integrationPool(t)
	ctx := context.Background()
	env, source := "it-843-api", "it-legacy-api"
	cleanup := func() {
		for _, sql := range []string{
			`DELETE FROM migration_records WHERE env=$1 AND source=$2`,
			`DELETE FROM migration_batches WHERE env=$1 AND source=$2`,
		} {
			_, _ = pool.Exec(ctx, sql, env, source)
		}
		for _, sql := range []string{
			`DELETE FROM model_aliases WHERE alias LIKE 'it843api-%' OR model_id IN (SELECT id FROM models WHERE slug LIKE 'it843api-%')`,
			`DELETE FROM demos WHERE slug LIKE 'it843api-%'`,
			`DELETE FROM tasks WHERE slug LIKE 'it843api-%'`,
			`DELETE FROM classifications WHERE slug LIKE 'it843api-%'`,
			`DELETE FROM models WHERE slug LIKE 'it843api-%'`,
		} {
			_, _ = pool.Exec(ctx, sql)
		}
		_, _ = pool.Exec(ctx, `DELETE FROM migration_target_identity`)
	}
	cleanup()
	t.Cleanup(cleanup)

	author, _ := registerVerified(t, pool, idSvc, identity.RegisterInput{
		Email: "it843api@example.com", Password: "correct-horse-battery",
		Username: "it843api", DisplayName: "IT843 接口作者",
	})
	t.Cleanup(func() { cleanupAuthor(t, pool, author.Sub) })

	if _, err := pool.Exec(ctx, `
		INSERT INTO classifications (dimension, slug, label, aliases)
		VALUES ('genre', 'it843api-genre', 'IT843API类型', '{}')`); err != nil {
		t.Fatalf("建目标分类失败: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO models (slug, name, vendor, status, resolution)
		VALUES ('it843api-model', 'IT843 API Model', 'IT843', 'active', 'exact')`); err != nil {
		t.Fatalf("建目标模型失败: %v", err)
	}
	var demoID, revID int64
	if err := pool.QueryRow(ctx, `
		INSERT INTO demos (slug, title, author_id, moderation_state, lifecycle_state)
		VALUES ('it843api-demo', 'IT843 API 作品', $1, 'approved', 'draft')
		RETURNING id`, author.UserID).Scan(&demoID); err != nil {
		t.Fatalf("建目标作品失败: %v", err)
	}
	if err := pool.QueryRow(ctx, `
		INSERT INTO demo_revisions (demo_id, rev_no, demo_type, source)
		VALUES ($1, 1, 'web', 'upload') RETURNING id`, demoID).Scan(&revID); err != nil {
		t.Fatalf("建目标版本失败: %v", err)
	}
	if _, err := pool.Exec(ctx, `UPDATE demos SET current_revision_id=$1 WHERE id=$2`, revID, demoID); err != nil {
		t.Fatal(err)
	}
	publishNow(t, pool, "it843api-demo")

	if _, err := pool.Exec(ctx, `
		INSERT INTO migration_target_identity (singleton, env, target_id)
		VALUES (true, $1, $1)
		ON CONFLICT (singleton) DO UPDATE SET env=EXCLUDED.env, target_id=EXCLUDED.target_id`, env); err != nil {
		t.Fatalf("设置目标身份失败: %v", err)
	}
	pkg, err := migration.LoadPackage(writeHTTPAPILegacyFixture(t, "it843api-batch"))
	if err != nil || !pkg.Complete {
		t.Fatalf("加载夹具失败: %v", err)
	}
	storageRoot := t.TempDir()
	adapter, err := migration.NewLegacyAdapter(storageRoot, pool)
	if err != nil {
		t.Fatal(err)
	}
	engine := migration.NewEngine(pool, storageRoot, []migration.Adapter{adapter}, migration.Hooks{})
	opts := migration.TargetOptions{
		Env: env, TargetID: env, Source: source, RecoveryPoint: writeHTTPAPIRecoveryPoint(t, env, env),
		MinFreeMiB: 1, AdapterName: migration.LegacyAdapterName,
	}
	res, err := engine.Import(ctx, opts, pkg)
	if err != nil {
		t.Fatalf("导入失败: %v", err)
	}
	lc := res.Legacy.Counts
	if lc.Models.MatchedSite != 1 || lc.ModelAliases.Applied != 1 || lc.Classifications.MatchedSite != 1 ||
		lc.Tasks.Created != 1 || lc.ModelClaims.Applied != 1 || lc.ClassificationClaims.Applied != 1 ||
		lc.TaskClaims.Applied != 1 || lc.ModelHints.Pending != 1 || len(res.Legacy.Pending) != 1 {
		t.Fatalf("导入映射计数不符合预期: %+v pending=%v", lc, res.Legacy.Pending)
	}
	ver, err := engine.Verify(ctx, opts, pkg)
	if err != nil || !ver.OK {
		t.Fatalf("导入后 verify 应通过: err=%v checks=%+v", err, ver.Checks)
	}

	var modelView, classView, taskView, formalModels int64
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM demo_models WHERE demo_id=$1 AND model_id=(SELECT id FROM models WHERE slug='it843api-model')`, demoID).Scan(&modelView)
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM demo_classifications WHERE demo_id=$1 AND classification_id=(SELECT id FROM classifications WHERE slug='it843api-genre')`, demoID).Scan(&classView)
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM demo_tasks WHERE demo_id=$1 AND task_id=(SELECT id FROM tasks WHERE slug='it843api-task')`, demoID).Scan(&taskView)
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM demo_revision_models WHERE revision_id=$1`, revID).Scan(&formalModels)
	if modelView != 1 || classView != 1 || taskView != 1 || formalModels != 1 {
		t.Fatalf("目标关系视图不完整或 model_hint 误落正式声明: model=%d class=%d task=%d formalModels=%d",
			modelView, classView, taskView, formalModels)
	}

	// 搜索：分类标签文本命中并把 matchedIn 归到 classification。
	query := "IT843API类型"
	rec := httptest.NewRecorder()
	h.ListDemos(rec, httptest.NewRequest(http.MethodGet, "/api/v1/demos", nil), api.ListDemosParams{Q: &query})
	if rec.Code != http.StatusOK {
		t.Fatalf("搜索状态码 = %d，body=%s", rec.Code, rec.Body.String())
	}
	var list api.DemoList
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	if list.Total != 1 || len(list.Items) != 1 || list.Items[0].Slug != "it843api-demo" ||
		list.Items[0].MatchedIn != api.DemoSummaryMatchedInClassification {
		t.Fatalf("搜索未命中导入的分类关系: total=%d items=%+v", list.Total, list.Items)
	}

	// 筛选：分类 / 模型 / 作者各自与组合都应只命中这件导入作品。
	genre, model, authorFilter := []string{"it843api-genre"}, []string{"it843api-model"}, []string{author.Username}
	cases := []struct {
		name   string
		params api.ListDemosParams
		want   int
	}{
		{"分类筛选", api.ListDemosParams{Genre: &genre}, 1},
		{"模型筛选", api.ListDemosParams{Model: &model}, 1},
		{"作者筛选", api.ListDemosParams{Author: &authorFilter}, 1},
		{"组合筛选", api.ListDemosParams{Genre: &genre, Model: &model, Author: &authorFilter}, 1},
		{"未命中的模型筛选", api.ListDemosParams{Model: &[]string{"it843api-no-such"}}, 0},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			h.ListDemos(rec, httptest.NewRequest(http.MethodGet, "/api/v1/demos", nil), tc.params)
			if rec.Code != http.StatusOK {
				t.Fatalf("状态码 = %d，body=%s", rec.Code, rec.Body.String())
			}
			var body api.DemoList
			if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if body.Total != tc.want || len(body.Items) != tc.want {
				t.Fatalf("total=%d items=%d，想要 %d", body.Total, len(body.Items), tc.want)
			}
		})
	}

	// 作者页：公开资料与作者作品列表都能看到导入后的公开作品。
	profileRec := httptest.NewRecorder()
	h.GetUserProfile(profileRec, httptest.NewRequest(http.MethodGet, "/api/v1/users/"+author.Username, nil), author.Username)
	if profileRec.Code != http.StatusOK {
		t.Fatalf("作者页资料 = %d，body=%s", profileRec.Code, profileRec.Body.String())
	}
	var profile api.PublicProfile
	if err := json.Unmarshal(profileRec.Body.Bytes(), &profile); err != nil {
		t.Fatal(err)
	}
	if profile.Username != author.Username || profile.DemoCount != 1 {
		t.Fatalf("作者页资料不符合预期: %+v", profile)
	}
	demosRec := httptest.NewRecorder()
	h.ListUserDemos(demosRec, httptest.NewRequest(http.MethodGet, "/api/v1/users/"+author.Username+"/demos", nil),
		author.Username, api.ListUserDemosParams{})
	if demosRec.Code != http.StatusOK {
		t.Fatalf("作者页作品列表 = %d，body=%s", demosRec.Code, demosRec.Body.String())
	}
	var profileDemos api.ProfileDemoList
	if err := json.Unmarshal(demosRec.Body.Bytes(), &profileDemos); err != nil {
		t.Fatal(err)
	}
	if profileDemos.Total != 1 || len(profileDemos.Items) != 1 || profileDemos.Items[0].Slug != "it843api-demo" {
		t.Fatalf("作者页作品列表不符合预期: %+v", profileDemos)
	}
}
