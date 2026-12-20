package migration

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

type testEnv struct {
	t            *testing.T
	pool         *pgxpool.Pool
	engine       *Engine
	adapter      *FixtureAdapter
	root         string
	storageRoot  string
	recoveryPath string
	hooks        Hooks
	pkgSeq       int
}

func newTestEnv(t *testing.T) *testEnv {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL 未设置，跳过迁移工具集成测试（CI 会设）")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("连接测试库失败: %v", err)
	}
	t.Cleanup(pool.Close)
	if _, err := pool.Exec(ctx, `TRUNCATE migration_file_refs, migration_changes, migration_records, migration_batches RESTART IDENTITY CASCADE`); err != nil {
		t.Fatalf("清理迁移账本失败: %v", err)
	}
	if _, err := pool.Exec(ctx, `DELETE FROM migration_target_identity`); err != nil {
		t.Fatalf("清理身份失败: %v", err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO migration_target_identity (env, target_id) VALUES ('pre', 'pre-test')`); err != nil {
		t.Fatalf("写身份失败: %v", err)
	}
	root := t.TempDir()
	storageRoot := filepath.Join(root, "storage")
	recoveryPath := writeRecoveryPoint(t, root, "pre", "pre-test", "rp-1", "SYNTHETIC_BACKUP")
	adapter, err := NewFixtureAdapter(storageRoot)
	if err != nil {
		t.Fatalf("NewFixtureAdapter: %v", err)
	}
	te := &testEnv{t: t, pool: pool, adapter: adapter, root: root, storageRoot: storageRoot, recoveryPath: recoveryPath}
	te.rebuildEngine()
	return te
}

func (te *testEnv) rebuildEngine() {
	te.engine = NewEngine(te.pool, te.storageRoot, []Adapter{te.adapter}, te.hooks)
}

func (te *testEnv) opts() TargetOptions {
	return TargetOptions{
		Env: "pre", TargetID: "pre-test", Source: "legacy",
		RecoveryPoint: te.recoveryPath, MinFreeMiB: 1, AdapterName: FixtureAdapterName,
	}
}

func (te *testEnv) pkg(spec testPackageSpec) *Package {
	te.t.Helper()
	te.pkgSeq++
	dir := writeTestPackage(te.t, filepath.Join(te.root, fmt.Sprintf("pkg-%d", te.pkgSeq)), spec)
	pkg, err := LoadPackage(dir)
	if err != nil {
		te.t.Fatalf("LoadPackage: %v", err)
	}
	if !pkg.Complete {
		te.t.Fatalf("test package incomplete: %v", pkg.CompletenessReasons)
	}
	return pkg
}

func (te *testEnv) count(table string) int64 {
	te.t.Helper()
	var n int64
	if err := te.pool.QueryRow(context.Background(), "SELECT count(*) FROM "+table).Scan(&n); err != nil {
		te.t.Fatalf("count %s: %v", table, err)
	}
	return n
}

func (te *testEnv) object(newID string) FixtureObject {
	te.t.Helper()
	target, err := te.adapter.Read(context.Background(), FixtureEntityType, newID)
	if err != nil {
		te.t.Fatalf("Read %s: %v", newID, err)
	}
	var obj FixtureObject
	if err := json.Unmarshal(target.Raw, &obj); err != nil {
		te.t.Fatalf("unmarshal fixture object: %v", err)
	}
	return obj
}

func (te *testEnv) editObject(newID string, mutate func(*FixtureObject)) {
	te.t.Helper()
	obj := te.object(newID)
	mutate(&obj)
	raw, _, err := fixtureCanonical(&obj)
	if err != nil {
		te.t.Fatalf("canonical: %v", err)
	}
	full, err := te.adapter.objectFullPath(FixtureEntityType, newID)
	if err != nil {
		te.t.Fatalf("object path: %v", err)
	}
	if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
		te.t.Fatal(err)
	}
	if err := os.WriteFile(full, raw, 0o644); err != nil {
		te.t.Fatal(err)
	}
}

func (te *testEnv) record(oldID string) store.MigrationRecord {
	te.t.Helper()
	rec, err := te.engine.queries().GetMigrationRecord(context.Background(), store.GetMigrationRecordParams{
		Env: "pre", Source: "legacy", EntityType: FixtureEntityType, OldID: oldID,
	})
	if err != nil {
		te.t.Fatalf("GetMigrationRecord %s: %v", oldID, err)
	}
	return rec
}

func TestPlanDryRunPreflightAndNoWrites(t *testing.T) {
	te := newTestEnv(t)
	ctx := context.Background()
	pkg := te.pkg(testPackageSpec{
		Batch: "batch-001",
		Demos: []testDemoSpec{{ID: 1, Slug: "alpha", Title: "Alpha", Files: []testFileSpec{{Path: "files/index.html", Content: "A"}}}},
	})
	plan, err := te.engine.Plan(ctx, te.opts(), pkg)
	if err != nil {
		t.Fatalf("Plan: %v", err)
	}
	if plan.Status != StatusPlanned || !plan.Complete || plan.Counts.Add != 1 || len(plan.Items) != 1 {
		t.Fatalf("plan unexpected: %+v", plan)
	}
	if plan.Items[0].Action != PlanCreate || plan.Estimated.RequiredBytes <= 0 || !plan.Preflight.OK {
		t.Fatalf("plan item/estimate unexpected: %+v %+v", plan.Items[0], plan)
	}
	if te.count("migration_batches") != 0 || te.count("migration_records") != 0 || te.count("migration_changes") != 0 {
		t.Fatal("plan 预演必须不写账本/目标")
	}
	if _, err := os.Stat(te.storageRoot); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("plan 预演不应创建目标存储根: %v", err)
	}

	cases := []struct {
		name   string
		mutate func(*TargetOptions)
		needle string
	}{
		{"wrong env", func(o *TargetOptions) { o.Env = "prod" }, "target-env-mismatch"},
		{"wrong target id", func(o *TargetOptions) { o.TargetID = "other" }, "target-id-mismatch"},
		{"missing recovery point", func(o *TargetOptions) { o.RecoveryPoint = "" }, "recovery-point-missing"},
		{"wrong recovery env", func(o *TargetOptions) {
			o.RecoveryPoint = writeRecoveryPoint(t, te.root, "prod", "pre-test", "rp-prod", "B")
		}, "恢复点环境"},
		{"insufficient space", func(o *TargetOptions) { o.MinFreeMiB = 1 << 40 }, "insufficient-space"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			opt := te.opts()
			tc.mutate(&opt)
			res, err := te.engine.Plan(ctx, opt, pkg)
			if err == nil || !errors.Is(err, ErrPreflight) {
				t.Fatalf("expected preflight error, got %v", err)
			}
			if res.Status != StatusPreflightFailed || res.Preflight.OK {
				t.Fatalf("preflight result unexpected: %+v", res)
			}
			joined := strings.Join(res.Preflight.Reasons, "|")
			if !strings.Contains(joined, tc.needle) {
				t.Fatalf("reasons %q missing %q", joined, tc.needle)
			}
			if te.count("migration_batches") != 0 || te.count("migration_changes") != 0 {
				t.Fatal("preflight failure must not write ledger")
			}
		})
	}

	// 篡改恢复点产物摘要
	badRP := writeRecoveryPoint(t, te.root, "pre", "pre-test", "rp-bad", "GOOD")
	writeTextFile(t, filepath.Join(te.root, "rp-bad.backup"), "BAD")
	opt := te.opts()
	opt.RecoveryPoint = badRP
	res, err := te.engine.Plan(ctx, opt, pkg)
	if err == nil || !strings.Contains(strings.Join(res.Preflight.Reasons, "|"), "摘要不一致") {
		t.Fatalf("tampered recovery point must fail: %v %+v", err, res.Preflight)
	}

	// 不完整导出：整批拒绝，不产生删除计划、不写任何东西。
	incomplete := writeTestPackage(t, filepath.Join(te.root, "incomplete"), testPackageSpec{
		Batch: "batch-incomplete", OmitSecond: true,
		MissingFiles: []ManifestMissing{{Path: "media/missing.png", Role: "cover", Reason: "missing-file"}},
	})
	incPkg, err := LoadPackage(incomplete)
	if err != nil {
		t.Fatalf("LoadPackage incomplete: %v", err)
	}
	planRes, err := te.engine.Plan(ctx, te.opts(), incPkg)
	if err == nil || !errors.Is(err, ErrIncompleteExport) {
		t.Fatalf("expected incomplete export error: %v", err)
	}
	if planRes.Status != StatusIncompleteExport || planRes.Counts.Missing != 1 || len(planRes.Items) != 0 {
		t.Fatalf("incomplete plan unexpected: %+v", planRes)
	}
	impRes, err := te.engine.Import(ctx, te.opts(), incPkg)
	if err == nil || !errors.Is(err, ErrIncompleteExport) || impRes.Status != StatusIncompleteExport {
		t.Fatalf("incomplete import unexpected: %v %+v", err, impRes)
	}
	if te.count("migration_batches") != 0 || te.count("migration_records") != 0 || te.count("migration_changes") != 0 {
		t.Fatal("incomplete export must not write ledger/target")
	}
}

func TestImportIdempotentRetryVerifyAndBatchConflict(t *testing.T) {
	te := newTestEnv(t)
	ctx := context.Background()
	pkg := te.pkg(testPackageSpec{
		Batch: "batch-001",
		Demos: []testDemoSpec{
			{ID: 1, Slug: "alpha", Title: "Alpha", ViewCount: 11, DownloadCount: 3,
				Files: []testFileSpec{{Path: "files/index.html", Content: "SHARED"}}},
			{ID: 2, Slug: "beta", Title: "Beta", ViewCount: 5, DownloadCount: 1,
				Files: []testFileSpec{{Path: "files/index.html", Content: "SHARED"}}},
		},
	})
	imp, err := te.engine.Import(ctx, te.opts(), pkg)
	if err != nil {
		t.Fatalf("Import: %v", err)
	}
	if imp.Status != StatusCompleted || imp.Counts.Created != 2 || imp.Counts.Conflicts != 0 {
		t.Fatalf("import unexpected: %+v", imp)
	}
	rec1 := te.record("1")
	if rec1.Env != "pre" || rec1.Source != "legacy" || rec1.EntityType != FixtureEntityType || rec1.NewID == "" ||
		rec1.Version != 1 || len(rec1.ContentDigest) != 64 || len(rec1.TargetDigest) != 64 ||
		rec1.Batch != "batch-001" || rec1.CreatedByBatch != "batch-001" || rec1.State != RecordActive {
		t.Fatalf("mapping record fields unexpected: %+v", rec1)
	}
	obj1 := te.object(rec1.NewID)
	if !obj1.Visible || obj1.Withdrawn || obj1.Interactions.Views != 11 || obj1.Interactions.Downloads != 3 {
		t.Fatalf("fixture object unexpected: %+v", obj1)
	}
	// 两条记录共享同一内容寻址文件，物理文件只存一份，引用两条。
	refs1, err := te.engine.queries().ListMigrationFileRefs(ctx, store.ListMigrationFileRefsParams{Env: "pre", Source: "legacy", EntityType: FixtureEntityType, OldID: "1"})
	if err != nil || len(refs1) != 1 {
		t.Fatalf("refs1: %v %v", refs1, err)
	}
	refs2, _ := te.engine.queries().ListMigrationFileRefs(ctx, store.ListMigrationFileRefsParams{Env: "pre", Source: "legacy", EntityType: FixtureEntityType, OldID: "2"})
	if len(refs2) != 1 || refs1[0].StoragePath != refs2[0].StoragePath {
		t.Fatalf("shared file refs mismatch: %+v %+v", refs1, refs2)
	}
	// 同一输入重跑：不重复建对象、不重复累计互动数据、不涨版本。
	imp2, err := te.engine.Import(ctx, te.opts(), pkg)
	if err != nil {
		t.Fatalf("Import rerun: %v", err)
	}
	if imp2.Status != StatusCompleted || imp2.Counts.Created != 0 || imp2.Counts.Updated != 0 || imp2.Counts.Unchanged != 2 {
		t.Fatalf("rerun unexpected: %+v", imp2)
	}
	rec1After := te.record("1")
	if rec1After.Version != 1 || rec1After.TargetDigest != rec1.TargetDigest || rec1After.ContentDigest != rec1.ContentDigest {
		t.Fatalf("rerun must be no-op on record: %+v", rec1After)
	}
	obj1After := te.object(rec1.NewID)
	if obj1After.Interactions.Views != 11 || obj1After.Interactions.Downloads != 3 {
		t.Fatalf("rerun must not double accumulate interactions: %+v", obj1After.Interactions)
	}
	if te.count("migration_records") != 2 || te.count("migration_file_refs") != 2 {
		t.Fatal("rerun must not duplicate records/refs")
	}

	ver, err := te.engine.Verify(ctx, te.opts(), pkg)
	if err != nil || !ver.OK || ver.Status != StatusVerified || ver.RecordsChecked != 2 || ver.FilesChecked != 2 {
		t.Fatalf("verify unexpected: err=%v %+v", err, ver)
	}

	// 同批次名不同清单：拒绝覆盖账本/目标。
	conflicting := te.pkg(testPackageSpec{
		Batch: "batch-001",
		Demos: []testDemoSpec{{ID: 1, Slug: "alpha", Title: "DIFFERENT", Files: []testFileSpec{{Path: "files/index.html", Content: "OTHER"}}}},
	})
	_, err = te.engine.Import(ctx, te.opts(), conflicting)
	if !errors.Is(err, ErrBatchConflict) {
		t.Fatalf("expected batch conflict, got %v", err)
	}
	if te.object(rec1.NewID).Title != "Alpha" {
		t.Fatal("batch conflict must not overwrite target")
	}

	// 目标被人工修改后 verify 应报告不一致（不写目标）。
	te.editObject(rec1.NewID, func(o *FixtureObject) { o.Title = "HUMAN EDIT" })
	ver2, err := te.engine.Verify(ctx, te.opts(), pkg)
	if err != nil {
		t.Fatalf("Verify after manual edit: %v", err)
	}
	if ver2.OK || ver2.Status != StatusVerifyFailed {
		t.Fatalf("verify must fail after manual edit: %+v", ver2)
	}
	found := false
	for _, c := range ver2.Checks {
		if strings.Contains(c.Name, "target-digest") && !c.OK {
			found = true
		}
	}
	if !found {
		t.Fatalf("verify missing target-digest failure: %+v", ver2.Checks)
	}
}

func TestIncrementalWithdrawDeleteIncompleteAndManualConflict(t *testing.T) {
	te := newTestEnv(t)
	ctx := context.Background()
	pkg1 := te.pkg(testPackageSpec{
		Batch: "batch-001",
		Demos: []testDemoSpec{
			{ID: 1, Slug: "alpha", Title: "Alpha", ViewCount: 1},
			{ID: 2, Slug: "beta", Title: "Beta"},
			{ID: 3, Slug: "gamma", Title: "Gamma"},
			{ID: 5, Slug: "delta", Title: "Delta"},
			{ID: 6, Slug: "eps", Title: "Eps"},
		},
	})
	if imp, err := te.engine.Import(ctx, te.opts(), pkg1); err != nil || imp.Counts.Created != 5 {
		t.Fatalf("import batch1: err=%v %+v", err, imp)
	}
	pkg2 := te.pkg(testPackageSpec{
		Batch: "batch-002",
		Demos: []testDemoSpec{
			{ID: 1, Slug: "alpha", Title: "Alpha V2", ViewCount: 2},
			{ID: 4, Slug: "zeta", Title: "Zeta"},
		},
		Excluded: []testExcludedSpec{{ID: 2, Slug: "beta", Reason: "status-rejected"}},
		RecheckChanges: []testRecheckSpec{
			{WorkID: 5, Slug: "delta", Change: "withdrawn", Action: "excluded", Reason: "withdrawn-during-export:status-rejected"},
			{WorkID: 6, Slug: "eps", Change: "deleted", Action: "excluded", Reason: "deleted-during-export"},
		},
	})
	plan, err := te.engine.Plan(ctx, te.opts(), pkg2)
	if err != nil {
		t.Fatalf("plan batch2: %v", err)
	}
	if plan.Counts.Add != 1 || plan.Counts.Update != 1 || plan.Counts.Withdraw != 2 || plan.Counts.Delete != 2 || plan.Counts.Unchanged != 0 {
		t.Fatalf("incremental plan counts unexpected: %+v items=%+v", plan.Counts, plan.Items)
	}
	reasons := map[string]string{}
	for _, item := range plan.Items {
		reasons[item.OldID] = item.Action + ":" + item.Reason
	}
	if !strings.Contains(reasons["2"], "withdraw:excluded:status-rejected") ||
		!strings.Contains(reasons["5"], "withdraw:recheck:withdrawn") ||
		!strings.Contains(reasons["3"], "delete:source-deleted") ||
		!strings.Contains(reasons["6"], "delete:recheck:deleted") {
		t.Fatalf("withdraw/delete reasons unexpected: %+v", reasons)
	}
	imp2, err := te.engine.Import(ctx, te.opts(), pkg2)
	if err != nil {
		t.Fatalf("import batch2: %v", err)
	}
	if imp2.Status != StatusCompleted || imp2.Counts.Created != 1 || imp2.Counts.Updated != 1 ||
		imp2.Counts.Withdrawn != 2 || imp2.Counts.Deleted != 2 {
		t.Fatalf("incremental import unexpected: %+v", imp2)
	}
	if rec := te.record("1"); rec.Version != 2 || rec.State != RecordActive || te.object(rec.NewID).Title != "Alpha V2" {
		t.Fatalf("edit update unexpected: %+v %+v", rec, te.object(rec.NewID))
	}
	for _, oldID := range []string{"2", "5"} {
		rec := te.record(oldID)
		obj := te.object(rec.NewID)
		if rec.State != RecordWithdrawn || obj.Visible || !obj.Withdrawn {
			t.Fatalf("withdrawn %s unexpected: rec=%+v obj=%+v", oldID, rec, obj)
		}
	}
	for _, oldID := range []string{"3", "6"} {
		rec := te.record(oldID)
		obj := te.object(rec.NewID)
		if rec.State != RecordDeleted || obj.Visible || !obj.Withdrawn {
			t.Fatalf("deleted %s unexpected: rec=%+v obj=%+v", oldID, rec, obj)
		}
	}
	if ver, err := te.engine.Verify(ctx, te.opts(), pkg2); err != nil || !ver.OK {
		t.Fatalf("verify batch2 unexpected: err=%v %+v", err, ver)
	}

	// 不完整导出：缺 data/demos.jsonl 且缺 second snapshot，旧映射 old4 不能按缺失删除。
	incDir := writeTestPackage(t, filepath.Join(te.root, "incomplete-003"), testPackageSpec{
		Batch: "batch-003", Demos: []testDemoSpec{{ID: 1, Slug: "alpha", Title: "SHOULD NOT APPLY"}},
		MissingDemosFile: true, OmitSecond: true,
	})
	incPkg, err := LoadPackage(incDir)
	if err != nil || incPkg.Complete {
		t.Fatalf("incomplete package expected: err=%v complete=%v", err, incPkg.Complete)
	}
	incPlan, err := te.engine.Plan(ctx, te.opts(), incPkg)
	if err == nil || !errors.Is(err, ErrIncompleteExport) || incPlan.Status != StatusIncompleteExport || len(incPlan.Items) != 0 {
		t.Fatalf("incomplete plan must reject: err=%v %+v", err, incPlan)
	}
	incImp, err := te.engine.Import(ctx, te.opts(), incPkg)
	if err == nil || !errors.Is(err, ErrIncompleteExport) || incImp.Status != StatusIncompleteExport {
		t.Fatalf("incomplete import must reject: err=%v %+v", err, incImp)
	}
	if rec4 := te.record("4"); rec4.State != RecordActive || !te.object(rec4.NewID).Visible {
		t.Fatalf("incomplete export must not delete active mapping: %+v", rec4)
	}
	if te.count("migration_batches") != 2 {
		t.Fatalf("incomplete export must not create batch row: %d", te.count("migration_batches"))
	}

	// 目标人工修改冲突：batch-004 想再次编辑 old1，但目标被人工改过 -> 只报告冲突、不覆盖。
	rec1Before := te.record("1")
	te.editObject(rec1Before.NewID, func(o *FixtureObject) { o.Title = "HUMAN EDIT" })
	pkg4 := te.pkg(testPackageSpec{
		Batch: "batch-004",
		Demos: []testDemoSpec{
			{ID: 1, Slug: "alpha", Title: "Alpha V3", ViewCount: 9},
			{ID: 4, Slug: "zeta", Title: "Zeta"},
		},
	})
	plan4, err := te.engine.Plan(ctx, te.opts(), pkg4)
	if err != nil {
		t.Fatalf("plan manual conflict: %v", err)
	}
	var conflictItem *PlanItem
	for i := range plan4.Items {
		if plan4.Items[i].OldID == "1" {
			conflictItem = &plan4.Items[i]
		}
	}
	if conflictItem == nil || conflictItem.Action != PlanConflict || conflictItem.Reason != "manual-modification" || !conflictItem.ManualConflict {
		t.Fatalf("manual conflict plan unexpected: %+v", conflictItem)
	}
	if plan4.Counts.Conflict != 1 || plan4.Counts.Unchanged != 1 {
		t.Fatalf("manual conflict counts unexpected: %+v", plan4.Counts)
	}
	imp4, err := te.engine.Import(ctx, te.opts(), pkg4)
	if err != nil || imp4.Counts.Conflicts != 1 || imp4.Counts.Unchanged != 1 || imp4.Counts.Updated != 0 {
		t.Fatalf("manual conflict import unexpected: err=%v %+v", err, imp4)
	}
	if obj := te.object(rec1Before.NewID); obj.Title != "HUMAN EDIT" {
		t.Fatalf("manual modification must be protected, got %q", obj.Title)
	}
	rec1After := te.record("1")
	if rec1After.ContentDigest != rec1Before.ContentDigest || rec1After.TargetDigest != rec1Before.TargetDigest || rec1After.Version != rec1Before.Version {
		t.Fatalf("conflict must not change mapping: before=%+v after=%+v", rec1Before, rec1After)
	}
	batch4, err := te.engine.queries().GetMigrationBatch(ctx, store.GetMigrationBatchParams{Env: "pre", Source: "legacy", Batch: "batch-004"})
	if err != nil {
		t.Fatalf("get batch-004: %v", err)
	}
	changeConflict, err := te.engine.queries().GetMigrationChange(ctx, store.GetMigrationChangeParams{BatchID: batch4.ID, EntityType: FixtureEntityType, OldID: "1", Action: ActionConflict})
	if err != nil || changeConflict.Status != ChangeConflict || changeConflict.Reason != "manual-modification" {
		t.Fatalf("conflict change row unexpected: %+v err=%v", changeConflict, err)
	}

	// 曾撤回对象再次出现在完整清单：不自动重新公开，冲突待人工复核。
	pkg5 := te.pkg(testPackageSpec{
		Batch: "batch-005",
		Demos: []testDemoSpec{
			{ID: 1, Slug: "alpha", Title: "Alpha V2", ViewCount: 2},
			{ID: 2, Slug: "beta", Title: "Beta Reappeared"},
			{ID: 4, Slug: "zeta", Title: "Zeta"},
		},
	})
	imp5, err := te.engine.Import(ctx, te.opts(), pkg5)
	if err != nil || imp5.Counts.Created != 0 || imp5.Counts.Deleted != 0 {
		t.Fatalf("withdrawn reappear must conflict: err=%v %+v", err, imp5)
	}
	reappearFound := false
	for _, item := range imp5.Items {
		if item.OldID == "2" && item.Status == ChangeConflict && item.Reason == "previously-withdrawn-requires-review" {
			reappearFound = true
		}
	}
	if !reappearFound {
		t.Fatalf("expected previously-withdrawn conflict for old2: %+v", imp5.Items)
	}
	rec2 := te.record("2")
	if rec2.State != RecordWithdrawn || te.object(rec2.NewID).Visible {
		t.Fatalf("withdrawn object must stay hidden: %+v %+v", rec2, te.object(rec2.NewID))
	}
}

// 用仓库内 #868 的真实导出器从合成旧站导出批次包（默认使用仓库 scripts/legacy-export*，
// 也支持 LEGACY_EXPORT_SCRIPT_DIR 指向只读快照；脚本不在当前工作树时跳过），验证真实 manifest 的 skipped 数组/
// 摘要/文件完全兼容，且破坏后仍按 incomplete-export 处理。
func TestLoadPackageActualLegacyExportPackage(t *testing.T) {
	scriptDir := os.Getenv("LEGACY_EXPORT_SCRIPT_DIR")
	if scriptDir == "" {
		repoRoot, err := filepath.Abs(filepath.Join("..", "..", "..", ".."))
		if err != nil {
			t.Fatal(err)
		}
		scriptDir = filepath.Join(repoRoot, "scripts")
	}
	for _, rel := range []string{"legacy-export.mjs", filepath.Join("legacy-export", "test-fixture.mjs")} {
		if _, err := os.Stat(filepath.Join(scriptDir, rel)); err != nil {
			t.Skipf("#868 导出脚本不在当前工作树（%s），跳过真实导出回归: %v", rel, err)
		}
	}
	root := t.TempDir()
	nodeScript := `
import path from 'node:path';
import fsp from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
const scripts = process.env.LEGACY_EXPORT_SCRIPT_DIR;
const root = process.env.LEGACY_EXPORT_OUT_ROOT;
const { createSyntheticLegacySite } = await import(pathToFileURL(path.join(scripts, 'legacy-export', 'test-fixture.mjs')).href);
const { runExport } = await import(pathToFileURL(path.join(scripts, 'legacy-export', 'export.mjs')).href);
const { extractPackage } = await import(pathToFileURL(path.join(scripts, 'legacy-export', 'bundle.mjs')).href);
const { excludedDirReason, excludedFileReason } = await import(pathToFileURL(path.join(scripts, 'legacy-export', 'file-rules.mjs')).href);
async function exportSite(site, base, batch) {
  const key = randomBytes(32);
  const result = await runExport({ sqlitePath: site.sqlitePath, worksRoot: site.worksRoot, outDir: path.join(base, 'out'), tempRoot: path.join(base, 'tmp'), batch, key });
  const extracted = path.join(base, 'extracted');
  await extractPackage({ packageDir: result.packageDir, key, destDir: extracted });
  return extracted;
}
const nonEmptySite = createSyntheticLegacySite(path.join(root, 'nonempty-site'));
try {
  const extractedNonEmpty = await exportSite(nonEmptySite, path.join(root, 'nonempty'), 'batch-868-e2e');
  process.stdout.write('EXTRACTED_NONEMPTY=' + extractedNonEmpty + '\n');
} finally { nonEmptySite.close(); }
const cleanSite = createSyntheticLegacySite(path.join(root, 'clean-site'));
try {
  const allow = new Set(['demos','prompts','users','models','model_aliases','demo_models','tags','demo_tags','tasks','demo_tasks']);
  const rows = cleanSite.db.prepare('SELECT id, slug, status, sites FROM demos').all();
  const keepSlugs = new Set();
  const removeIds = [];
  for (const row of rows) {
    const tokens = String(row.sites || '').split(',').map((s) => s.trim().toLowerCase());
    const validSlug = typeof row.slug === 'string' && row.slug && row.slug !== '.' && row.slug !== '..' && !/[/\\\0]/.test(row.slug);
    if (row.status === 'approved' && tokens.includes('deep') && validSlug) keepSlugs.add(row.slug);
    else removeIds.push(row.id);
  }
  for (const id of removeIds) {
    for (const rel of ['demo_models','demo_tags','demo_tasks']) cleanSite.db.prepare('DELETE FROM ' + rel + ' WHERE demo_id = ?').run(id);
    cleanSite.db.prepare('DELETE FROM demos WHERE id = ?').run(id);
  }
  const tables = cleanSite.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
  for (const name of tables) if (!allow.has(name)) cleanSite.db.exec('DROP TABLE "' + name.replaceAll('"', '""') + '"');
  const worksRoot = cleanSite.worksRoot;
  for (const entry of await fsp.readdir(worksRoot)) {
    if (entry !== 'demos' && entry !== 'media') await fsp.rm(path.join(worksRoot, entry), { recursive: true, force: true });
  }
  async function prune(dir, relPrefix) {
    let entries = [];
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const rel = relPrefix ? relPrefix + '/' + entry.name : entry.name;
      const full = path.join(dir, entry.name);
      const st = await fsp.lstat(full);
      if (st.isSymbolicLink() || (!st.isDirectory() && !st.isFile())) { await fsp.rm(full, { recursive: true, force: true }); continue; }
      if (st.isDirectory()) {
        if (excludedDirReason(entry.name)) { await fsp.rm(full, { recursive: true, force: true }); continue; }
        await prune(full, rel);
      } else if (excludedFileReason(rel)) {
        await fsp.rm(full, { force: true });
      }
    }
  }
  const demosDir = path.join(worksRoot, 'demos');
  for (const entry of await fsp.readdir(demosDir, { withFileTypes: true })) {
    const full = path.join(demosDir, entry.name);
    if (!keepSlugs.has(entry.name) || !entry.isDirectory()) { await fsp.rm(full, { recursive: true, force: true }); continue; }
    for (const sub of await fsp.readdir(full)) if (sub !== 'files') await fsp.rm(path.join(full, sub), { recursive: true, force: true });
    try { await prune(path.join(full, 'files'), ''); } catch {}
  }
  try { await prune(path.join(worksRoot, 'media'), ''); } catch {}
  const extractedEmpty = await exportSite(cleanSite, path.join(root, 'empty'), 'batch-868-empty');
  process.stdout.write('EXTRACTED_EMPTY=' + extractedEmpty + '\n');
} finally { cleanSite.close(); }
`
	cmd := exec.Command("node", "--input-type=module", "-e", nodeScript)
	cmd.Env = append(os.Environ(), "LEGACY_EXPORT_SCRIPT_DIR="+scriptDir, "LEGACY_EXPORT_OUT_ROOT="+root)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("执行 #868 合成数据导出失败: %v\n%s", err, out)
	}
	extractedNonEmpty, extractedEmpty := "", ""
	for _, line := range strings.Split(string(out), "\n") {
		if strings.HasPrefix(line, "EXTRACTED_NONEMPTY=") {
			extractedNonEmpty = strings.TrimSpace(strings.TrimPrefix(line, "EXTRACTED_NONEMPTY="))
		}
		if strings.HasPrefix(line, "EXTRACTED_EMPTY=") {
			extractedEmpty = strings.TrimSpace(strings.TrimPrefix(line, "EXTRACTED_EMPTY="))
		}
	}
	if extractedNonEmpty == "" || extractedEmpty == "" {
		t.Fatalf("未找到 #868 导出目录标记: %s", out)
	}
	pkgNonEmpty, err := LoadPackage(extractedNonEmpty)
	if err != nil || !pkgNonEmpty.Complete {
		t.Fatalf("真实 #868 非空跳过项导出包必须完整可读: err=%v reasons=%v", err, pkgNonEmpty.CompletenessReasons)
	}
	if pkgNonEmpty.Manifest.AllowlistVersion != "old-stack-docs-v3" ||
		len(pkgNonEmpty.Manifest.Skipped.Filesystem) == 0 || len(pkgNonEmpty.Manifest.Skipped.Tables) == 0 {
		t.Fatalf("真实导出 skipped 数组/allowlist 未按预期解析: version=%s skipped=%+v",
			pkgNonEmpty.Manifest.AllowlistVersion, pkgNonEmpty.Manifest.Skipped)
	}
	pkgEmpty, err := LoadPackage(extractedEmpty)
	if err != nil || !pkgEmpty.Complete {
		t.Fatalf("真实 #868 空跳过项导出包必须完整可读: err=%v reasons=%v", err, pkgEmpty.CompletenessReasons)
	}
	if pkgEmpty.Manifest.Skipped.Filesystem == nil || len(pkgEmpty.Manifest.Skipped.Filesystem) != 0 ||
		pkgEmpty.Manifest.Skipped.Tables == nil || len(pkgEmpty.Manifest.Skipped.Tables) != 0 ||
		pkgEmpty.Manifest.Skipped.Demos == nil || len(pkgEmpty.Manifest.Skipped.Demos) != 0 || pkgEmpty.Manifest.Skipped.Items != 0 {
		t.Fatalf("真实导出空 skipped 数组未按预期解析: %+v", pkgEmpty.Manifest.Skipped)
	}
	extracted := extractedNonEmpty
	manifestPath := filepath.Join(extracted, "manifest.json")
	raw, err := os.ReadFile(manifestPath)
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	doc["source"].(map[string]any)["second"] = nil
	patched, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(manifestPath, append(patched, '\n'), 0o644); err != nil {
		t.Fatal(err)
	}
	incomplete, err := LoadPackage(extracted)
	if err != nil || incomplete.Complete || !strings.Contains(strings.Join(incomplete.CompletenessReasons, "|"), "missing-second-snapshot") {
		t.Fatalf("不完整的真实导出包必须按 incomplete-export 拒绝: err=%v complete=%v reasons=%v", err, incomplete.Complete, incomplete.CompletenessReasons)
	}
	if insp := Inspect(incomplete); insp.Status != StatusIncompleteExport {
		t.Fatalf("incomplete inspect status=%s", insp.Status)
	}
}
