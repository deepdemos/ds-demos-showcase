package migration

import (
	"context"
	"os"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

func legacyIntegrationPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL 未设置，跳过迁移集成测试（CI 提供）")
	}
	pool, err := pgxpool.New(context.Background(), dsn)
	if err != nil {
		t.Fatalf("连接测试库失败: %v", err)
	}
	t.Cleanup(pool.Close)
	return pool
}

func legacyCleanupLedger(t *testing.T, pool *pgxpool.Pool, env, source string) {
	t.Helper()
	clean := func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM legacy_pending_claims WHERE env = $1 AND source = $2`, env, source)
		_, _ = pool.Exec(context.Background(), `DELETE FROM legacy_entity_mappings WHERE env = $1 AND source = $2`, env, source)
	}
	clean()
	t.Cleanup(clean)
}

func legacyCleanup(t *testing.T, pool *pgxpool.Pool, env, source string) {
	t.Helper()
	ctx := context.Background()
	clean := func() {
		for _, q := range []string{
			`DELETE FROM legacy_pending_claims WHERE env = $1 AND source = $2`,
			`DELETE FROM legacy_entity_mappings WHERE env = $1 AND source = $2`,
			`DELETE FROM model_aliases WHERE alias LIKE 'it843-%' OR model_id IN (SELECT id FROM models WHERE slug LIKE 'it843-%')`,
			`DELETE FROM demos WHERE slug LIKE 'it843-%'`,
			`DELETE FROM tasks WHERE slug LIKE 'it843-%'`,
			`DELETE FROM classifications WHERE slug LIKE 'it843-%'`,
			`DELETE FROM models WHERE slug LIKE 'it843-%'`,
		} {
			var err error
			if strings.Contains(q, "$1") {
				_, err = pool.Exec(ctx, q, env, source)
			} else {
				_, err = pool.Exec(ctx, q)
			}
			if err != nil {
				t.Logf("清理 SQL 失败（忽略）: %s: %v", q, err)
			}
		}
	}
	clean()
	t.Cleanup(clean)
}

func mustExec843(t *testing.T, pool *pgxpool.Pool, q string, args ...any) {
	t.Helper()
	if _, err := pool.Exec(context.Background(), q, args...); err != nil {
		t.Fatalf("执行 SQL 失败: %v\n%s", err, q)
	}
}

func queryInt843(t *testing.T, pool *pgxpool.Pool, q string, args ...any) int64 {
	t.Helper()
	var n int64
	if err := pool.QueryRow(context.Background(), q, args...).Scan(&n); err != nil {
		t.Fatalf("查询失败: %v\n%s", err, q)
	}
	return n
}

func insertTargetDemo843(t *testing.T, pool *pgxpool.Pool, slug, title string) int64 {
	t.Helper()
	ctx := context.Background()
	var id, rev int64
	if err := pool.QueryRow(ctx, `
		INSERT INTO demos (slug, title, moderation_state, lifecycle_state)
		VALUES ($1, $2, 'approved', 'published') RETURNING id`, slug, title).Scan(&id); err != nil {
		t.Fatalf("建目标作品失败: %v", err)
	}
	if err := pool.QueryRow(ctx, `
		INSERT INTO demo_revisions (demo_id, rev_no, demo_type, source)
		VALUES ($1, 1, 'web', 'upload') RETURNING id`, id).Scan(&rev); err != nil {
		t.Fatalf("建目标版本失败: %v", err)
	}
	mustExec843(t, pool, `UPDATE demos SET current_revision_id = $1 WHERE id = $2`, rev, id)
	return id
}

func seedTargetModel843(t *testing.T, pool *pgxpool.Pool, slug, name, status, resolution string) int64 {
	t.Helper()
	var id int64
	if err := pool.QueryRow(context.Background(), `
		INSERT INTO models (slug, name, vendor, status, resolution)
		VALUES ($1, $2, 'IT843', $3, $4) RETURNING id`, slug, name, status, resolution).Scan(&id); err != nil {
		t.Fatalf("种目标模型失败: %v", err)
	}
	return id
}

func seedTargetClassification843(t *testing.T, pool *pgxpool.Pool, dim, slug, label string, aliases []string) int64 {
	t.Helper()
	if aliases == nil {
		aliases = []string{}
	}
	var id int64
	if err := pool.QueryRow(context.Background(), `
		INSERT INTO classifications (dimension, slug, label, aliases)
		VALUES ($1, $2, $3, $4::text[]) RETURNING id`, dim, slug, label, aliases).Scan(&id); err != nil {
		t.Fatalf("种目标分类失败: %v", err)
	}
	return id
}

func seedTargetTask843(t *testing.T, pool *pgxpool.Pool, slug, title, status string) int64 {
	t.Helper()
	var id int64
	if err := pool.QueryRow(context.Background(), `
		INSERT INTO tasks (slug, title, title_key, title_norm, status)
		VALUES ($1, $2, $3, $4, $5) RETURNING id`,
		slug, title, legacyTitleKey(title), legacyTitleNorm(title), status).Scan(&id); err != nil {
		t.Fatalf("种目标题目失败: %v", err)
	}
	return id
}

func TestIntegrationLegacyImportModelsClassificationsTasks(t *testing.T) {
	pool := legacyIntegrationPool(t)
	ctx := context.Background()
	env, source := "it-843", "it-legacy"
	cleanup := func() { legacyCleanup(t, pool, env, source) }
	cleanup()
	t.Cleanup(func() { legacyCleanup(t, pool, env, source) })

	// ---- 目标侧已有实体：站内实体 / 上游目录 / 历史别名 / 歧义别名 ----
	site := seedTargetModel843(t, pool, "it843-site", "IT843 Site Model", "active", "exact")
	catalog := seedTargetModel843(t, pool, "it843-catalog", "IT843 Catalog Model", "active", "exact")
	mustExec843(t, pool, `INSERT INTO model_offerings (authority, provider_id, external_id, model_id)
		VALUES ('models.dev', 'it843', 'it843-catalog', $1)`, catalog)
	aliasTarget := seedTargetModel843(t, pool, "it843-alias-target", "IT843 Alias Target", "active", "exact")
	mustExec843(t, pool, `INSERT INTO model_aliases (alias, model_id) VALUES ('it843-shared-alias', $1)`, aliasTarget)
	ambA := seedTargetModel843(t, pool, "it843-amb-a", "IT843 Amb A", "active", "exact")
	ambB := seedTargetModel843(t, pool, "it843-amb-b", "IT843 Amb B", "active", "exact")
	mustExec843(t, pool, `INSERT INTO model_aliases (alias, model_id) VALUES ('it843-amb-alias', $1), ('it843-amb-alias', $2)`, ambA, ambB)
	tagonly := seedTargetModel843(t, pool, "it843-tagonly", "IT843 Tag Only Model", "active", "exact")
	mustExec843(t, pool, `INSERT INTO model_aliases (alias, model_id) VALUES ('it843-amb-existing', $1)`, ambA)

	genre := seedTargetClassification843(t, pool, "genre", "it843-genre", "IT843 类型", nil)
	tech := seedTargetClassification843(t, pool, "technique", "it843-tech", "IT843 技术", nil)
	subj := seedTargetClassification843(t, pool, "subject", "it843-subj", "IT843 题材", []string{"IT843 别名"})
	seedTargetClassification843(t, pool, "genre", "it843-both", "IT843 两边", nil)
	seedTargetClassification843(t, pool, "subject", "it843-both", "IT843 两边", nil)

	siteTask := seedTargetTask843(t, pool, "it843-task-site", "IT843 既有题目", "active")
	demo1 := insertTargetDemo843(t, pool, "it843-demo-1", "IT843 作品一")
	demo2 := insertTargetDemo843(t, pool, "it843-demo-2", "IT843 作品二")

	// ---- 旧站批次包 ----
	dir := writeLegacyFixture(t, "batch-843", legacyFixtureData{
		Demos: []LegacyDemoRow{
			{ID: "1", Slug: "it843-demo-1", Title: "IT843 作品一", ModelHint: "it843-hint"},
			{ID: "2", Slug: "it843-demo-2", Title: "IT843 作品二"},
			{ID: "3", Slug: "it843-demo-3", Title: "IT843 无目标作品"},
		},
		Models: []LegacyModelRow{
			{ID: "1", Slug: "it843-site", Name: "Old Site", Status: "active", Resolution: "exact"},
			{ID: "2", Slug: "it843-catalog", Name: "Old Catalog", Status: "active", Resolution: "exact"},
			{ID: "3", Slug: "it843-shared-alias", Name: "Old Alias", Status: "active", Resolution: "exact"},
			{ID: "4", Slug: "it843-new", Name: "IT843 New Model", Vendor: "IT843", Status: "active", Resolution: "exact"},
			{ID: "5", Slug: "it843-unverified", Name: "IT843 Unverified Model", Status: "unverified", Resolution: "guess"},
			{ID: "6", Slug: "it843-dup", Name: "IT843 Dup Model", Status: "active", Resolution: "exact"},
			{ID: "7", Slug: "it843-dup", Name: "IT843 Dup Model", Status: "active", Resolution: "exact"},
			{ID: "8", Slug: "it843-amb-alias", Name: "IT843 Ambiguous Alias", Status: "active", Resolution: "exact"},
			{ID: "50", Slug: "it843-merged-model", Name: "IT843 Merged Model", Status: "deprecated", Resolution: "exact", MergedIntoID: "1"},
		},
		ModelAliases: []LegacyModelAliasRow{
			{Alias: "it843-old-alias", ModelID: "1"},
			{Alias: "it843-amb-existing", ModelID: "1"},
			{Alias: "it843-orphan-alias", ModelID: "999"},
		},
		Tags: []LegacyTagRow{
			{ID: "101", Key: "type", Value: "it843-genre"},
			{ID: "102", Key: "category", Value: "IT843 技术"},
			{ID: "103", Key: "subject", Value: "IT843 别名"},
			{ID: "104", Key: "game", Value: "it843-new-subject"},
			{ID: "105", Key: "game", Value: "it843-both"},
			{ID: "106", Key: "type", Value: "it843-unknown"},
			{ID: "107", Key: "model", Value: "it843-tagonly"},
			{ID: "108", Key: "model", Value: "it843-unverified"},
			{ID: "109", Key: "platform", Value: "web"},
		},
		Tasks: []LegacyTaskRow{
			{ID: "201", Slug: "it843-task-site", Title: "旧题一", Status: "active"},
			{ID: "202", Slug: "it843-task-new", Title: "IT843 新题目", Category: "cat", Status: "active"},
			{ID: "203", Slug: "it843-task-dup", Title: "IT843 新题目", Status: "active"},
			{ID: "204", Slug: "it843-task-merged", Title: "IT843 合并题", Status: "merged", MergedIntoID: "202"},
			{ID: "205", Slug: "it843-task-bad", Title: "IT843 候选题", Status: "candidate"},
		},
		DemoModels: []LegacyDemoModelRow{
			{DemoID: "1", ModelID: "1"},
			{DemoID: "1", ModelID: "2"},
			{DemoID: "1", ModelID: "5"},
			{DemoID: "1", ModelID: "8"},
			{DemoID: "1", ModelID: "999"},
			{DemoID: "2", ModelID: "50"},
			{DemoID: "3", ModelID: "1"},
		},
		DemoTags: []LegacyDemoTagRow{
			{DemoID: "1", TagID: "101"},
			{DemoID: "2", TagID: "101"},
			{DemoID: "1", TagID: "103"},
			{DemoID: "1", TagID: "104"},
			{DemoID: "1", TagID: "105"},
			{DemoID: "1", TagID: "106"},
			{DemoID: "1", TagID: "107"},
			{DemoID: "2", TagID: "108"},
			{DemoID: "1", TagID: "999"},
			{DemoID: "1", TagID: "109"},
		},
		DemoTasks: []LegacyDemoTaskRow{
			{DemoID: "1", TaskID: "201"},
			{DemoID: "2", TaskID: "202"},
			{DemoID: "2", TaskID: "204"},
			{DemoID: "1", TaskID: "205"},
			{DemoID: "3", TaskID: "201"},
		},
	})
	pkg, err := LoadLegacyPackage(dir)
	if err != nil {
		t.Fatalf("加载夹具失败: %v", err)
	}
	opts := LegacyImportOptions{Env: env, Source: source}
	res, err := LegacyImport(ctx, pool, opts, pkg)
	if err != nil {
		t.Fatalf("首次导入失败: %v", err)
	}
	if res.Status != "completed" || res.Counts.Pending == 0 || len(res.Pending) == 0 {
		t.Fatalf("首次导入报告不符合预期: %+v", res)
	}
	if res.Counts.Models.Created < 4 || res.Counts.Models.MatchedSite < 1 ||
		res.Counts.Models.MatchedCatalog < 1 || res.Counts.Models.MatchedAlias < 1 ||
		res.Counts.Models.Pending < 1 || res.Counts.Models.Unverified < 1 {
		t.Fatalf("模型映射计数不符合预期: %+v", res.Counts.Models)
	}
	if res.Counts.Classifications.Created != 1 || res.Counts.Classifications.Pending != 2 ||
		res.Counts.Classifications.MatchedAlias != 1 || res.Counts.SkippedTagKeys["platform"] != 1 {
		t.Fatalf("分类映射计数不符合预期: %+v skipped=%v", res.Counts.Classifications, res.Counts.SkippedTagKeys)
	}
	if res.Counts.Tasks.Created != 2 || res.Counts.Tasks.Pending != 1 || res.Counts.Tasks.MatchedSite != 2 {
		t.Fatalf("题目映射计数不符合预期: %+v", res.Counts.Tasks)
	}
	if res.Counts.ModelAliases.Applied != 1 || res.Counts.ModelAliases.Pending != 2 {
		t.Fatalf("模型别名计数不符合预期: %+v", res.Counts.ModelAliases)
	}
	if res.Counts.ModelClaims.Applied != 4 || res.Counts.ModelClaims.Pending != 5 {
		t.Fatalf("模型声明计数不符合预期: %+v", res.Counts.ModelClaims)
	}
	if res.Counts.ClassificationClaims.Applied != 4 || res.Counts.ClassificationClaims.Pending != 2 {
		t.Fatalf("分类声明计数不符合预期: %+v", res.Counts.ClassificationClaims)
	}
	if res.Counts.TaskClaims.Applied != 2 || res.Counts.TaskClaims.Unchanged != 1 || res.Counts.TaskClaims.Pending != 2 {
		t.Fatalf("题目声明计数不符合预期: %+v", res.Counts.TaskClaims)
	}
	if res.Counts.TagClaims.Pending != 1 || res.Counts.TagClaims.Skipped != 1 {
		t.Fatalf("未知标签关系计数不符合预期: %+v", res.Counts.TagClaims)
	}
	if res.Counts.ModelHints.Pending != 1 {
		t.Fatalf("模型提示待核计数不符合预期: %+v", res.Counts.ModelHints)
	}
	for _, wantReason := range []string{
		"ambiguous-model-alias", "unverified-model:unverified/guess", "unverified-model",
		"ambiguous-classification", "unknown-classification", "missing-model", "missing-target-demo",
		"unsupported-task-status:candidate", "ambiguous-alias", "unverified-model-hint", "missing-tag",
	} {
		if res.PendingByReason[wantReason] == 0 {
			t.Fatalf("待核清单缺少原因 %q: %+v", wantReason, res.PendingByReason)
		}
	}

	// ---- 目标库状态断言 ----
	if got := queryInt843(t, pool, `SELECT count(*) FROM models WHERE slug = 'it843-dup'`); got != 1 {
		t.Fatalf("重名旧模型应多对一复用同一目标，实际目标行数=%d", got)
	}
	var unvStatus, unvResolution string
	if err := pool.QueryRow(ctx, `SELECT status, resolution FROM models WHERE slug = 'it843-unverified'`).Scan(&unvStatus, &unvResolution); err != nil {
		t.Fatal(err)
	}
	if unvStatus != "unverified" || unvResolution != "guess" {
		t.Fatalf("未核验状态未保留: %s/%s", unvStatus, unvResolution)
	}
	var mergedInto int64
	if err := pool.QueryRow(ctx, `SELECT merged_into_id FROM models WHERE slug = 'it843-merged-model'`).Scan(&mergedInto); err != nil {
		t.Fatal(err)
	}
	if mergedInto != site {
		t.Fatalf("旧合并模型归宿 = %d，想要 %d", mergedInto, site)
	}
	if got := queryInt843(t, pool, `SELECT count(*) FROM classifications WHERE dimension = 'subject' AND slug = 'it843-new-subject'`); got != 1 {
		t.Fatalf("开放题材应只创建一次，实际=%d", got)
	}
	if got := queryInt843(t, pool, `SELECT count(*) FROM tasks WHERE title_key = $1`, legacyTitleKey("IT843 新题目")); got != 1 {
		t.Fatalf("重名题目应多对一复用，实际=%d", got)
	}
	var mergedTask int64
	if err := pool.QueryRow(ctx, `SELECT merged_into_id FROM tasks WHERE slug = 'it843-task-merged'`).Scan(&mergedTask); err != nil {
		t.Fatal(err)
	}
	var newTask int64
	if err := pool.QueryRow(ctx, `SELECT id FROM tasks WHERE slug = 'it843-task-new'`).Scan(&newTask); err != nil {
		t.Fatal(err)
	}
	if mergedTask != newTask {
		t.Fatalf("合并题目归宿 = %d，想要 %d", mergedTask, newTask)
	}
	if got := queryInt843(t, pool, `SELECT count(*) FROM model_aliases WHERE alias = 'it843-old-alias' AND model_id = $1`, site); got != 1 {
		t.Fatalf("历史别名未落到目标模型，实际=%d", got)
	}
	if got := queryInt843(t, pool, `SELECT count(*) FROM model_aliases WHERE alias = 'it843-amb-existing'`); got != 1 {
		t.Fatalf("冲突别名不应被改写/追加，实际=%d", got)
	}
	if got := queryInt843(t, pool, `SELECT count(*) FROM demo_revision_models WHERE revision_id = (SELECT current_revision_id FROM demos WHERE id = $1)`, demo1); got != 3 {
		t.Fatalf("作品一正式模型声明应为 3 条（site+catalog+legacy_tag），实际=%d", got)
	}
	if got := queryInt843(t, pool, `SELECT count(*) FROM demo_revision_models WHERE model_id = (SELECT id FROM models WHERE slug = 'it843-unverified')`); got != 0 {
		t.Fatalf("未核验模型不得写入正式模型声明，实际=%d", got)
	}
	if got := queryInt843(t, pool, `SELECT count(*) FROM demo_revision_models r JOIN demos d ON d.current_revision_id = r.revision_id WHERE d.id = $1 AND r.model_id = $2 AND r.source = 'migration'`, demo2, site); got != 1 {
		t.Fatalf("合并模型声明应沿合并链落到目标模型，实际=%d", got)
	}
	if got := queryInt843(t, pool, `SELECT count(*) FROM demo_revision_models r JOIN demos d ON d.current_revision_id = r.revision_id WHERE d.id = $1 AND r.model_id = $2 AND r.source = 'legacy_tag'`, demo1, tagonly); got != 1 {
		t.Fatalf("旧 model 标签应保留为 legacy_tag 声明，实际=%d", got)
	}
	if got := queryInt843(t, pool, `SELECT count(*) FROM demo_classifications WHERE demo_id = $1`, demo1); got != 3 {
		t.Fatalf("作品一分类关联应为 3（genre+subject别名+新subject），实际=%d", got)
	}
	if got := queryInt843(t, pool, `SELECT count(*) FROM demo_classifications WHERE demo_id = $1`, demo2); got != 1 {
		t.Fatalf("作品二分类关联应为 1，实际=%d", got)
	}
	if got := queryInt843(t, pool, `SELECT count(*) FROM demo_task_overrides WHERE demo_id = $1 AND task_id = $2`, demo1, siteTask); got != 1 {
		t.Fatalf("作品一题目关联缺失，实际=%d", got)
	}
	if got := queryInt843(t, pool, `SELECT count(*) FROM demo_task_overrides WHERE demo_id = $1`, demo2); got != 1 {
		t.Fatalf("作品二题目关联应去重为 1（原题 + 合并题归到同一目标），实际=%d", got)
	}
	for _, reason := range []string{"ambiguous-model-alias", "unverified-model:unverified/guess", "ambiguous-classification", "missing-target-demo", "unverified-model-hint"} {
		if got := queryInt843(t, pool, `SELECT count(*) FROM legacy_pending_claims WHERE env=$1 AND source=$2 AND reason=$3`, env, source, reason); got < 1 {
			t.Fatalf("待核清单持久化缺少原因 %s，实际=%d", reason, got)
		}
	}

	// ---- 重复导入：不重复建对象、不重复挂关系、待核清单不重复 ----
	beforeModels := queryInt843(t, pool, `SELECT count(*) FROM models WHERE slug LIKE 'it843-%'`)
	beforeClassifications := queryInt843(t, pool, `SELECT count(*) FROM classifications WHERE slug LIKE 'it843-%'`)
	beforeTasks := queryInt843(t, pool, `SELECT count(*) FROM tasks WHERE slug LIKE 'it843-%'`)
	beforeMappings := queryInt843(t, pool, `SELECT count(*) FROM legacy_entity_mappings WHERE env=$1 AND source=$2`, env, source)
	beforePending := queryInt843(t, pool, `SELECT count(*) FROM legacy_pending_claims WHERE env=$1 AND source=$2`, env, source)
	res2, err := LegacyImport(ctx, pool, opts, pkg)
	if err != nil {
		t.Fatalf("重复导入失败: %v", err)
	}
	if res2.Counts.Models.Created != 0 || res2.Counts.Models.MatchedSite != 0 ||
		res2.Counts.Models.MatchedCatalog != 0 || res2.Counts.Models.MatchedAlias != 0 ||
		res2.Counts.Classifications.Created != 0 || res2.Counts.Tasks.Created != 0 ||
		res2.Counts.ModelAliases.Applied != 0 || res2.Counts.ModelClaims.Applied != 0 ||
		res2.Counts.ClassificationClaims.Applied != 0 || res2.Counts.TaskClaims.Applied != 0 {
		t.Fatalf("重复导入不应新建任何实体/关系: %+v", res2.Counts)
	}
	if res2.Counts.Models.Unchanged == 0 || res2.Counts.ClassificationClaims.Unchanged == 0 || res2.Counts.TaskClaims.Unchanged == 0 {
		t.Fatalf("重复导入应把已有映射计为 unchanged: %+v", res2.Counts)
	}
	if len(res2.Pending) != len(res.Pending) {
		t.Fatalf("重复导入待核清单条数变化：%d -> %d", len(res.Pending), len(res2.Pending))
	}
	if got := queryInt843(t, pool, `SELECT count(*) FROM models WHERE slug LIKE 'it843-%'`); got != beforeModels {
		t.Fatalf("重复导入模型数变化：%d -> %d", beforeModels, got)
	}
	if got := queryInt843(t, pool, `SELECT count(*) FROM classifications WHERE slug LIKE 'it843-%'`); got != beforeClassifications {
		t.Fatalf("重复导入分类数变化：%d -> %d", beforeClassifications, got)
	}
	if got := queryInt843(t, pool, `SELECT count(*) FROM tasks WHERE slug LIKE 'it843-%'`); got != beforeTasks {
		t.Fatalf("重复导入题目数变化：%d -> %d", beforeTasks, got)
	}
	if got := queryInt843(t, pool, `SELECT count(*) FROM legacy_entity_mappings WHERE env=$1 AND source=$2`, env, source); got != beforeMappings {
		t.Fatalf("重复导入映射账本条数变化：%d -> %d", beforeMappings, got)
	}
	if got := queryInt843(t, pool, `SELECT count(*) FROM legacy_pending_claims WHERE env=$1 AND source=$2`, env, source); got != beforePending {
		t.Fatalf("重复导入待核清单行数变化：%d -> %d", beforePending, got)
	}
	if got := queryInt843(t, pool, `SELECT count(*) FROM demo_revision_models WHERE revision_id = (SELECT current_revision_id FROM demos WHERE id = $1)`, demo1); got != 3 {
		t.Fatalf("重复导入后正式模型声明应仍为 3，实际=%d", got)
	}
	if got := queryInt843(t, pool, `SELECT count(*) FROM demo_classifications WHERE demo_id = $1`, demo1); got != 3 {
		t.Fatalf("重复导入后分类关联应仍为 3，实际=%d", got)
	}
	_ = tech
	_ = subj
	_ = ambA
	_ = ambB
	_ = genre

	// ---- plan 只读预演：使用独立 env/source，事务回滚后不落任何行 ----
	planOpts := LegacyImportOptions{Env: "it-843-plan", Source: "it-plan"}
	legacyCleanupLedger(t, pool, planOpts.Env, planOpts.Source)
	planRes, err := LegacyPlan(ctx, pool, planOpts, pkg)
	if err != nil {
		t.Fatalf("预演失败: %v", err)
	}
	if planRes.Status != "planned" || !planRes.DryRun || planRes.Counts.Models.Total != 9 || planRes.Counts.Pending == 0 {
		t.Fatalf("预演报告不符合预期: %+v", planRes)
	}
	if got := queryInt843(t, pool, `SELECT count(*) FROM legacy_entity_mappings WHERE env=$1 AND source=$2`, planOpts.Env, planOpts.Source); got != 0 {
		t.Fatalf("预演不应落映射记录，实际=%d", got)
	}
	if got := queryInt843(t, pool, `SELECT count(*) FROM legacy_pending_claims WHERE env=$1 AND source=$2`, planOpts.Env, planOpts.Source); got != 0 {
		t.Fatalf("预演不应落待核记录，实际=%d", got)
	}
	if got := queryInt843(t, pool, `SELECT count(*) FROM models WHERE slug LIKE 'it843-%'`); got != beforeModels {
		t.Fatalf("预演不应新增模型：%d -> %d", beforeModels, got)
	}
}

func TestIntegrationLegacyClassificationMappingSurvivesDimensionChanges(t *testing.T) {
	pool := legacyIntegrationPool(t)
	ctx := context.Background()
	env, source := "it-843-cls", "it-legacy"
	legacyCleanup(t, pool, env, source)
	t.Cleanup(func() { legacyCleanup(t, pool, env, source) })

	srcGenre := seedTargetClassification843(t, pool, "genre", "it843-cls-a", "IT843 分类甲", nil)
	dstGenre := seedTargetClassification843(t, pool, "genre", "it843-cls-b", "IT843 分类乙", nil)
	demo := insertTargetDemo843(t, pool, "it843-demo-cls", "IT843 分类作品")
	dir := writeLegacyFixture(t, "batch-cls", legacyFixtureData{
		Demos: []LegacyDemoRow{{ID: "1", Slug: "it843-demo-cls", Title: "IT843 分类作品"}},
		Tags: []LegacyTagRow{
			{ID: "301", Key: "type", Value: "it843-cls-a"},
		},
		DemoTags: []LegacyDemoTagRow{{DemoID: "1", TagID: "301"}},
	})
	pkg, err := LoadLegacyPackage(dir)
	if err != nil {
		t.Fatal(err)
	}
	opts := LegacyImportOptions{Env: env, Source: source}
	res, err := LegacyImport(ctx, pool, opts, pkg)
	if err != nil || res.Counts.ClassificationClaims.Applied != 1 {
		t.Fatalf("首次导入分类失败: %v %+v", err, res)
	}
	// 分类维度/归并调整：同维度合并源到目标后再次导入，映射记录仍指向旧源分类，
	// 但关系必须落到最终目标且不得新建分类项。
	mustExec843(t, pool, `UPDATE classifications SET status='deprecated', merged_into_id=$1 WHERE id=$2`, dstGenre, srcGenre)
	// 同时插入一个不同维度同名分类，验证映射账本优先、不会因当前候选变多而误判歧义。
	seedTargetClassification843(t, pool, "subject", "it843-cls-a", "IT843 分类甲（同名题材）", nil)
	beforeCount := queryInt843(t, pool, `SELECT count(*) FROM classifications WHERE slug LIKE 'it843-cls-%'`)
	res2, err := LegacyImport(ctx, pool, opts, pkg)
	if err != nil {
		t.Fatalf("再导入失败: %v", err)
	}
	if res2.Counts.Classifications.Created != 0 || res2.Counts.Classifications.Pending != 0 {
		t.Fatalf("分类调整后不应重建或误判待核: %+v", res2.Counts.Classifications)
	}
	if got := queryInt843(t, pool, `SELECT count(*) FROM classifications WHERE slug LIKE 'it843-cls-%'`); got != beforeCount {
		t.Fatalf("分类调整后不应新建分类项：%d -> %d", beforeCount, got)
	}
	if got := queryInt843(t, pool, `SELECT count(*) FROM demo_classifications WHERE demo_id=$1 AND classification_id=$2 AND dimension='genre'`, demo, dstGenre); got != 1 {
		t.Fatalf("关系应沿分类合并归宿落到目标分类，实际=%d", got)
	}
	if got := queryInt843(t, pool, `SELECT count(*) FROM legacy_entity_mappings WHERE env=$1 AND source=$2 AND entity_type='classification' AND old_id='301'`, env, source); got != 1 {
		t.Fatalf("来源 ID 映射记录应保持唯一，实际=%d", got)
	}
}
