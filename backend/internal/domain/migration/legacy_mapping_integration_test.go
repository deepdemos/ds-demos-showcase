package migration

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

func newLegacyTestEngine(t *testing.T) (*testEnv, *Engine, TargetOptions) {
	t.Helper()
	te := newTestEnv(t)
	adapter, err := NewLegacyAdapter(te.storageRoot, te.pool)
	if err != nil {
		t.Fatalf("NewLegacyAdapter: %v", err)
	}
	engine := NewEngine(te.pool, te.storageRoot, []Adapter{adapter}, Hooks{})
	opts := TargetOptions{
		Env: "pre", TargetID: "pre-test", Source: "legacy", RecoveryPoint: te.recoveryPath,
		MinFreeMiB: 1, AdapterName: LegacyAdapterName,
	}
	return te, engine, opts
}

func legacyCleanupBusiness(t *testing.T, pool *pgxpool.Pool, prefix string) {
	t.Helper()
	clean := func() {
		ctx := context.Background()
		for _, q := range []string{
			`DELETE FROM demos WHERE slug LIKE $1`,
			`DELETE FROM tasks WHERE slug LIKE $1`,
			`DELETE FROM classifications WHERE slug LIKE $1`,
			`DELETE FROM model_aliases WHERE alias LIKE $1 OR model_id IN (SELECT id FROM models WHERE slug LIKE $1)`,
			`DELETE FROM models WHERE slug LIKE $1`,
		} {
			if _, err := pool.Exec(ctx, q, prefix+"%"); err != nil {
				t.Logf("清理业务数据失败（忽略）: %s: %v", q, err)
			}
		}
	}
	clean()
	t.Cleanup(clean)
}

func legacyExec(t *testing.T, pool *pgxpool.Pool, q string, args ...any) {
	t.Helper()
	if _, err := pool.Exec(context.Background(), q, args...); err != nil {
		t.Fatalf("执行 SQL 失败: %v\n%s", err, q)
	}
}

func legacyCount(t *testing.T, pool *pgxpool.Pool, q string, args ...any) int64 {
	t.Helper()
	var n int64
	if err := pool.QueryRow(context.Background(), q, args...).Scan(&n); err != nil {
		t.Fatalf("查询失败: %v\n%s", err, q)
	}
	return n
}

func seedLegacyModel(t *testing.T, pool *pgxpool.Pool, slug, name, status, resolution string) int64 {
	t.Helper()
	var id int64
	if err := pool.QueryRow(context.Background(), `
		INSERT INTO models (slug, name, vendor, status, resolution)
		VALUES ($1, $2, 'IT843', $3, $4) RETURNING id`, slug, name, status, resolution).Scan(&id); err != nil {
		t.Fatalf("种目标模型失败: %v", err)
	}
	return id
}

func seedLegacyClassification(t *testing.T, pool *pgxpool.Pool, dim, slug, label string, aliases []string) int64 {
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

func seedLegacyTask(t *testing.T, pool *pgxpool.Pool, slug, title, status string) int64 {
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

func seedLegacyDemo(t *testing.T, pool *pgxpool.Pool, slug, title string, withRevision bool) (int64, int64) {
	t.Helper()
	ctx := context.Background()
	var id, rev int64
	if err := pool.QueryRow(ctx, `
		INSERT INTO demos (slug, title, moderation_state, lifecycle_state)
		VALUES ($1, $2, 'approved', 'published') RETURNING id`, slug, title).Scan(&id); err != nil {
		t.Fatalf("建目标作品失败: %v", err)
	}
	if !withRevision {
		return id, 0
	}
	if err := pool.QueryRow(ctx, `
		INSERT INTO demo_revisions (demo_id, rev_no, demo_type, source)
		VALUES ($1, 1, 'web', 'upload') RETURNING id`, id).Scan(&rev); err != nil {
		t.Fatalf("建目标版本失败: %v", err)
	}
	legacyExec(t, pool, `UPDATE demos SET current_revision_id = $1 WHERE id = $2`, rev, id)
	return id, rev
}

func TestIntegrationLegacyMappingModelsTagsTasks(t *testing.T) {
	te, engine, opts := newLegacyTestEngine(t)
	ctx := context.Background()
	legacyCleanupBusiness(t, te.pool, "it843-")
	opts.Source = "it843-legacy"

	// ---- 目标侧已有实体：站内实体 / 上游目录 / 历史别名 / 歧义别名 ----
	site := seedLegacyModel(t, te.pool, "it843-site", "IT843 Site Model", "active", "exact")
	catalog := seedLegacyModel(t, te.pool, "it843-catalog", "IT843 Catalog Model", "active", "exact")
	legacyExec(t, te.pool, `INSERT INTO model_offerings (authority, provider_id, external_id, model_id)
		VALUES ('models.dev', 'it843', 'it843-catalog', $1)`, catalog)
	aliasTarget := seedLegacyModel(t, te.pool, "it843-alias-target", "IT843 Alias Target", "active", "exact")
	legacyExec(t, te.pool, `INSERT INTO model_aliases (alias, model_id) VALUES ('it843-shared-alias', $1)`, aliasTarget)
	ambA := seedLegacyModel(t, te.pool, "it843-amb-a", "IT843 Amb A", "active", "exact")
	ambB := seedLegacyModel(t, te.pool, "it843-amb-b", "IT843 Amb B", "active", "exact")
	legacyExec(t, te.pool, `INSERT INTO model_aliases (alias, model_id) VALUES ('it843-amb-alias', $1), ('it843-amb-alias', $2)`, ambA, ambB)
	seedLegacyModel(t, te.pool, "it843-tagonly", "IT843 Tag Only Model", "active", "exact")
	legacyExec(t, te.pool, `INSERT INTO model_aliases (alias, model_id) VALUES ('it843-amb-existing', $1)`, ambA)

	seedLegacyClassification(t, te.pool, "genre", "it843-genre", "IT843 类型", nil)
	seedLegacyClassification(t, te.pool, "technique", "it843-tech", "IT843 技术", nil)
	seedLegacyClassification(t, te.pool, "subject", "it843-subj", "IT843 题材", []string{"IT843 别名"})
	seedLegacyClassification(t, te.pool, "genre", "it843-both", "IT843 两边", nil)
	seedLegacyClassification(t, te.pool, "subject", "it843-both", "IT843 两边", nil)

	siteTask := seedLegacyTask(t, te.pool, "it843-task-site", "IT843 既有题目", "active")
	demo1, rev1 := seedLegacyDemo(t, te.pool, "it843-demo-1", "IT843 作品一", true)
	demo2, rev2 := seedLegacyDemo(t, te.pool, "it843-demo-2", "IT843 作品二", true)
	_, _ = seedLegacyDemo(t, te.pool, "it843-demo-norev", "IT843 无版本作品", false)

	pkgDir := writeLegacyMappingPackage(t, "batch-843", legacyBigFixture())
	pkg, err := LoadPackage(pkgDir)
	if err != nil {
		t.Fatalf("加载夹具失败: %v", err)
	}
	if !pkg.Complete {
		t.Fatalf("合成批次包应完整: %v", pkg.CompletenessReasons)
	}
	imp, err := engine.Import(ctx, opts, pkg)
	if err != nil {
		t.Fatalf("首次导入失败: %v", err)
	}
	if imp.Status != StatusCompleted || imp.Legacy == nil {
		t.Fatalf("导入结果不符合预期: %+v", imp)
	}
	lc := imp.Legacy.Counts
	if lc.Models.Total != 9 || lc.Models.Created != 4 || lc.Models.MatchedSite != 2 ||
		lc.Models.MatchedCatalog != 1 || lc.Models.MatchedAlias != 1 || lc.Models.Pending != 3 ||
		lc.Models.Unverified != 2 || lc.Models.Succeeded != 8 {
		t.Fatalf("模型映射计数不符合预期: %+v", lc.Models)
	}
	if lc.Classifications.Created != 1 || lc.Classifications.MatchedSite != 2 ||
		lc.Classifications.MatchedAlias != 1 || lc.Classifications.Pending != 6 ||
		lc.Classifications.Skipped != 4 ||
		lc.SkippedTagKeys["platform"] != 1 || lc.SkippedTagKeys["plugin"] != 1 ||
		lc.SkippedTagKeys["preset"] != 1 || lc.SkippedTagKeys["skills"] != 1 {
		t.Fatalf("分类映射计数不符合预期: %+v skipped=%v", lc.Classifications, lc.SkippedTagKeys)
	}
	if lc.Tasks.Created != 2 || lc.Tasks.MatchedSite != 2 || lc.Tasks.Pending != 1 || lc.Tasks.Succeeded != 4 {
		t.Fatalf("题目映射计数不符合预期: %+v", lc.Tasks)
	}
	if lc.ModelAliases.Applied != 1 || lc.ModelAliases.Pending != 2 {
		t.Fatalf("模型别名计数不符合预期: %+v", lc.ModelAliases)
	}
	if lc.ModelTags.MatchedSite != 1 || lc.ModelTags.Pending != 1 {
		t.Fatalf("模型标签计数不符合预期: %+v", lc.ModelTags)
	}
	if lc.ModelClaims.Applied != 4 || lc.ModelClaims.Pending != 6 {
		t.Fatalf("模型声明计数不符合预期: %+v", lc.ModelClaims)
	}
	if lc.ClassificationClaims.Applied != 4 || lc.ClassificationClaims.Pending != 2 {
		t.Fatalf("分类声明计数不符合预期: %+v", lc.ClassificationClaims)
	}
	if lc.TagClaims.Pending != 1 || lc.TagClaims.Skipped != 4 {
		t.Fatalf("标签关系计数不符合预期: %+v", lc.TagClaims)
	}
	if lc.TaskClaims.Applied != 2 || lc.TaskClaims.Unchanged != 1 || lc.TaskClaims.Pending != 2 {
		t.Fatalf("题目声明计数不符合预期: %+v", lc.TaskClaims)
	}
	if lc.ModelHints.Pending != 2 || len(imp.Legacy.Pending) != 26 || lc.Pending != 26 {
		t.Fatalf("待核计数不符合预期: hints=%+v pending=%d total=%d", lc.ModelHints, len(imp.Legacy.Pending), lc.Pending)
	}
	for _, wantReason := range []string{
		"ambiguous-model-alias", "unverified-model:unverified/guess", "ambiguous-classification",
		"unknown-classification", "missing-model", "missing-target-demo", "missing-current-revision",
		"unsupported-task-status:candidate", "ambiguous-alias", "unverified-model-hint", "missing-tag",
		"unsupported-tag-key:platform", "unsupported-tag-key:plugin", "unsupported-tag-key:preset",
		"unsupported-tag-key:skills",
	} {
		if imp.Legacy.PendingByReason[wantReason] == 0 {
			t.Fatalf("待核清单缺少原因 %q: %+v", wantReason, imp.Legacy.PendingByReason)
		}
	}
	hintCandidates := false
	hasCandidate := func(c any) bool {
		switch v := c.(type) {
		case string:
			return v == "it843-tagonly"
		case []string:
			for _, s := range v {
				if s == "it843-tagonly" {
					return true
				}
			}
		case []any:
			for _, s := range v {
				if s == "it843-tagonly" {
					return true
				}
			}
		}
		return false
	}
	for _, p := range imp.Legacy.Pending {
		if p.ClaimKind == "model_hint" && p.OldID == "1" && hasCandidate(p.Details["candidates"]) {
			hintCandidates = true
		}
	}
	if !hintCandidates {
		t.Fatal("model_hint 相近候选应仅记录在待核详情，不得自动落正式映射")
	}

	// ---- 目标库状态断言：映射、合并、保留状态/关系、待核不落正式声明 ----
	if got := legacyCount(t, te.pool, `SELECT count(*) FROM models WHERE slug = 'it843-dup'`); got != 1 {
		t.Fatalf("重名旧模型应多对一复用同一目标，实际=%d", got)
	}
	var unvStatus, unvResolution string
	if err := te.pool.QueryRow(ctx, `SELECT status, resolution FROM models WHERE slug = 'it843-unverified'`).Scan(&unvStatus, &unvResolution); err != nil {
		t.Fatal(err)
	}
	if unvStatus != "unverified" || unvResolution != "guess" {
		t.Fatalf("未核验状态/resolution 未保留: %s/%s", unvStatus, unvResolution)
	}
	var mergedInto int64
	if err := te.pool.QueryRow(ctx, `SELECT merged_into_id FROM models WHERE slug = 'it843-merged-model'`).Scan(&mergedInto); err != nil {
		t.Fatal(err)
	}
	if mergedInto != site {
		t.Fatalf("旧合并模型归宿=%d，想要 %d", mergedInto, site)
	}
	if got := legacyCount(t, te.pool, `SELECT count(*) FROM classifications WHERE dimension='subject' AND slug='it843-new-subject'`); got != 1 {
		t.Fatalf("开放题材应只创建一次，实际=%d", got)
	}
	if got := legacyCount(t, te.pool, `SELECT count(*) FROM tasks WHERE title_key = $1`, legacyTitleKey("IT843 新题目")); got != 1 {
		t.Fatalf("重名题目应多对一复用，实际=%d", got)
	}
	var newTaskID, mergedTaskID int64
	if err := te.pool.QueryRow(ctx, `SELECT id FROM tasks WHERE slug='it843-task-new'`).Scan(&newTaskID); err != nil {
		t.Fatal(err)
	}
	if err := te.pool.QueryRow(ctx, `SELECT merged_into_id FROM tasks WHERE slug='it843-task-merged'`).Scan(&mergedTaskID); err != nil {
		t.Fatal(err)
	}
	if mergedTaskID != newTaskID {
		t.Fatalf("合并题目归宿=%d，想要 %d", mergedTaskID, newTaskID)
	}
	if got := legacyCount(t, te.pool, `SELECT count(*) FROM model_aliases WHERE alias='it843-old-alias' AND model_id=$1`, site); got != 1 {
		t.Fatalf("历史别名未落目标模型，实际=%d", got)
	}
	if got := legacyCount(t, te.pool, `SELECT count(*) FROM model_aliases WHERE alias='it843-amb-existing'`); got != 1 {
		t.Fatalf("冲突别名不应被改写/追加，实际=%d", got)
	}
	if got := legacyCount(t, te.pool, `SELECT count(*) FROM demo_revision_models WHERE revision_id=$1`, rev1); got != 3 {
		t.Fatalf("作品一正式模型声明应为 3（site+catalog+legacy_tag），实际=%d", got)
	}
	if got := legacyCount(t, te.pool, `SELECT count(*) FROM demo_revision_models WHERE model_id=(SELECT id FROM models WHERE slug='it843-unverified')`); got != 0 {
		t.Fatalf("未核验模型不得写入正式模型声明，实际=%d", got)
	}
	if got := legacyCount(t, te.pool, `SELECT count(*) FROM demo_revision_models WHERE revision_id=$1 AND model_id=$2 AND source='migration'`, rev2, site); got != 1 {
		t.Fatalf("合并模型声明应沿合并链落到目标模型，实际=%d", got)
	}
	if got := legacyCount(t, te.pool, `SELECT count(*) FROM demo_classifications WHERE demo_id=$1`, demo1); got != 3 {
		t.Fatalf("作品一分类关联应为 3，实际=%d", got)
	}
	if got := legacyCount(t, te.pool, `SELECT count(*) FROM demo_classifications WHERE demo_id=$1`, demo2); got != 1 {
		t.Fatalf("作品二分类关联应为 1，实际=%d", got)
	}
	if got := legacyCount(t, te.pool, `SELECT count(*) FROM demo_task_overrides WHERE demo_id=$1 AND task_id=$2`, demo1, siteTask); got != 1 {
		t.Fatalf("作品一题目关联缺失，实际=%d", got)
	}
	if got := legacyCount(t, te.pool, `SELECT count(*) FROM demo_task_overrides WHERE demo_id=$1`, demo2); got != 1 {
		t.Fatalf("作品二题目关联应去重为 1，实际=%d", got)
	}
	if got := legacyCount(t, te.pool, `SELECT count(*) FROM migration_records WHERE env=$1 AND source=$2 AND entity_type='pending_claim' AND state='active'`, opts.Env, opts.Source); got != 26 {
		t.Fatalf("待核清单应通过 migration_records 落 26 条，实际=%d", got)
	}
	if got := legacyCount(t, te.pool, `SELECT count(*) FROM migration_records WHERE env=$1 AND source=$2 AND metadata->>'reason'='unverified-model-hint'`, opts.Env, opts.Source); got != 2 {
		t.Fatalf("model_hint 应全部进入待核账本，实际=%d", got)
	}

	// Verify 只读校验：首次导入后应为通过。
	ver, err := engine.Verify(ctx, opts, pkg)
	if err != nil || !ver.OK || ver.Status != StatusVerified || ver.RecordsChecked == 0 || ver.Legacy == nil || ver.Legacy.Counts.Pending != 26 {
		t.Fatalf("verify 未通过: err=%v res=%+v", err, ver)
	}

	// ---- 重复导入幂等：不新建实体/关系/待核行，目标状态与账本行数不变 ----
	beforeModels := legacyCount(t, te.pool, `SELECT count(*) FROM models WHERE slug LIKE 'it843-%'`)
	beforeClasses := legacyCount(t, te.pool, `SELECT count(*) FROM classifications WHERE slug LIKE 'it843-%'`)
	beforeTasks := legacyCount(t, te.pool, `SELECT count(*) FROM tasks WHERE slug LIKE 'it843-%'`)
	beforeRecords := legacyCount(t, te.pool, `SELECT count(*) FROM migration_records WHERE env=$1 AND source=$2`, opts.Env, opts.Source)
	res2, err := engine.Import(ctx, opts, pkg)
	if err != nil {
		t.Fatalf("重复导入失败: %v", err)
	}
	c2 := res2.Legacy.Counts
	if c2.Models.Created != 0 || c2.Models.MatchedSite != 0 || c2.Models.MatchedCatalog != 0 || c2.Models.MatchedAlias != 0 ||
		c2.Classifications.Created != 0 || c2.Tasks.Created != 0 || c2.ModelAliases.Applied != 0 ||
		c2.ModelClaims.Applied != 0 || c2.ClassificationClaims.Applied != 0 || c2.TaskClaims.Applied != 0 {
		t.Fatalf("重复导入不应新建任何实体/关系: %+v", c2)
	}
	if c2.Models.Unchanged != 8 || c2.Models.Updated != 0 || c2.Classifications.Unchanged != 4 ||
		c2.ModelClaims.Unchanged != 4 || c2.ClassificationClaims.Unchanged != 4 || c2.TaskClaims.Unchanged != 3 ||
		c2.ModelAliases.Unchanged != 1 || c2.ModelTags.Unchanged != 1 {
		t.Fatalf("重复导入 unchanged 计数不符合预期: %+v", c2)
	}
	if len(res2.Legacy.Pending) != 26 {
		t.Fatalf("重复导入待核条数变化: %d", len(res2.Legacy.Pending))
	}
	if got := legacyCount(t, te.pool, `SELECT count(*) FROM migration_records WHERE env=$1 AND source=$2`, opts.Env, opts.Source); got != beforeRecords {
		t.Fatalf("重复导入账本条数变化: %d -> %d", beforeRecords, got)
	}
	if legacyCount(t, te.pool, `SELECT count(*) FROM models WHERE slug LIKE 'it843-%'`) != beforeModels ||
		legacyCount(t, te.pool, `SELECT count(*) FROM classifications WHERE slug LIKE 'it843-%'`) != beforeClasses ||
		legacyCount(t, te.pool, `SELECT count(*) FROM tasks WHERE slug LIKE 'it843-%'`) != beforeTasks ||
		legacyCount(t, te.pool, `SELECT count(*) FROM demo_revision_models WHERE revision_id=$1`, rev1) != 3 ||
		legacyCount(t, te.pool, `SELECT count(*) FROM demo_classifications WHERE demo_id=$1`, demo1) != 3 ||
		legacyCount(t, te.pool, `SELECT count(*) FROM demo_task_overrides WHERE demo_id=$1`, demo2) != 1 {
		t.Fatal("重复导入后目标实体/关系数量发生变化")
	}

	// ---- plan 只读预演：事务回滚不落账本/待核/业务数据 ----
	planOpts := opts
	planOpts.Source = "it843-plan"
	planRes, err := engine.Plan(ctx, planOpts, pkg)
	if err != nil || planRes.Status != StatusPlanned || planRes.Legacy == nil ||
		!planRes.Legacy.DryRun || planRes.Legacy.Counts.Models.Total != 9 || len(planRes.Legacy.Pending) != 26 {
		t.Fatalf("预演报告不符合预期: err=%v res=%+v", err, planRes)
	}
	if got := legacyCount(t, te.pool, `SELECT count(*) FROM migration_records WHERE env=$1 AND source=$2`, planOpts.Env, planOpts.Source); got != 0 {
		t.Fatalf("预演不应落账本/待核记录，实际=%d", got)
	}
	if got := legacyCount(t, te.pool, `SELECT count(*) FROM migration_batches WHERE env=$1 AND source=$2`, planOpts.Env, planOpts.Source); got != 0 {
		t.Fatalf("预演不应创建批次，实际=%d", got)
	}
	if legacyCount(t, te.pool, `SELECT count(*) FROM models WHERE slug LIKE 'it843-%'`) != beforeModels ||
		legacyCount(t, te.pool, `SELECT count(*) FROM demo_revision_models WHERE revision_id=$1`, rev1) != 3 {
		t.Fatal("预演不应改变目标业务数据")
	}
	// 旧映射记录 metadata 里保留来源/匹配方式，未核验关系不进入 demo_revision_models。
	var matchKind string
	if err := te.pool.QueryRow(ctx, `
		SELECT metadata->>'matchKind' FROM migration_records
		WHERE env=$1 AND source=$2 AND entity_type='model' AND old_id='2'`, opts.Env, opts.Source).Scan(&matchKind); err != nil || matchKind != LegacyMatchCatalog {
		t.Fatalf("上游目录匹配应记录 catalog matchKind: %q err=%v", matchKind, err)
	}
	var mappingMeta string
	if err := te.pool.QueryRow(ctx, `
		SELECT metadata::text FROM migration_records
		WHERE env=$1 AND source=$2 AND entity_type='model' AND old_id='3'`, opts.Env, opts.Source).Scan(&mappingMeta); err != nil ||
		!strings.Contains(mappingMeta, `"matchKind": "alias"`) || !strings.Contains(mappingMeta, `"status": "mapped"`) {
		t.Fatalf("历史别名匹配 metadata 不符合预期: %s err=%v", mappingMeta, err)
	}
	_ = json.Valid([]byte(mappingMeta))

	// ---- 条件消失重跑：补建目标作品后关系落库，但旧 pending_claim 仍 active，import/verify/账本必须同源一致 ----
	_, demo3Rev := seedLegacyDemo(t, te.pool, "it843-demo-3", "IT843 无目标作品", true)
	res4, err := engine.Import(ctx, opts, pkg)
	if err != nil {
		t.Fatalf("补建目标作品后重跑失败: %v", err)
	}
	if got := legacyCount(t, te.pool, `SELECT count(*) FROM demo_task_overrides WHERE demo_id=(SELECT id FROM demos WHERE slug='it843-demo-3')`); got != 1 ||
		legacyCount(t, te.pool, `SELECT count(*) FROM demo_revision_models WHERE revision_id=$1`, demo3Rev) != 1 {
		t.Fatalf("补建目标作品后关系应落库: task=%d rev=%d", got, demo3Rev)
	}
	ledgerPending := legacyCount(t, te.pool, `
		SELECT count(*) FROM migration_records WHERE env=$1 AND source=$2
		  AND entity_type='pending_claim' AND state='active'
		  AND coalesce(metadata->>'status','pending') NOT IN ('resolved','dismissed')`, opts.Env, opts.Source)
	if len(res4.Legacy.Pending) != 26 || int(ledgerPending) != 26 || res4.Legacy.PendingByReason["missing-target-demo"] != 2 ||
		res4.Legacy.Counts.Pending != 26 || legacyPendingSum(&res4.Legacy.Counts) != 26 {
		t.Fatalf("条件消失重跑后 import/账本待核应一致且保留旧待核: len=%d ledger=%d byReason=%+v counts=%+v",
			len(res4.Legacy.Pending), ledgerPending, res4.Legacy.PendingByReason, res4.Legacy.Counts)
	}
	ver4, err := engine.Verify(ctx, opts, pkg)
	if err != nil || !ver4.OK || ver4.Legacy == nil || len(ver4.Legacy.Pending) != len(res4.Legacy.Pending) ||
		ver4.Legacy.Counts.Pending != res4.Legacy.Counts.Pending {
		t.Fatalf("条件消失后 verify 待核口径应与 import/账本一致: err=%v res=%+v", err, ver4)
	}

	// ---- 人工 resolved/dismissed 的待核项重跑不重新激活，且分项计数与列表一致 ----
	legacyExec(t, te.pool, `
		UPDATE migration_records SET metadata = jsonb_set(metadata, '{status}', '"dismissed"')
		WHERE env=$1 AND source=$2 AND entity_type='pending_claim'
		  AND metadata->>'claimKind'='classification' AND metadata->>'oldId'='105'`, opts.Env, opts.Source)
	res3, err := engine.Import(ctx, opts, pkg)
	if err != nil {
		t.Fatalf("人工处置后重跑失败: %v", err)
	}
	if len(res3.Legacy.Pending) != 25 || res3.Legacy.PendingByReason["ambiguous-classification"] != 1 {
		t.Fatalf("dismissed 待核项不应重新进入待核报告: len=%d byReason=%+v", len(res3.Legacy.Pending), res3.Legacy.PendingByReason)
	}
	if res3.Legacy.Counts.Pending != 25 || res3.Legacy.Counts.Classifications.Pending != 5 ||
		legacyPendingSum(&res3.Legacy.Counts) != len(res3.Legacy.Pending) {
		t.Fatalf("dismiss 后分项 pending 计数应与待核列表一致: counts=%+v pending=%d sum=%d",
			res3.Legacy.Counts, len(res3.Legacy.Pending), legacyPendingSum(&res3.Legacy.Counts))
	}
	var dismissedStatus string
	if err := te.pool.QueryRow(ctx, `
		SELECT metadata->>'status' FROM migration_records
		WHERE env=$1 AND source=$2 AND entity_type='pending_claim'
		  AND metadata->>'claimKind'='classification' AND metadata->>'oldId'='105'`, opts.Env, opts.Source).Scan(&dismissedStatus); err != nil || dismissedStatus != "dismissed" {
		t.Fatalf("dismissed 状态不应被重跑覆盖: %q err=%v", dismissedStatus, err)
	}
	verDismissed, err := engine.Verify(ctx, opts, pkg)
	if err != nil || !verDismissed.OK || verDismissed.Legacy == nil || len(verDismissed.Legacy.Pending) != 25 ||
		verDismissed.Legacy.Counts.Pending != 25 || verDismissed.Legacy.Counts.Classifications.Pending != 5 {
		t.Fatalf("dismissed 后 verify 应通过且待核计数排除已处置项: err=%v res=%+v", err, verDismissed)
	}

	// ---- 唯一约束冲突降级：SAVEPOINT 回滚后写 pending 记录，批次 completed 而非 25P02 整批失败 ----
	cfA := seedLegacyClassification(t, te.pool, "subject", "it843-cf-a", "it843-cf-a", nil)
	cfB := seedLegacyClassification(t, te.pool, "subject", "it843-cf-b", "it843-cf-b", nil)
	legacyExec(t, te.pool, `UPDATE classifications SET merged_into_id=$1 WHERE id=$2`, cfB, cfA)
	legacyExec(t, te.pool, `UPDATE classifications SET merged_into_id=$1 WHERE id=$2`, cfA, cfB)
	conflictPkg, err := LoadPackage(writeLegacyMappingPackage(t, "batch-843-conflict", legacyFixtureData{
		Tags: []LegacyTagRow{{ID: "901", Key: "subject", Value: "it843-cf-a"}},
	}))
	if err != nil || !conflictPkg.Complete {
		t.Fatalf("加载冲突夹具失败: %v", err)
	}
	conflictRes, err := engine.Import(ctx, opts, conflictPkg)
	if err != nil || conflictRes.Status != StatusCompleted || conflictRes.Legacy == nil ||
		conflictRes.Legacy.PendingByReason["target-classification-conflict"] != 1 ||
		len(conflictRes.Legacy.Pending) != 26 || legacyPendingSum(&conflictRes.Legacy.Counts) != 26 {
		t.Fatalf("唯一约束冲突应降级为待核而非整批失败: err=%v res=%+v", err, conflictRes)
	}
	var batchStatus, recStatus, recReason string
	if err := te.pool.QueryRow(ctx, `SELECT status FROM migration_batches WHERE env=$1 AND source=$2 AND batch=$3`,
		opts.Env, opts.Source, "batch-843-conflict").Scan(&batchStatus); err != nil || batchStatus != BatchCompleted {
		t.Fatalf("冲突降级后批次状态应为 completed: %q err=%v", batchStatus, err)
	}
	if err := te.pool.QueryRow(ctx, `
		SELECT metadata->>'status', metadata->>'reason' FROM migration_records
		WHERE env=$1 AND source=$2 AND entity_type='classification' AND old_id='901'`,
		opts.Env, opts.Source).Scan(&recStatus, &recReason); err != nil ||
		recStatus != LegacyPendingStatus || recReason != "target-classification-conflict" {
		t.Fatalf("冲突实体应保存 pending 映射记录: status=%q reason=%q err=%v", recStatus, recReason, err)
	}
}
