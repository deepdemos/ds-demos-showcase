package migration

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func TestIntegrationLegacyClassificationMappingSurvivesDimensionChanges(t *testing.T) {
	te, engine, opts := newLegacyTestEngine(t)
	ctx := context.Background()
	legacyCleanupBusiness(t, te.pool, "it843-cls-")
	opts.Source = "it843-cls"

	srcGenre := seedLegacyClassification(t, te.pool, "genre", "it843-cls-a", "IT843 分类甲", nil)
	dstGenre := seedLegacyClassification(t, te.pool, "genre", "it843-cls-b", "IT843 分类乙", nil)
	demo, _ := seedLegacyDemo(t, te.pool, "it843-cls-demo", "IT843 分类作品", true)
	dir := writeLegacyMappingPackage(t, "batch-cls-843", legacyFixtureData{
		Demos:    []LegacyDemoRef{{ID: "1", Slug: "it843-cls-demo", Title: "IT843 分类作品"}},
		Tags:     []LegacyTagRow{{ID: "301", Key: "type", Value: "it843-cls-a"}},
		DemoTags: []LegacyDemoTagRow{{DemoID: "1", TagID: "301"}},
	})
	pkg, err := LoadPackage(dir)
	if err != nil || !pkg.Complete {
		t.Fatalf("加载夹具失败: %v", err)
	}
	res, err := engine.Import(ctx, opts, pkg)
	if err != nil || res.Legacy.Counts.Classifications.MatchedSite != 1 ||
		res.Legacy.Counts.ClassificationClaims.Applied != 1 || len(res.Legacy.Pending) != 0 {
		t.Fatalf("首次导入分类失败: %v %+v", err, res)
	}
	beforeCount := legacyCount(t, te.pool, `SELECT count(*) FROM classifications WHERE slug LIKE 'it843-cls-%'`)
	// 分类合并 + 维度调整：源分类合并到目标分类，同时新增一个不同维度的同名分类。
	legacyExec(t, te.pool, `UPDATE classifications SET status='deprecated', merged_into_id=$1 WHERE id=$2`, dstGenre, srcGenre)
	seedLegacyClassification(t, te.pool, "subject", "it843-cls-a", "it843-cls-a（同名题材）", nil)
	res2, err := engine.Import(ctx, opts, pkg)
	if err != nil {
		t.Fatalf("再导入失败: %v", err)
	}
	if res2.Legacy.Counts.Classifications.Created != 0 || res2.Legacy.Counts.Classifications.Pending != 0 ||
		len(res2.Legacy.Pending) != 0 {
		t.Fatalf("分类调整后不应重建或误判待核: %+v pending=%v", res2.Legacy.Counts.Classifications, res2.Legacy.Pending)
	}
	if got := legacyCount(t, te.pool, `SELECT count(*) FROM classifications WHERE slug LIKE 'it843-cls-%'`); got != beforeCount+1 {
		t.Fatalf("分类调整后只应存在人工新增的一行：%d -> %d", beforeCount, got)
	}
	if got := legacyCount(t, te.pool, `SELECT count(*) FROM demo_classifications WHERE demo_id=$1 AND classification_id=$2 AND dimension='genre'`, demo, dstGenre); got != 1 {
		t.Fatalf("关系应沿分类合并归宿落到目标分类，实际=%d", got)
	}
	if got := legacyCount(t, te.pool, `
		SELECT count(*) FROM migration_records
		WHERE env=$1 AND source=$2 AND entity_type='classification' AND old_id='301' AND new_id=$3`,
		opts.Env, opts.Source, strconv.FormatInt(srcGenre, 10)); got != 1 {
		t.Fatalf("来源 ID 映射记录应保持唯一且稳定指向原来源分类，实际=%d", got)
	}
	ver, err := engine.Verify(ctx, opts, pkg)
	if err != nil || !ver.OK {
		t.Fatalf("分类调整后 verify 应通过: err=%v checks=%+v", err, ver.Checks)
	}
}

func TestIntegrationLegacyVerifyDetectsMissingRelationAndImportRestores(t *testing.T) {
	te, engine, opts := newLegacyTestEngine(t)
	ctx := context.Background()
	legacyCleanupBusiness(t, te.pool, "it843-v-")
	opts.Source = "it843-v"

	demo, _ := seedLegacyDemo(t, te.pool, "it843-v-demo", "IT843 校验作品", true)
	pkg, err := LoadPackage(writeLegacyMappingPackage(t, "batch-v-843", legacyFixtureData{
		Demos:     []LegacyDemoRef{{ID: "1", Slug: "it843-v-demo", Title: "IT843 校验作品"}},
		Tasks:     []LegacyTaskRow{{ID: "1", Slug: "it843-v-task", Title: "IT843V 题目", Status: "active"}},
		DemoTasks: []LegacyDemoTaskRow{{DemoID: "1", TaskID: "1"}},
	}))
	if err != nil || !pkg.Complete {
		t.Fatalf("加载夹具失败: %v", err)
	}
	if _, err := engine.Import(ctx, opts, pkg); err != nil {
		t.Fatalf("导入失败: %v", err)
	}
	if ver, err := engine.Verify(ctx, opts, pkg); err != nil || !ver.OK {
		t.Fatalf("首次 verify 应通过: err=%v checks=%+v", err, ver.Checks)
	}
	legacyExec(t, te.pool, `DELETE FROM demo_task_overrides WHERE demo_id=$1`, demo)
	ver, err := engine.Verify(ctx, opts, pkg)
	if err != nil || ver.OK || ver.Status != StatusVerifyFailed {
		t.Fatalf("缺失题目关系时 verify 应失败: err=%v res=%+v", err, ver)
	}
	foundFailed := false
	for _, check := range ver.Checks {
		if strings.HasPrefix(check.Name, "legacy:task_claim:") && !check.OK {
			foundFailed = true
		}
	}
	if !foundFailed {
		t.Fatalf("verify 应报告 task_claim 关系缺失: %+v", ver.Checks)
	}
	res, err := engine.Import(ctx, opts, pkg)
	if err != nil || res.Legacy.Counts.TaskClaims.Applied != 1 {
		t.Fatalf("重跑应恢复缺失题目关系: err=%v counts=%+v", err, res.Legacy.Counts.TaskClaims)
	}
	if ver, err := engine.Verify(ctx, opts, pkg); err != nil || !ver.OK {
		t.Fatalf("恢复后 verify 应通过: err=%v checks=%+v", err, ver.Checks)
	}
}

func TestIntegrationLegacyUpdatedCountOnRetarget(t *testing.T) {
	te, engine, opts := newLegacyTestEngine(t)
	ctx := context.Background()
	legacyCleanupBusiness(t, te.pool, "it843-up-")
	opts.Source = "it843-up"

	demo, _ := seedLegacyDemo(t, te.pool, "it843-up-demo", "IT843 更新作品", true)
	pkg, err := LoadPackage(writeLegacyMappingPackage(t, "batch-up-843", legacyFixtureData{
		Demos:    []LegacyDemoRef{{ID: "1", Slug: "it843-up-demo", Title: "IT843 更新作品"}},
		Tags:     []LegacyTagRow{{ID: "1", Key: "subject", Value: "it843-up-subject"}},
		DemoTags: []LegacyDemoTagRow{{DemoID: "1", TagID: "1"}},
	}))
	if err != nil || !pkg.Complete {
		t.Fatalf("加载夹具失败: %v", err)
	}
	first, err := engine.Import(ctx, opts, pkg)
	if err != nil || first.Legacy.Counts.Classifications.Created != 1 {
		t.Fatalf("首次导入失败: %v %+v", err, first)
	}
	var oldID int64
	if err := te.pool.QueryRow(ctx, `SELECT id FROM classifications WHERE dimension='subject' AND slug='it843-up-subject'`).Scan(&oldID); err != nil {
		t.Fatal(err)
	}
	// 目标分类被删除后重跑：已有来源 ID 映射重新落到新目标 ID，计入 updated 而非新建来源映射。
	legacyExec(t, te.pool, `DELETE FROM classifications WHERE id=$1`, oldID)
	second, err := engine.Import(ctx, opts, pkg)
	if err != nil || second.Legacy.Counts.Classifications.Created != 0 || second.Legacy.Counts.Classifications.Updated != 1 {
		t.Fatalf("重定向更新计数不符合预期: err=%v counts=%+v", err, second.Legacy.Counts.Classifications)
	}
	if got := legacyCount(t, te.pool, `SELECT count(*) FROM demo_classifications WHERE demo_id=$1 AND classification_id IN (SELECT id FROM classifications WHERE slug='it843-up-subject')`, demo); got != 1 {
		t.Fatalf("重定向后分类关系应恢复，实际=%d", got)
	}
	if got := legacyCount(t, te.pool, `SELECT count(*) FROM migration_records WHERE env=$1 AND source=$2 AND entity_type='classification' AND old_id='1'`, opts.Env, opts.Source); got != 1 {
		t.Fatalf("来源 ID 映射记录应保持唯一，实际=%d", got)
	}
	if ver, err := engine.Verify(ctx, opts, pkg); err != nil || !ver.OK {
		t.Fatalf("重定向后 verify 应通过: err=%v checks=%+v", err, ver.Checks)
	}
}

func TestIntegrationLegacyCatalogOfferingMergeAndAmbiguityBranches(t *testing.T) {
	te, engine, opts := newLegacyTestEngine(t)
	ctx := context.Background()
	legacyCleanupBusiness(t, te.pool, "it843-br-")
	opts.Source = "it843-br"

	// 上游目录兜底匹配：仅 external_id 命中、仅 canonical_id 末段命中、跨 provider 同 external_id 歧义。
	offerExt := seedLegacyModel(t, te.pool, "it843-br-target-ext", "IT843 BR Target Ext", "active", "exact")
	legacyExec(t, te.pool, `INSERT INTO model_offerings (authority, provider_id, external_id, model_id)
		VALUES ('models.dev', 'it843-p-ext', 'it843-br-ext-slug', $1)`, offerExt)
	offerCan := seedLegacyModel(t, te.pool, "it843-br-target-can", "IT843 BR Target Can", "active", "exact")
	legacyExec(t, te.pool, `INSERT INTO model_offerings (authority, provider_id, external_id, canonical_id, model_id)
		VALUES ('models.dev', 'it843-p-can', 'it843-ext-other', 'vendor/it843-br-can-slug', $1)`, offerCan)
	seedLegacyModel(t, te.pool, "it843-br-amb-a", "IT843 BR Amb A", "active", "exact")
	seedLegacyModel(t, te.pool, "it843-br-amb-b", "IT843 BR Amb B", "active", "exact")
	for _, slug := range []string{"it843-br-amb-a", "it843-br-amb-b"} {
		legacyExec(t, te.pool, `INSERT INTO model_offerings (authority, provider_id, external_id, model_id)
			SELECT 'models.dev', 'it843-' || $1, 'it843-br-amb-ext', id FROM models WHERE slug = $2`, slug, slug)
	}
	seedLegacyModel(t, te.pool, "it843-br-case-a", "It843CaseName", "active", "exact")
	seedLegacyModel(t, te.pool, "it843-br-case-b", "IT843CASENAME", "active", "exact")
	taskHidden := seedLegacyTask(t, te.pool, "it843-br-t-h1", "IT843BR同题", "hidden")
	taskMerged := seedLegacyTask(t, te.pool, "it843-br-t-h2", "IT843BR同题", "merged")
	_ = taskHidden
	_ = taskMerged
	_, rev := seedLegacyDemo(t, te.pool, "it843-br-demo", "IT843 分支作品", true)

	pkg, err := LoadPackage(writeLegacyMappingPackage(t, "batch-br-843", legacyFixtureData{
		Demos: []LegacyDemoRef{{ID: "1", Slug: "it843-br-demo", Title: "IT843 分支作品"}},
		Models: []LegacyModelRow{
			{ID: "1", Slug: "it843-br-ext-slug", Name: "IT843 BR Ext Old Name", Status: "active", Resolution: "exact"},
			{ID: "2", Slug: "it843-br-can-slug", Name: "IT843 BR Can Old Name", Status: "active", Resolution: "exact"},
			{ID: "3", Slug: "it843-br-amb-ext", Name: "IT843 BR Amb Old Name", Status: "active", Resolution: "exact"},
			{ID: "4", Slug: "it843-br-case-legacy", Name: "it843casename", Status: "active", Resolution: "exact"},
			{ID: "10", Slug: "it843-br-m10", Name: "IT843 BR M10", Status: "deprecated", Resolution: "exact", MergedIntoID: "11"},
			{ID: "11", Slug: "it843-br-m11", Name: "IT843 BR M11", Status: "deprecated", Resolution: "exact", MergedIntoID: "12"},
			{ID: "12", Slug: "it843-br-m12", Name: "IT843 BR M12", Status: "active", Resolution: "exact"},
			{ID: "20", Slug: "it843-br-m20", Name: "IT843 BR M20", Status: "active", Resolution: "exact", MergedIntoID: "999"},
		},
		DemoModels: []LegacyDemoModelRow{{DemoID: "1", ModelID: "10"}},
		Tasks:      []LegacyTaskRow{{ID: "30", Slug: "it843-br-task-amb", Title: "IT843BR同题", Status: "active"}},
	}))
	if err != nil || !pkg.Complete {
		t.Fatalf("加载分支夹具失败: %v", err)
	}
	res, err := engine.Import(ctx, opts, pkg)
	if err != nil {
		t.Fatalf("分支场景导入失败: %v", err)
	}
	lc := res.Legacy.Counts
	if lc.Models.Created != 4 || lc.Models.MatchedCatalog != 2 || lc.Models.Pending != 5 ||
		lc.Models.Unverified != 2 || lc.ModelClaims.Applied != 1 || lc.Tasks.Pending != 1 ||
		len(res.Legacy.Pending) != 6 || legacyPendingSum(&lc) != 6 {
		t.Fatalf("分支场景计数不符合预期: models=%+v claims=%+v tasks=%+v pending=%d",
			lc.Models, lc.ModelClaims, lc.Tasks, len(res.Legacy.Pending))
	}
	for _, reason := range []string{"ambiguous-catalog-model", "ambiguous-model-name", "missing-merged-model", "ambiguous-task-title"} {
		if res.Legacy.PendingByReason[reason] == 0 {
			t.Fatalf("分支场景缺少待核原因 %q: %+v", reason, res.Legacy.PendingByReason)
		}
	}
	var extID, canID int64
	if err := te.pool.QueryRow(ctx, `SELECT id FROM models WHERE slug='it843-br-target-ext'`).Scan(&extID); err != nil {
		t.Fatal(err)
	}
	if err := te.pool.QueryRow(ctx, `SELECT id FROM models WHERE slug='it843-br-target-can'`).Scan(&canID); err != nil {
		t.Fatal(err)
	}
	if got := legacyCount(t, te.pool, `
		SELECT count(*) FROM migration_records WHERE env=$1 AND source=$2 AND entity_type='model'
		  AND old_id='1' AND new_id=$3 AND metadata->>'matchKind'='catalog'`, opts.Env, opts.Source, strconv.FormatInt(extID, 10)); got != 1 {
		t.Fatalf("external_id 兜底命中未记为 catalog: %d", got)
	}
	if got := legacyCount(t, te.pool, `
		SELECT count(*) FROM migration_records WHERE env=$1 AND source=$2 AND entity_type='model'
		  AND old_id='2' AND new_id=$3 AND metadata->>'matchKind'='catalog'`, opts.Env, opts.Source, strconv.FormatInt(canID, 10)); got != 1 {
		t.Fatalf("canonical_id 末段兜底命中未记为 catalog: %d", got)
	}
	for oldID, reason := range map[string]string{"3": "ambiguous-catalog-model", "4": "ambiguous-model-name"} {
		if got := legacyCount(t, te.pool, `
			SELECT count(*) FROM migration_records WHERE env=$1 AND source=$2 AND entity_type='model'
			  AND old_id=$3 AND new_id='' AND metadata->>'status'='pending' AND metadata->>'reason'=$4`,
			opts.Env, opts.Source, oldID, reason); got != 1 {
			t.Fatalf("旧模型 %s 应保留 pending 映射 (%s): %d", oldID, reason, got)
		}
	}
	var m10, m11, m12, m20 int64
	var merged10, merged11, merged20 *int64
	_ = te.pool.QueryRow(ctx, `SELECT id, merged_into_id FROM models WHERE slug='it843-br-m10'`).Scan(&m10, &merged10)
	_ = te.pool.QueryRow(ctx, `SELECT id, merged_into_id FROM models WHERE slug='it843-br-m11'`).Scan(&m11, &merged11)
	_ = te.pool.QueryRow(ctx, `SELECT id FROM models WHERE slug='it843-br-m12'`).Scan(&m12)
	_ = te.pool.QueryRow(ctx, `SELECT id, merged_into_id FROM models WHERE slug='it843-br-m20'`).Scan(&m20, &merged20)
	if merged10 == nil || *merged10 != m12 || merged11 == nil || *merged11 != m12 || merged20 != nil {
		t.Fatalf("多跳合并/缺失合并落脚点不符合预期: m10=%v m11=%v m12=%d m20=%v", merged10, merged11, m12, merged20)
	}
	if got := legacyCount(t, te.pool, `
		SELECT count(*) FROM migration_records WHERE env=$1 AND source=$2 AND entity_type='pending_claim'
		  AND metadata->>'claimKind'='model_merge' AND metadata->>'oldId'='20'
		  AND metadata->>'reason'='missing-merged-model'`, opts.Env, opts.Source); got != 1 {
		t.Fatalf("missing-merged-model 待核缺失: %d", got)
	}
	if got := legacyCount(t, te.pool, `SELECT count(*) FROM demo_revision_models WHERE revision_id=$1 AND model_id=$2 AND source='migration'`, rev, m12); got != 1 {
		t.Fatalf("多跳合并模型声明应落到终端模型: %d", got)
	}
	if got := legacyCount(t, te.pool, `SELECT count(*) FROM tasks WHERE slug='it843-br-task-amb'`); got != 0 {
		t.Fatalf("重名歧义题目不应自动创建目标行: %d", got)
	}
	ver, err := engine.Verify(ctx, opts, pkg)
	if err != nil || !ver.OK || ver.Legacy == nil || len(ver.Legacy.Pending) != 6 {
		t.Fatalf("分支场景 verify 应通过且覆盖完整: err=%v res=%+v", err, ver)
	}
}

func TestIntegrationLegacyVerifyEmptyIDCoverageExactAndBatchReadError(t *testing.T) {
	te, engine, opts := newLegacyTestEngine(t)
	ctx := context.Background()
	opts.Source = "it843-empty"

	pkg, err := LoadPackage(writeLegacyMappingPackage(t, "batch-empty-843", legacyFixtureData{
		Tags: []LegacyTagRow{
			{ID: "", Key: "type", Value: "it843-empty-a"},
			{ID: "", Key: "type", Value: "it843-empty-b"},
		},
		Tasks: []LegacyTaskRow{
			{ID: "", Slug: "it843-empty-t1", Title: "空 ID 题一", Status: "active"},
			{ID: "", Slug: "it843-empty-t2", Title: "空 ID 题二", Status: "active"},
		},
	}))
	if err != nil || !pkg.Complete {
		t.Fatalf("加载空 ID 夹具失败: %v", err)
	}
	res, err := engine.Import(ctx, opts, pkg)
	if err != nil || len(res.Legacy.Pending) != 4 || res.Legacy.Counts.Pending != 4 {
		t.Fatalf("空 ID 来源项应各自进入待核: err=%v res=%+v", err, res.Legacy)
	}
	ver, err := engine.Verify(ctx, opts, pkg)
	if err != nil || !ver.OK || len(ver.Legacy.Pending) != 4 {
		t.Fatalf("全部空 ID 项有 pending 时 verify 应通过: err=%v res=%+v", err, ver)
	}
	// 每条空 ID 来源项各自只留一条 pending 覆盖：删掉其中一条后，精确匹配必须报该来源项未覆盖。
	legacyExec(t, te.pool, `
		DELETE FROM migration_records WHERE env=$1 AND source=$2 AND entity_type='pending_claim'
		  AND ((metadata->>'claimKind'='classification' AND metadata->>'rawValue'='it843-empty-a')
		    OR (metadata->>'claimKind'='task' AND metadata->>'rawValue'='it843-empty-t1'))`, opts.Env, opts.Source)
	ver, err = engine.Verify(ctx, opts, pkg)
	if err != nil || ver.OK || ver.Status != StatusVerifyFailed {
		t.Fatalf("空 ID 多项仅覆盖一条时 verify 应失败: err=%v res=%+v", err, ver)
	}
	for _, name := range []string{"legacy:coverage:tags", "legacy:coverage:tasks"} {
		if found, ok := legacyCheckOKForTest(ver.Checks, name); !found || ok {
			t.Fatalf("空 ID 未精确覆盖应报告 %s=false: %+v", name, ver.Checks)
		}
	}

	// 批次读取异常（非 ErrNoRows）也必须返回 verify-failed/OK=false 状态。
	legacyExec(t, te.pool, `ALTER TABLE migration_batches RENAME TO migration_batches_r2_tmp`)
	defer func() {
		if _, err := te.pool.Exec(context.Background(), `ALTER TABLE migration_batches_r2_tmp RENAME TO migration_batches`); err != nil {
			t.Errorf("恢复 migration_batches 表名失败: %v", err)
		}
	}()
	badRes, badErr := engine.Verify(ctx, opts, pkg)
	if badErr == nil || badRes == nil || badRes.OK || badRes.Status != StatusVerifyFailed {
		t.Fatalf("批次读取异常应返回 verify-failed/OK=false: err=%v res=%+v", badErr, badRes)
	}
	if found, ok := legacyCheckOKForTest(badRes.Checks, "legacy:batch"); !found || ok {
		t.Fatalf("批次读取异常应记录 legacy:batch=false: %+v", badRes.Checks)
	}
}

func legacyCheckOKForTest(checks []VerifyCheck, name string) (bool, bool) {
	for _, check := range checks {
		if check.Name == name {
			return true, check.OK
		}
	}
	return false, false
}

func TestIntegrationLegacyIncompleteExportRejected(t *testing.T) {
	te, engine, opts := newLegacyTestEngine(t)
	ctx := context.Background()
	legacyCleanupBusiness(t, te.pool, "it843-inc-")
	opts.Source = "it843-inc"
	dir := writeLegacyMappingPackage(t, "batch-inc-843", legacyFixtureData{
		Demos:  []LegacyDemoRef{{ID: "1", Slug: "it843-inc-demo"}},
		Models: []LegacyModelRow{{ID: "1", Slug: "it843-inc-model", Name: "IT843 INC Model", Status: "active", Resolution: "exact"}},
	})
	manifestPath := filepath.Join(dir, "manifest.json")
	raw, err := os.ReadFile(manifestPath)
	if err != nil {
		t.Fatal(err)
	}
	var manifest map[string]any
	if err := json.Unmarshal(raw, &manifest); err != nil {
		t.Fatal(err)
	}
	manifest["source"].(map[string]any)["second"] = nil
	raw, _ = json.Marshal(manifest)
	if err := os.WriteFile(manifestPath, raw, 0o644); err != nil {
		t.Fatal(err)
	}
	pkg, err := LoadPackage(dir)
	if err != nil || pkg.Complete {
		t.Fatalf("篡改后的清单应为不完整导出: err=%v complete=%v", err, pkg != nil && pkg.Complete)
	}
	if _, err := engine.Plan(ctx, opts, pkg); !errors.Is(err, ErrIncompleteExport) {
		t.Fatalf("plan 应拒绝不完整导出: %v", err)
	}
	res, err := engine.Import(ctx, opts, pkg)
	if !errors.Is(err, ErrIncompleteExport) || res.Status != StatusIncompleteExport {
		t.Fatalf("import 应拒绝不完整导出: err=%v res=%+v", err, res)
	}
	if got := legacyCount(t, te.pool, `SELECT count(*) FROM models WHERE slug LIKE 'it843-inc-%'`); got != 0 {
		t.Fatalf("不完整导出不应写入目标业务表: %d", got)
	}
	if got := legacyCount(t, te.pool, `SELECT count(*) FROM migration_records WHERE env=$1 AND source=$2`, opts.Env, opts.Source); got != 0 {
		t.Fatalf("不完整导出不应写入账本: %d", got)
	}
	if got := legacyCount(t, te.pool, `SELECT count(*) FROM migration_batches WHERE env=$1 AND source=$2`, opts.Env, opts.Source); got != 0 {
		t.Fatalf("不完整导出不应创建批次: %d", got)
	}
}

func legacyBigFixture() legacyFixtureData {
	return legacyFixtureData{
		Demos: []LegacyDemoRef{
			{ID: "1", Slug: "it843-demo-1", Title: "IT843 作品一", ModelHint: "IT843 Tag Only Model"},
			{ID: "2", Slug: "it843-demo-2", Title: "IT843 作品二"},
			{ID: "3", Slug: "it843-demo-3", Title: "IT843 无目标作品", ModelHint: "it843-hint"},
			{ID: "4", Slug: "it843-demo-norev", Title: "IT843 无版本作品"},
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
			{ID: "110", Key: "plugin", Value: "it843-plugin"},
			{ID: "111", Key: "preset", Value: "it843-preset"},
			{ID: "112", Key: "skills", Value: "it843-skill"},
		},
		Tasks: []LegacyTaskRow{
			{ID: "201", Slug: "it843-task-site", Title: "旧题一", Status: "active"},
			{ID: "202", Slug: "it843-task-new", Title: "IT843 新题目", Category: "cat", Status: "active"},
			{ID: "203", Slug: "it843-task-dup", Title: "IT843 新题目", Status: "active"},
			{ID: "204", Slug: "it843-task-merged", Title: "IT843 合并题", Status: "merged", MergedIntoID: "202"},
			{ID: "205", Slug: "it843-task-bad", Title: "IT843 候选题", Status: "candidate"},
		},
		DemoModels: []LegacyDemoModelRow{
			{DemoID: "1", ModelID: "1"}, {DemoID: "1", ModelID: "2"}, {DemoID: "1", ModelID: "5"},
			{DemoID: "1", ModelID: "8"}, {DemoID: "1", ModelID: "999"}, {DemoID: "2", ModelID: "50"},
			{DemoID: "3", ModelID: "1"}, {DemoID: "4", ModelID: "1"},
		},
		DemoTags: []LegacyDemoTagRow{
			{DemoID: "1", TagID: "101"}, {DemoID: "2", TagID: "101"}, {DemoID: "1", TagID: "103"},
			{DemoID: "1", TagID: "104"}, {DemoID: "1", TagID: "105"}, {DemoID: "1", TagID: "106"},
			{DemoID: "1", TagID: "107"}, {DemoID: "2", TagID: "108"}, {DemoID: "1", TagID: "999"},
			{DemoID: "1", TagID: "109"}, {DemoID: "1", TagID: "110"}, {DemoID: "1", TagID: "111"},
			{DemoID: "1", TagID: "112"},
		},
		DemoTasks: []LegacyDemoTaskRow{
			{DemoID: "1", TaskID: "201"}, {DemoID: "2", TaskID: "202"}, {DemoID: "2", TaskID: "204"},
			{DemoID: "1", TaskID: "205"}, {DemoID: "3", TaskID: "201"},
		},
	}
}
