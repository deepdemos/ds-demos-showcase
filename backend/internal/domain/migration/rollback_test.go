package migration

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

func (te *testEnv) rollbackOpts(batch string) TargetOptions {
	o := te.opts()
	o.Batch = batch
	return o
}
func (te *testEnv) putPreexistingObject(id, slug, title string) {
	obj := FixtureObject{ID: id, Slug: slug, Title: title, Visible: true, Files: []TargetFile{}}
	raw, _, err := fixtureCanonical(&obj)
	if err != nil {
		te.t.Fatal(err)
	}
	full, err := te.adapter.objectFullPath(FixtureEntityType, id)
	if err != nil {
		te.t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
		te.t.Fatal(err)
	}
	if err := os.WriteFile(full, raw, 0o644); err != nil {
		te.t.Fatal(err)
	}
}
func TestRollbackCreateUpdateSharedFilesAndPreexisting(t *testing.T) {
	te := newTestEnv(t)
	ctx := context.Background()
	te.putPreexistingObject("pre-1", "preexisting", "Original Target")
	pkg1 := te.pkg(testPackageSpec{
		Batch: "batch-001",
		Demos: []testDemoSpec{
			{ID: 1, Slug: "alpha", Title: "V1", Files: []testFileSpec{{Path: "files/index.html", Content: "SHARED"}}},
			{ID: 2, Slug: "beta", Title: "Beta", Files: []testFileSpec{{Path: "files/index.html", Content: "SHARED"}}},
			{ID: 3, Slug: "gamma", Title: "Gamma", Files: []testFileSpec{{Path: "files/index.html", Content: "GAMMA_ONLY"}}},
		},
	})
	if imp, err := te.engine.Import(ctx, te.opts(), pkg1); err != nil || imp.Counts.Created != 3 {
		t.Fatalf("import batch1: err=%v %+v", err, imp)
	}
	rec1, rec2, rec3 := te.record("1"), te.record("2"), te.record("3")
	sharedRefs, _ := te.engine.queries().ListMigrationFileRefs(ctx, store.ListMigrationFileRefsParams{Env: "pre", Source: "legacy", EntityType: FixtureEntityType, OldID: "1"})
	if len(sharedRefs) != 1 {
		t.Fatalf("shared refs missing: %+v", sharedRefs)
	}
	sharedPath := sharedRefs[0].StoragePath
	gammaRefs, _ := te.engine.queries().ListMigrationFileRefs(ctx, store.ListMigrationFileRefsParams{Env: "pre", Source: "legacy", EntityType: FixtureEntityType, OldID: "3"})
	gammaPath := gammaRefs[0].StoragePath
	if err := te.adapter.VerifyFile(ctx, sharedPath, sharedRefs[0].Sha256, sharedRefs[0].Size); err != nil {
		t.Fatalf("shared file verify: %v", err)
	}
	pkg2 := te.pkg(testPackageSpec{
		Batch: "batch-002",
		Demos: []testDemoSpec{
			{ID: 1, Slug: "alpha", Title: "V2", Files: []testFileSpec{{Path: "files/index.html", Content: "FILE_NEW_LONGER"}}},
			{ID: 2, Slug: "beta", Title: "Beta", Files: []testFileSpec{{Path: "files/index.html", Content: "SHARED"}}},
			{ID: 3, Slug: "gamma", Title: "Gamma", Files: []testFileSpec{{Path: "files/index.html", Content: "GAMMA_ONLY"}}},
			{ID: 4, Slug: "delta", Title: "Delta", Files: []testFileSpec{{Path: "files/index.html", Content: "SHARED"}}},
		},
	})
	if imp, err := te.engine.Import(ctx, te.opts(), pkg2); err != nil || imp.Counts.Updated != 1 || imp.Counts.Created != 1 || imp.Counts.Unchanged != 2 {
		t.Fatalf("import batch2: err=%v %+v", err, imp)
	}
	rec4 := te.record("4")
	// 回滚 batch-001：old1 已被 batch-002 更新 -> 保护；old2/old3 删除；共享文件因 old4 仍引用而保留。
	rb1, err := te.engine.Rollback(ctx, te.rollbackOpts("batch-001"))
	if err != nil {
		t.Fatalf("rollback batch1: %v", err)
	}
	if rb1.Status != StatusRollbackPartial || rb1.Counts.Deleted != 2 || rb1.Counts.Protected != 1 ||
		rb1.Counts.FilesKeptShared != 1 || rb1.Counts.FilesDeleted != 1 {
		t.Fatalf("rollback1 unexpected: %+v", rb1)
	}
	for _, rec := range []store.MigrationRecord{rec2, rec3} {
		if _, err := te.adapter.Read(ctx, FixtureEntityType, rec.NewID); err == nil {
			t.Fatalf("created object %s should be removed", rec.NewID)
		}
		if got := te.record(rec.OldID); got.State != RecordRolledBack {
			t.Fatalf("record %s state=%s", rec.OldID, got.State)
		}
	}
	if _, err := os.Stat(filepath.Join(te.storageRoot, filepath.FromSlash(gammaPath))); !os.IsNotExist(err) {
		t.Fatalf("unshared gamma file should be deleted: %v", err)
	}
	if err := te.adapter.VerifyFile(ctx, sharedPath, sharedRefs[0].Sha256, sharedRefs[0].Size); err != nil {
		t.Fatalf("shared file must remain referenced by batch2: %v", err)
	}
	if got := te.object(rec1.NewID); got.Title != "V2" {
		t.Fatalf("other-batch modified object must be protected, got %q", got.Title)
	}
	if got := te.object("pre-1"); got.Title != "Original Target" || got.Slug != "preexisting" {
		t.Fatalf("preexisting target object must be untouched: %+v", got)
	}
	// 回滚 batch-002：old1 恢复到 V1（before-image + 旧共享文件引用）；old4 删除；共享文件仍被 old1 引用而保留。
	rb2, err := te.engine.Rollback(ctx, te.rollbackOpts("batch-002"))
	if err != nil {
		t.Fatalf("rollback batch2: %v", err)
	}
	if rb2.Status != StatusRolledBack || rb2.Counts.Restored != 1 || rb2.Counts.Deleted != 1 ||
		rb2.Counts.FilesKeptShared != 1 || rb2.Counts.FilesDeleted != 1 {
		t.Fatalf("rollback2 unexpected: %+v", rb2)
	}
	restored := te.object(rec1.NewID)
	if restored.Title != "V1" || !restored.Visible {
		t.Fatalf("update rollback must restore before-image: %+v", restored)
	}
	if _, err := te.adapter.Read(ctx, FixtureEntityType, rec4.NewID); err == nil {
		t.Fatalf("batch2 created object %s should be removed", rec4.NewID)
	}
	rec1Restored := te.record("1")
	if rec1Restored.State != RecordActive || rec1Restored.Version != 1 || rec1Restored.ContentDigest != rec1.ContentDigest ||
		rec1Restored.TargetDigest != rec1.TargetDigest || rec1Restored.Batch != "batch-001" {
		t.Fatalf("restored record unexpected: %+v (original %+v)", rec1Restored, rec1)
	}
	refsAfter, _ := te.engine.queries().ListMigrationFileRefs(ctx, store.ListMigrationFileRefsParams{Env: "pre", Source: "legacy", EntityType: FixtureEntityType, OldID: "1"})
	if len(refsAfter) != 1 || refsAfter[0].StoragePath != sharedPath {
		t.Fatalf("restored file refs unexpected: %+v", refsAfter)
	}
	if err := te.adapter.VerifyFile(ctx, sharedPath, sharedRefs[0].Sha256, sharedRefs[0].Size); err != nil {
		t.Fatalf("shared file must remain after batch2 rollback: %v", err)
	}
	// 回滚重跑幂等。
	rb2Again, err := te.engine.Rollback(ctx, te.rollbackOpts("batch-002"))
	if err != nil {
		t.Fatalf("rollback batch2 rerun: %v", err)
	}
	if rb2Again.Status != StatusRollbackPartial || rb2Again.Counts.Deleted != 0 || rb2Again.Counts.Restored != 0 || rb2Again.Counts.Failed != 0 || rb2Again.Counts.Conflicts != 0 {
		t.Fatalf("rollback rerun must be idempotent/partial: %+v", rb2Again)
	}
	if got := te.object(rec1.NewID); got.Title != "V1" || got.Slug != "alpha" {
		t.Fatalf("rerun rollback changed target: %+v", got)
	}
	// 再回滚 batch-001：此次 old1 归 batch-001 且未被人工修改 -> 删除；共享文件最后一份引用移除后删除。
	rb1Again, err := te.engine.Rollback(ctx, te.rollbackOpts("batch-001"))
	if err != nil {
		t.Fatalf("rollback batch1 after batch2: %v", err)
	}
	if rb1Again.Status != StatusRollbackPartial || rb1Again.Counts.Deleted != 1 || rb1Again.Counts.FilesDeleted != 1 || rb1Again.Counts.Skipped != 2 {
		t.Fatalf("second rollback batch1 unexpected: %+v", rb1Again)
	}
	if _, err := te.adapter.Read(ctx, FixtureEntityType, rec1.NewID); err == nil {
		t.Fatalf("old1 should be removed on final rollback")
	}
	if _, err := os.Stat(filepath.Join(te.storageRoot, filepath.FromSlash(sharedPath))); !os.IsNotExist(err) {
		t.Fatalf("shared file should be deleted when last ref removed: %v", err)
	}
	if got := te.object("pre-1"); got.Title != "Original Target" {
		t.Fatalf("preexisting target object must still be untouched: %+v", got)
	}
	// 回滚后重跑同一批次：旧 create 变更行虽为 applied，也必须按新一次导入重建对象与文件。
	reimport, err := te.engine.Import(ctx, te.opts(), pkg1)
	if err != nil || reimport.Status != StatusCompleted || reimport.Counts.Created != 3 {
		t.Fatalf("re-import after rollback unexpected: err=%v %+v", err, reimport)
	}
	if got := te.object(rec1.NewID); got.Title != "V1" {
		t.Fatalf("re-import target unexpected: %+v", got)
	}
	rec1Re := te.record("1")
	if rec1Re.State != RecordActive || rec1Re.Batch != "batch-001" || rec1Re.Version != rec1.Version+1 {
		t.Fatalf("re-import record unexpected: %+v", rec1Re)
	}
	if err := te.adapter.VerifyFile(ctx, sharedPath, sharedRefs[0].Sha256, sharedRefs[0].Size); err != nil {
		t.Fatalf("shared file should be recreated after re-import: %v", err)
	}
	t.Run("cross batch rollback keeps shared file needed by before-image", func(t *testing.T) {
		te := newTestEnv(t)
		ctx := context.Background()
		fSpec := []testFileSpec{{Path: "files/index.html", Content: "SHARED_F"}}
		pkg1 := te.pkg(testPackageSpec{
			Batch: "batch-001",
			Demos: []testDemoSpec{
				{ID: 1, Slug: "alpha", Title: "V1", Files: fSpec},
				{ID: 2, Slug: "beta", Title: "Beta", Files: fSpec},
			},
		})
		if imp, err := te.engine.Import(ctx, te.opts(), pkg1); err != nil || imp.Counts.Created != 2 {
			t.Fatalf("import batch1: err=%v %+v", err, imp)
		}
		rec1 := te.record("1")
		refs, _ := te.engine.queries().ListMigrationFileRefs(ctx, store.ListMigrationFileRefsParams{Env: "pre", Source: "legacy", EntityType: FixtureEntityType, OldID: "1"})
		if len(refs) != 1 {
			t.Fatalf("shared file ref missing: %+v", refs)
		}
		shared := refs[0]
		pkg2 := te.pkg(testPackageSpec{
			Batch: "batch-002",
			Demos: []testDemoSpec{
				{ID: 1, Slug: "alpha", Title: "V2", Files: []testFileSpec{{Path: "files/index.html", Content: "REPLACEMENT_G_LONGER"}}},
				{ID: 2, Slug: "beta", Title: "Beta", Files: fSpec},
			},
		})
		if imp, err := te.engine.Import(ctx, te.opts(), pkg2); err != nil || imp.Counts.Updated != 1 || imp.Counts.Unchanged != 1 {
			t.Fatalf("import batch2: err=%v %+v", err, imp)
		}
		rb1, err := te.engine.Rollback(ctx, te.rollbackOpts("batch-001"))
		if err != nil || rb1.Status != StatusRollbackPartial || rb1.Counts.Protected != 1 || rb1.Counts.Deleted != 1 ||
			rb1.Counts.FilesDeleted != 0 || rb1.Counts.FilesKeptShared != 1 {
			t.Fatalf("rollback batch1 unexpected: err=%v %+v", err, rb1)
		}
		if err := te.adapter.VerifyFile(ctx, shared.StoragePath, shared.Sha256, shared.Size); err != nil {
			t.Fatalf("shared file needed by rollbackable before-image was deleted: %v", err)
		}
		rb2, err := te.engine.Rollback(ctx, te.rollbackOpts("batch-002"))
		if err != nil || rb2.Status != StatusRolledBack || rb2.Counts.Restored != 1 || rb2.Counts.Conflicts != 0 || rb2.Counts.FilesDeleted != 1 {
			t.Fatalf("rollback batch2 unexpected: err=%v %+v", err, rb2)
		}
		if got := te.object(rec1.NewID); got.Title != "V1" || len(got.Files) != 1 || got.Files[0].StoragePath != shared.StoragePath {
			t.Fatalf("before-image restore unexpected: %+v", got)
		}
		if err := te.adapter.VerifyFile(ctx, shared.StoragePath, shared.Sha256, shared.Size); err != nil {
			t.Fatalf("shared file missing after restore: %v", err)
		}
		rec1After := te.record("1")
		refsAfter, _ := te.engine.queries().ListMigrationFileRefs(ctx, store.ListMigrationFileRefsParams{Env: "pre", Source: "legacy", EntityType: FixtureEntityType, OldID: "1"})
		if rec1After.State != RecordActive || rec1After.Batch != "batch-001" || rec1After.TargetDigest != rec1.TargetDigest ||
			len(refsAfter) != 1 || refsAfter[0].StoragePath != shared.StoragePath || refsAfter[0].Sha256 != shared.Sha256 {
			t.Fatalf("restored record/refs unexpected: rec=%+v refs=%+v", rec1After, refsAfter)
		}
	})
}
func TestRollbackProtectsTombstonesManualEditsAndProtectedAccounts(t *testing.T) {
	te := newTestEnv(t)
	ctx := context.Background()
	pkg1 := te.pkg(testPackageSpec{
		Batch: "batch-001",
		Demos: []testDemoSpec{
			{ID: 1, Slug: "alpha", Title: "V1"},
			{ID: 2, Slug: "beta", Title: "Beta"},
			{ID: 3, Slug: "gamma", Title: "Gamma"},
		},
	})
	if imp, err := te.engine.Import(ctx, te.opts(), pkg1); err != nil || imp.Counts.Created != 3 {
		t.Fatalf("import batch1: err=%v %+v", err, imp)
	}
	// 模拟一个归本批次创建、但属于受保护原有账号的账本记录与变更。
	if _, err := te.engine.queries().UpsertMigrationRecord(ctx, store.UpsertMigrationRecordParams{
		Env: "pre", Source: "legacy", EntityType: "account", OldID: "acct-1", NewID: "orig-acct-1",
		Version: 1, ContentDigest: strings.Repeat("a", 64), TargetDigest: strings.Repeat("b", 64),
		Batch: "batch-001", CreatedByBatch: "batch-001", State: RecordActive, Protected: true, Metadata: []byte("{}"),
	}); err != nil {
		t.Fatalf("seed account record: %v", err)
	}
	if _, err := te.engine.queries().UpsertMigrationChange(ctx, store.UpsertMigrationChangeParams{
		BatchID: 1, Env: "pre", Source: "legacy", EntityType: "account", OldID: "acct-1", NewID: "orig-acct-1",
		Action: ActionCreate, Status: ChangeApplied, TargetDigestAfter: strings.Repeat("b", 64),
		ContentDigestAfter: strings.Repeat("a", 64), VersionAfter: 1, TargetBefore: []byte("null"), TargetAfter: []byte("null"),
	}); err != nil {
		t.Fatalf("seed account change: %v", err)
	}
	pkg2 := te.pkg(testPackageSpec{
		Batch: "batch-002",
		Demos: []testDemoSpec{
			{ID: 1, Slug: "alpha", Title: "V2"},
			{ID: 3, Slug: "gamma", Title: "Gamma"},
		},
		Excluded: []testExcludedSpec{{ID: 2, Slug: "beta", Reason: "status-rejected"}},
	})
	if imp, err := te.engine.Import(ctx, te.opts(), pkg2); err != nil || imp.Counts.Updated != 1 || imp.Counts.Withdrawn != 1 || imp.Counts.Unchanged != 1 {
		t.Fatalf("import batch2: err=%v %+v", err, imp)
	}
	rec1, rec2 := te.record("1"), te.record("2")
	if rec2.State != RecordWithdrawn || te.object(rec2.NewID).Visible {
		t.Fatalf("old2 should be withdrawn: %+v", rec2)
	}
	// 回滚 batch-001：账号受保护跳过；old1 已被 batch-002 修改保护；old2 是撤回墓碑保护；old3 删除。
	rb1, err := te.engine.Rollback(ctx, te.rollbackOpts("batch-001"))
	if err != nil {
		t.Fatalf("rollback batch1: %v", err)
	}
	if rb1.Counts.TombstonesHidden != 1 || rb1.Counts.Protected < 2 || rb1.Counts.Deleted != 1 {
		t.Fatalf("rollback protection counts unexpected: %+v", rb1)
	}
	preds := map[string]string{}
	for _, item := range rb1.Items {
		if item.EntityType == "account" {
			preds["account"] = item.Reason
		}
		if item.OldID == "2" {
			preds["old2"] = item.Reason
		}
	}
	if preds["account"] != "protected-original" {
		t.Fatalf("account must be protected, got %q", preds["account"])
	}
	if !strings.Contains(preds["old2"], "tombstone-protected") {
		t.Fatalf("tombstone must be protected, got %q", preds["old2"])
	}
	rec2After := te.record("2")
	if rec2After.State != RecordWithdrawn || te.object(rec2.NewID).Visible {
		t.Fatalf("rollback must not re-publicize withdrawn content: %+v %+v", rec2After, te.object(rec2.NewID))
	}
	acct, err := te.engine.queries().GetMigrationRecord(ctx, store.GetMigrationRecordParams{Env: "pre", Source: "legacy", EntityType: "account", OldID: "acct-1"})
	if err != nil || acct.State != RecordActive {
		t.Fatalf("protected account record must remain: %+v err=%v", acct, err)
	}
	// 目标被人工修改后回滚 batch-002 的更新项：冲突报告并保留人工修改，不覆盖。
	te.editObject(rec1.NewID, func(o *FixtureObject) { o.Title = "HUMAN EDIT" })
	rb2, err := te.engine.Rollback(ctx, te.rollbackOpts("batch-002"))
	if err != nil {
		t.Fatalf("rollback batch2: %v", err)
	}
	if rb2.Status != StatusRollbackPartial || rb2.Counts.Conflicts != 1 || rb2.Counts.Restored != 0 {
		t.Fatalf("manual conflict rollback unexpected: %+v", rb2)
	}
	if obj := te.object(rec1.NewID); obj.Title != "HUMAN EDIT" {
		t.Fatalf("manual target edit must be preserved, got %q", obj.Title)
	}
	if got := te.record("1"); got.Batch != "batch-002" || got.TargetDigest != rec1.TargetDigest {
		t.Fatalf("conflicted rollback must not change record: %+v", got)
	}
}
func TestRollbackCreateManualEditAndSlugConflictProtection(t *testing.T) {
	t.Run("manual edit on created item blocks delete", func(t *testing.T) {
		te := newTestEnv(t)
		ctx := context.Background()
		pkg := te.pkg(testPackageSpec{
			Batch: "batch-001",
			Demos: []testDemoSpec{{ID: 1, Slug: "alpha", Title: "V1"}},
		})
		if imp, err := te.engine.Import(ctx, te.opts(), pkg); err != nil || imp.Counts.Created != 1 {
			t.Fatalf("import: err=%v %+v", err, imp)
		}
		rec := te.record("1")
		te.editObject(rec.NewID, func(o *FixtureObject) { o.Title = "HUMAN" })
		rb, err := te.engine.Rollback(ctx, te.rollbackOpts("batch-001"))
		if err != nil {
			t.Fatalf("rollback: %v", err)
		}
		if rb.Status != StatusRollbackPartial || rb.Counts.Conflicts != 1 || rb.Counts.Deleted != 0 {
			t.Fatalf("rollback manual edit protection unexpected: %+v", rb)
		}
		if got := te.object(rec.NewID); got.Title != "HUMAN" {
			t.Fatalf("manual edit lost: %+v", got)
		}
		if got := te.record("1"); got.State != RecordActive {
			t.Fatalf("record state must stay active: %+v", got)
		}
	})
	t.Run("preexisting target slug conflict is reported and never overwritten", func(t *testing.T) {
		te := newTestEnv(t)
		ctx := context.Background()
		te.putPreexistingObject("pre-taken", "taken", "Original Existing")
		pkg := te.pkg(testPackageSpec{
			Batch: "batch-001",
			Demos: []testDemoSpec{
				{ID: 1, Slug: "taken", Title: "Migration Wants This"},
				{ID: 2, Slug: "free", Title: "Free"},
			},
		})
		plan, err := te.engine.Plan(ctx, te.opts(), pkg)
		if err != nil {
			t.Fatalf("plan: %v", err)
		}
		if plan.Counts.Conflict != 1 || plan.Counts.Add != 1 {
			t.Fatalf("plan slug conflict counts unexpected: %+v", plan.Counts)
		}
		imp, err := te.engine.Import(ctx, te.opts(), pkg)
		if err != nil || imp.Counts.Conflicts != 1 || imp.Counts.Created != 1 {
			t.Fatalf("import slug conflict unexpected: err=%v %+v", err, imp)
		}
		raw, err := os.ReadFile(filepath.Join(te.storageRoot, FixtureRootPrefix, FixtureEntityType, "objects", "pre-taken.json"))
		if err != nil {
			t.Fatalf("preexisting object missing: %v", err)
		}
		var existing FixtureObject
		if err := json.Unmarshal(raw, &existing); err != nil || existing.Title != "Original Existing" || existing.Slug != "taken" {
			t.Fatalf("preexisting object overwritten: %+v err=%v", existing, err)
		}
		if _, err := te.engine.queries().GetMigrationRecord(ctx, store.GetMigrationRecordParams{Env: "pre", Source: "legacy", EntityType: FixtureEntityType, OldID: "1"}); err == nil {
			t.Fatal("conflicting old id must not get a mapping record")
		}
		rb, err := te.engine.Rollback(ctx, te.rollbackOpts("batch-001"))
		if err != nil {
			t.Fatalf("rollback: %v", err)
		}
		if rb.Counts.Deleted != 1 {
			t.Fatalf("rollback should only delete created free item: %+v", rb)
		}
		raw2, err := os.ReadFile(filepath.Join(te.storageRoot, FixtureRootPrefix, FixtureEntityType, "objects", "pre-taken.json"))
		if err != nil || !strings.Contains(string(raw2), "Original Existing") {
			t.Fatalf("preexisting object must survive rollback: %v %s", err, raw2)
		}
	})

	t.Run("update to a slug already owned by another target object is reported and not overwritten", func(t *testing.T) {
		te := newTestEnv(t)
		ctx := context.Background()
		te.putPreexistingObject("pre-taken", "taken", "Original Existing")
		pkg1 := te.pkg(testPackageSpec{
			Batch: "batch-001",
			Demos: []testDemoSpec{{ID: 1, Slug: "alpha", Title: "Alpha"}},
		})
		if imp, err := te.engine.Import(ctx, te.opts(), pkg1); err != nil || imp.Counts.Created != 1 {
			t.Fatalf("import batch1: err=%v %+v", err, imp)
		}
		rec := te.record("1")
		pkg2 := te.pkg(testPackageSpec{
			Batch: "batch-002",
			Demos: []testDemoSpec{{ID: 1, Slug: "taken", Title: "Alpha Edited"}},
		})
		plan, err := te.engine.Plan(ctx, te.opts(), pkg2)
		if err != nil {
			t.Fatalf("plan update slug conflict: %v", err)
		}
		if plan.Counts.Conflict != 1 || len(plan.Items) != 1 || plan.Items[0].Action != PlanConflict ||
			!strings.Contains(plan.Items[0].Reason, "target-slug-conflict:pre-taken") {
			t.Fatalf("update slug conflict plan unexpected: %+v", plan.Items)
		}
		imp, err := te.engine.Import(ctx, te.opts(), pkg2)
		if err != nil || imp.Counts.Conflicts != 1 || imp.Counts.Updated != 0 {
			t.Fatalf("update slug conflict import unexpected: err=%v %+v", err, imp)
		}
		if obj := te.object(rec.NewID); obj.Slug != "alpha" || obj.Title != "Alpha" {
			t.Fatalf("conflicting update must not overwrite target: %+v", obj)
		}
		recAfter := te.record("1")
		if recAfter.Version != rec.Version || recAfter.ContentDigest != rec.ContentDigest {
			t.Fatalf("conflicting update must not change mapping: %+v", recAfter)
		}
		raw, err := os.ReadFile(filepath.Join(te.storageRoot, FixtureRootPrefix, FixtureEntityType, "objects", "pre-taken.json"))
		if err != nil || !strings.Contains(string(raw), "Original Existing") {
			t.Fatalf("preexisting slug owner must be untouched: %v %s", err, raw)
		}
		// F1 回归 1：slug 冲突解除后同批重试可正常更新并回滚；同时模拟旧版清空 before-image 的 update 冲突行，
		// applyUpdate 必须拒绝复用并按当前目标/账本值重建 before-image。
		batch2, err := te.engine.queries().GetMigrationBatch(ctx, store.GetMigrationBatchParams{Env: "pre", Source: "legacy", Batch: "batch-002"})
		if err != nil {
			t.Fatalf("get batch-002: %v", err)
		}
		conflictRow, err := te.engine.queries().GetMigrationChange(ctx, store.GetMigrationChangeParams{BatchID: batch2.ID, EntityType: FixtureEntityType, OldID: "1", Action: ActionConflict})
		if err != nil || conflictRow.Status != ChangeConflict || !strings.Contains(conflictRow.Reason, "target-slug-conflict:pre-taken") {
			t.Fatalf("slug conflict must be recorded as separate conflict action row: %+v err=%v", conflictRow, err)
		}
		if _, err := te.engine.queries().GetMigrationChange(ctx, store.GetMigrationChangeParams{BatchID: batch2.ID, EntityType: FixtureEntityType, OldID: "1", Action: ActionUpdate}); err == nil {
			t.Fatal("first slug conflict must not create an update row that could overwrite before-image")
		}
		te.editObject("pre-taken", func(o *FixtureObject) { o.Slug = "taken-other" })
		planRetry, err := te.engine.Plan(ctx, te.opts(), pkg2)
		if err != nil || planRetry.Counts.Update != 1 || planRetry.Counts.Conflict != 0 {
			t.Fatalf("retry plan after slug conflict resolved unexpected: err=%v %+v", err, planRetry)
		}
		impRetry, err := te.engine.Import(ctx, te.opts(), pkg2)
		if err != nil || impRetry.Counts.Updated != 1 || impRetry.Counts.Conflicts != 0 {
			t.Fatalf("retry import after slug conflict resolved unexpected: err=%v %+v", err, impRetry)
		}
		if obj := te.object(rec.NewID); obj.Slug != "taken" || obj.Title != "Alpha Edited" {
			t.Fatalf("retried update target unexpected: %+v", obj)
		}
		recUpdated := te.record("1")
		if recUpdated.Version != 2 || recUpdated.Batch != "batch-002" {
			t.Fatalf("retried update record unexpected: %+v", recUpdated)
		}
		updRow, err := te.engine.queries().GetMigrationChange(ctx, store.GetMigrationChangeParams{BatchID: batch2.ID, EntityType: FixtureEntityType, OldID: "1", Action: ActionUpdate})
		if err != nil || updRow.Status != ChangeApplied {
			t.Fatalf("retried update change row unexpected: %+v err=%v", updRow, err)
		}
		var beforeObj FixtureObject
		if err := json.Unmarshal(updRow.TargetBefore, &beforeObj); err != nil || beforeObj.Title != "Alpha" || beforeObj.Slug != "alpha" {
			t.Fatalf("retried update must rebuild before-image, got %s err=%v", updRow.TargetBefore, err)
		}
		rb, err := te.engine.Rollback(ctx, te.rollbackOpts("batch-002"))
		if err != nil || rb.Status != StatusRolledBack || rb.Counts.Restored != 1 || rb.Counts.Failed != 0 {
			t.Fatalf("rollback after slug-conflict retry unexpected: err=%v %+v", err, rb)
		}
		if obj := te.object(rec.NewID); obj.Slug != "alpha" || obj.Title != "Alpha" {
			t.Fatalf("rollback after slug-conflict retry must restore V1: %+v", obj)
		}
		if restored := te.record("1"); restored.Version != rec.Version || restored.Batch != "batch-001" || restored.ContentDigest != rec.ContentDigest {
			t.Fatalf("rollback after slug-conflict retry record unexpected: %+v", restored)
		}
	})

	t.Run("legacy cleared-before-image conflict update row is rebuilt on retry", func(t *testing.T) {
		te := newTestEnv(t)
		ctx := context.Background()
		pkg1 := te.pkg(testPackageSpec{Batch: "batch-001", Demos: []testDemoSpec{{ID: 1, Slug: "alpha", Title: "V1"}}})
		if _, err := te.engine.Import(ctx, te.opts(), pkg1); err != nil {
			t.Fatalf("import batch1: %v", err)
		}
		rec := te.record("1")
		pkg2 := te.pkg(testPackageSpec{Batch: "batch-002", Demos: []testDemoSpec{{ID: 1, Slug: "alpha", Title: "V2"}}})
		batchID, err := te.engine.queries().InsertMigrationBatch(ctx, store.InsertMigrationBatchParams{
			Env: "pre", Source: "legacy", Batch: "batch-002", ManifestSha256: pkg2.ManifestSHA256,
			AllowlistVersion: pkg2.Manifest.AllowlistVersion, Status: BatchImporting, Report: []byte("{}"),
		})
		if err != nil {
			t.Fatalf("seed batch-002: %v", err)
		}
		if _, err := te.engine.queries().UpsertMigrationChange(ctx, store.UpsertMigrationChangeParams{
			BatchID: batchID, Env: "pre", Source: "legacy", EntityType: FixtureEntityType, OldID: "1", NewID: rec.NewID,
			Action: ActionUpdate, Status: ChangeConflict, Reason: "legacy-cleared-before-image",
			TargetBefore: []byte("null"), TargetAfter: []byte("null"),
		}); err != nil {
			t.Fatalf("seed legacy conflict update row: %v", err)
		}
		imp, err := te.engine.Import(ctx, te.opts(), pkg2)
		if err != nil || imp.Counts.Updated != 1 || imp.Counts.Conflicts != 0 {
			t.Fatalf("retry with legacy conflict row unexpected: err=%v %+v", err, imp)
		}
		updRow, err := te.engine.queries().GetMigrationChange(ctx, store.GetMigrationChangeParams{BatchID: batchID, EntityType: FixtureEntityType, OldID: "1", Action: ActionUpdate})
		if err != nil || updRow.Status != ChangeApplied {
			t.Fatalf("update row after retry unexpected: %+v err=%v", updRow, err)
		}
		var beforeObj FixtureObject
		if err := json.Unmarshal(updRow.TargetBefore, &beforeObj); err != nil || beforeObj.Title != "V1" {
			t.Fatalf("before-image was not rebuilt: %s err=%v", updRow.TargetBefore, err)
		}
		rb, err := te.engine.Rollback(ctx, te.rollbackOpts("batch-002"))
		if err != nil || rb.Status != StatusRolledBack || rb.Counts.Restored != 1 {
			t.Fatalf("rollback after legacy row retry unexpected: err=%v %+v", err, rb)
		}
		if obj := te.object(rec.NewID); obj.Title != "V1" {
			t.Fatalf("rollback must restore V1: %+v", obj)
		}
	})

	t.Run("applied update recheck conflict preserves before-image and rollback restores", func(t *testing.T) {
		te := newTestEnv(t)
		ctx := context.Background()
		importBatch := func(batch, title string) {
			pkg := te.pkg(testPackageSpec{Batch: batch, Demos: []testDemoSpec{{ID: 1, Slug: "alpha", Title: title}}})
			if _, err := te.engine.Import(ctx, te.opts(), pkg); err != nil {
				t.Fatalf("import %s: %v", batch, err)
			}
		}
		importBatch("batch-001", "V1")
		rec1 := te.record("1")
		pkg2 := te.pkg(testPackageSpec{Batch: "batch-002", Demos: []testDemoSpec{{ID: 1, Slug: "alpha", Title: "V2"}}})
		if imp, err := te.engine.Import(ctx, te.opts(), pkg2); err != nil || imp.Counts.Updated != 1 {
			t.Fatalf("import batch-002: err=%v %+v", err, imp)
		}
		rec2 := te.record("1")
		te.editObject(rec2.NewID, func(o *FixtureObject) { o.Title = "HUMAN V3" })
		planRe, err := te.engine.Plan(ctx, te.opts(), pkg2)
		if err != nil || planRe.Counts.Conflict != 1 || planRe.Items[0].Action != PlanConflict || planRe.Items[0].Reason != "manual-modification" {
			t.Fatalf("recheck conflict plan unexpected: err=%v %+v", err, planRe)
		}
		impRe, err := te.engine.Import(ctx, te.opts(), pkg2)
		if err != nil || impRe.Counts.Conflicts != 1 || impRe.Counts.Updated != 0 {
			t.Fatalf("recheck conflict import unexpected: err=%v %+v", err, impRe)
		}
		batch2, err := te.engine.queries().GetMigrationBatch(ctx, store.GetMigrationBatchParams{Env: "pre", Source: "legacy", Batch: "batch-002"})
		if err != nil {
			t.Fatalf("get batch-002: %v", err)
		}
		updRow, err := te.engine.queries().GetMigrationChange(ctx, store.GetMigrationChangeParams{BatchID: batch2.ID, EntityType: FixtureEntityType, OldID: "1", Action: ActionUpdate})
		if err != nil || updRow.Status != ChangeApplied {
			t.Fatalf("applied update row must be preserved on recheck conflict: %+v err=%v", updRow, err)
		}
		var beforeObj FixtureObject
		if err := json.Unmarshal(updRow.TargetBefore, &beforeObj); err != nil || beforeObj.Title != "V1" {
			t.Fatalf("applied update before-image lost: %s err=%v", updRow.TargetBefore, err)
		}
		conflictRow, err := te.engine.queries().GetMigrationChange(ctx, store.GetMigrationChangeParams{BatchID: batch2.ID, EntityType: FixtureEntityType, OldID: "1", Action: ActionConflict})
		if err != nil || conflictRow.Status != ChangeConflict || conflictRow.Reason != "manual-modification" {
			t.Fatalf("recheck conflict row unexpected: %+v err=%v", conflictRow, err)
		}
		rbConflict, err := te.engine.Rollback(ctx, te.rollbackOpts("batch-002"))
		if err != nil || rbConflict.Status != StatusRollbackPartial || rbConflict.Counts.Conflicts != 1 || rbConflict.Counts.Restored != 0 {
			t.Fatalf("rollback must report manual conflict instead of silently skipping: err=%v %+v", err, rbConflict)
		}
		if len(rbConflict.Items) != 1 || rbConflict.Items[0].Status != ChangeConflict || rbConflict.Items[0].Reason != "manual-modification" {
			t.Fatalf("rollback must explicitly report manual-modification item: %+v", rbConflict.Items)
		}
		if obj := te.object(rec2.NewID); obj.Title != "HUMAN V3" {
			t.Fatalf("manual edit must be preserved during conflicted rollback: %+v", obj)
		}
		updAfterConflict, err := te.engine.queries().GetMigrationChange(ctx, store.GetMigrationChangeParams{BatchID: batch2.ID, EntityType: FixtureEntityType, OldID: "1", Action: ActionUpdate})
		if err != nil || updAfterConflict.Status != ChangeApplied || !strings.Contains(string(updAfterConflict.TargetBefore), "V1") {
			t.Fatalf("applied update before-image must survive conflicted rollback: %+v err=%v", updAfterConflict, err)
		}
		te.editObject(rec2.NewID, func(o *FixtureObject) { o.Title = "V2" })
		target, err := te.adapter.Read(ctx, FixtureEntityType, rec2.NewID)
		if err != nil || target.Digest != rec2.TargetDigest {
			t.Fatalf("restored target digest mismatch: %+v %v", target, err)
		}
		rbRestore, err := te.engine.Rollback(ctx, te.rollbackOpts("batch-002"))
		if err != nil || rbRestore.Status != StatusRolledBack || rbRestore.Counts.Restored != 1 || rbRestore.Counts.Conflicts != 0 {
			t.Fatalf("rollback after target restored unexpected: err=%v %+v", err, rbRestore)
		}
		if obj := te.object(rec2.NewID); obj.Title != "V1" || obj.Slug != "alpha" {
			t.Fatalf("rollback must restore original before-image V1: %+v", obj)
		}
		if restored := te.record("1"); restored.Version != rec1.Version || restored.Batch != "batch-001" || restored.ContentDigest != rec1.ContentDigest {
			t.Fatalf("restored mapping unexpected: %+v", restored)
		}
	})
}

func TestSourceTamperDuringCopyIsRejectedAndRetryable(t *testing.T) {
	te := newTestEnv(t)
	ctx := context.Background()
	pkg := te.pkg(testPackageSpec{
		Batch: "batch-001",
		Demos: []testDemoSpec{{ID: 1, Slug: "alpha", Title: "Alpha",
			Files: []testFileSpec{{Path: "files/index.html", Content: "GOOD"}}}},
	})
	entry := pkg.Manifest.Files.Entries[0]
	sourceFile := filepath.Join(pkg.Dir, "files", filepath.FromSlash(entry.Path))
	writeTextFile(t, sourceFile, "EVIL")
	imp, err := te.engine.Import(ctx, te.opts(), pkg)
	if err != nil {
		t.Fatalf("tampered copy import errored: %v", err)
	}
	if imp.Status != StatusPartial || imp.Counts.Failed != 1 || imp.Counts.Created != 0 {
		t.Fatalf("tampered copy import unexpected: %+v", imp)
	}
	badPath := filepath.Join(te.storageRoot, FixtureRootPrefix, "files", sha256String([]byte("GOOD")))
	if _, err := os.Stat(badPath); !os.IsNotExist(err) {
		t.Fatalf("bad shared file must not be left behind: %v", err)
	}
	if _, err := te.engine.queries().GetMigrationRecord(ctx, store.GetMigrationRecordParams{Env: "pre", Source: "legacy", EntityType: FixtureEntityType, OldID: "1"}); err == nil {
		t.Fatal("failed copy must not create mapping record")
	}
	writeTextFile(t, sourceFile, "GOOD")
	imp2, err := te.engine.Import(ctx, te.opts(), pkg)
	if err != nil || imp2.Status != StatusCompleted || imp2.Counts.Created != 1 {
		t.Fatalf("retry after source restored unexpected: err=%v %+v", err, imp2)
	}
	rec := te.record("1")
	if obj := te.object(rec.NewID); obj.Title != "Alpha" || len(obj.Files) != 1 {
		t.Fatalf("recovered object unexpected: %+v", obj)
	}
}
func TestPartialFailureAndInterruptResume(t *testing.T) {
	t.Run("partial create resume without duplicate or interaction double count", func(t *testing.T) {
		te := newTestEnv(t)
		ctx := context.Background()
		pkg := te.pkg(testPackageSpec{
			Batch: "batch-001",
			Demos: []testDemoSpec{
				{ID: 1, Slug: "alpha", Title: "Alpha", ViewCount: 7, DownloadCount: 2},
				{ID: 2, Slug: "beta", Title: "Beta", ViewCount: 4, DownloadCount: 1},
			},
		})
		failOnce := true
		te.hooks = Hooks{FailEntity: func(entityType, oldID, action string) error {
			if failOnce && oldID == "1" && action == ActionCreate {
				failOnce = false
				return errors.New("injected failure after target write")
			}
			return nil
		}}
		te.rebuildEngine()
		imp, err := te.engine.Import(ctx, te.opts(), pkg)
		if err != nil {
			t.Fatalf("Import partial: %v", err)
		}
		if imp.Status != StatusPartial || imp.Counts.Failed != 1 || imp.Counts.Created != 1 {
			t.Fatalf("partial import unexpected: %+v", imp)
		}
		// 目标文件已写入但账本未落：记录不存在，change 为 failed。
		if _, err := te.engine.queries().GetMigrationRecord(ctx, store.GetMigrationRecordParams{Env: "pre", Source: "legacy", EntityType: FixtureEntityType, OldID: "1"}); err == nil {
			t.Fatal("failed create should not record mapping yet")
		}
		ch, err := te.engine.queries().GetMigrationChange(ctx, store.GetMigrationChangeParams{BatchID: 1, EntityType: FixtureEntityType, OldID: "1", Action: ActionCreate})
		if err != nil || ch.Status != ChangeFailed {
			t.Fatalf("change status unexpected: %+v err=%v", ch, err)
		}
		te.hooks = Hooks{}
		te.rebuildEngine()
		plan, err := te.engine.Plan(ctx, te.opts(), pkg)
		if err != nil {
			t.Fatalf("resume Plan: %v", err)
		}
		var item *PlanItem
		for i := range plan.Items {
			if plan.Items[i].OldID == "1" {
				item = &plan.Items[i]
			}
		}
		if item == nil || item.Action != PlanCreate || item.Reason != "resume-existing-target" {
			t.Fatalf("resume plan item unexpected: %+v", item)
		}
		imp2, err := te.engine.Import(ctx, te.opts(), pkg)
		if err != nil {
			t.Fatalf("resume Import: %v", err)
		}
		if imp2.Status != StatusCompleted || imp2.Counts.Created != 1 || imp2.Counts.Unchanged != 1 || imp2.Counts.Failed != 0 {
			t.Fatalf("resume import unexpected: %+v", imp2)
		}
		rec1 := te.record("1")
		if rec1.Version != 1 {
			t.Fatalf("resumed create version expected 1, got %d", rec1.Version)
		}
		obj := te.object(rec1.NewID)
		if obj.Interactions.Views != 7 || obj.Interactions.Downloads != 2 {
			t.Fatalf("resume must not double interactions: %+v", obj.Interactions)
		}
		if te.count("migration_records") != 2 {
			t.Fatalf("must not duplicate records: %d", te.count("migration_records"))
		}
	})
	t.Run("interrupted update resume keeps before-image for rollback", func(t *testing.T) {
		te := newTestEnv(t)
		ctx := context.Background()
		pkg1 := te.pkg(testPackageSpec{
			Batch: "batch-001",
			Demos: []testDemoSpec{{ID: 1, Slug: "alpha", Title: "V1", ViewCount: 3,
				Files: []testFileSpec{{Path: "files/index.html", Content: "FILE_A"}}}},
		})
		if _, err := te.engine.Import(ctx, te.opts(), pkg1); err != nil {
			t.Fatalf("import batch1: %v", err)
		}
		pkg2 := te.pkg(testPackageSpec{
			Batch: "batch-002",
			Demos: []testDemoSpec{{ID: 1, Slug: "alpha", Title: "V2", ViewCount: 8,
				Files: []testFileSpec{{Path: "files/index.html", Content: "FILE_B_LONGER"}}}},
		})
		failOnce := true
		te.hooks = Hooks{AfterTargetWrite: func(entityType, oldID, action string) error {
			if failOnce && oldID == "1" && action == ActionUpdate {
				failOnce = false
				return errors.New("simulated crash after target write")
			}
			return nil
		}}
		te.rebuildEngine()
		imp, err := te.engine.Import(ctx, te.opts(), pkg2)
		if err != nil {
			t.Fatalf("interrupted import: %v", err)
		}
		if imp.Status != StatusPartial || imp.Counts.Failed != 1 {
			t.Fatalf("interrupted result unexpected: %+v", imp)
		}
		recBefore := te.record("1")
		if recBefore.Version != 1 || recBefore.ContentDigest != te.record("1").ContentDigest {
			t.Fatalf("ledger must not advance before finalize: %+v", recBefore)
		}
		// 目标已写入 V2，账本仍是 V1。
		if obj := te.object(recBefore.NewID); obj.Title != "V2" {
			t.Fatalf("target expected V2 after interrupted write, got %q", obj.Title)
		}
		te.hooks = Hooks{}
		te.rebuildEngine()
		plan, err := te.engine.Plan(ctx, te.opts(), pkg2)
		if err != nil {
			t.Fatalf("resume plan: %v", err)
		}
		if len(plan.Items) != 1 || plan.Items[0].Action != PlanUpdate || plan.Items[0].Reason != "resume-existing-target" {
			t.Fatalf("resume plan unexpected: %+v", plan.Items)
		}
		imp2, err := te.engine.Import(ctx, te.opts(), pkg2)
		if err != nil {
			t.Fatalf("resume import: %v", err)
		}
		if imp2.Status != StatusCompleted || imp2.Counts.Updated != 1 || imp2.Counts.Failed != 0 {
			t.Fatalf("resume import unexpected: %+v", imp2)
		}
		recAfter := te.record("1")
		if recAfter.Version != 2 || recAfter.Batch != "batch-002" || recAfter.CreatedByBatch != "batch-001" {
			t.Fatalf("resume record unexpected: %+v", recAfter)
		}
		if obj := te.object(recAfter.NewID); obj.Title != "V2" || obj.Interactions.Views != 8 {
			t.Fatalf("target after resume unexpected: %+v", obj)
		}
		ch, err := te.engine.queries().GetMigrationChange(ctx, store.GetMigrationChangeParams{BatchID: 2, EntityType: FixtureEntityType, OldID: "1", Action: ActionUpdate})
		if err != nil || ch.Status != ChangeApplied {
			t.Fatalf("change after resume: %+v err=%v", ch, err)
		}
		var beforeObj FixtureObject
		if err := json.Unmarshal(ch.TargetBefore, &beforeObj); err != nil || beforeObj.Title != "V1" || beforeObj.Interactions.Views != 3 {
			t.Fatalf("before-image lost across resume: %s err=%v", ch.TargetBefore, err)
		}
		// 回滚 batch-002 应恢复到 V1（复用同一 before-image）。
		if _, err := te.engine.Rollback(ctx, TargetOptions{Env: "pre", TargetID: "pre-test", Source: "legacy", RecoveryPoint: te.recoveryPath, MinFreeMiB: 1, AdapterName: FixtureAdapterName, Batch: "batch-002"}); err != nil {
			t.Fatalf("rollback batch2: %v", err)
		}
		if obj := te.object(recAfter.NewID); obj.Title != "V1" || obj.Interactions.Views != 3 {
			t.Fatalf("rollback after resumed update unexpected: %+v", obj)
		}
		// 回滚后再次导入同一更新批次：旧的 applied 变更不能被误判成已完成，必须重新应用 V2。
		imp3, err := te.engine.Import(ctx, te.opts(), pkg2)
		if err != nil || imp3.Counts.Updated != 1 {
			t.Fatalf("re-import after update rollback: err=%v %+v", err, imp3)
		}
		if obj := te.object(recAfter.NewID); obj.Title != "V2" || obj.Interactions.Views != 8 {
			t.Fatalf("re-import after update rollback target unexpected: %+v", obj)
		}
		if recFinal := te.record("1"); recFinal.Version != 2 || recFinal.Batch != "batch-002" {
			t.Fatalf("re-import after update rollback record unexpected: %+v", recFinal)
		}
	})
}
