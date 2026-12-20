package identity

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

func trialTestTag() string {
	return fmt.Sprintf("%08x", uint32(time.Now().UnixNano()))
}

func cleanupTrialAuthor(t *testing.T, pool *pgxpool.Pool, sub string) {
	t.Helper()
	ctx := context.Background()
	for _, q := range []string{
		`DELETE FROM demos WHERE author_id = (SELECT id FROM users WHERE sub = $1)`,
		`DELETE FROM trial_authors WHERE account_id IN (SELECT id FROM accounts WHERE sub = $1)`,
		`DELETE FROM web_sessions WHERE account_sub = $1`,
		`DELETE FROM users WHERE sub = $1`,
		`DELETE FROM accounts WHERE sub = $1`,
	} {
		if _, err := pool.Exec(ctx, q, sub); err != nil {
			t.Fatalf("清理试迁作者 %s 失败（%s）: %v", sub, q, err)
		}
	}
}

func trialDisplayName(count string) string {
	return "试迁昵称" + count
}

func TestIntegrationTrialAuthorImportConflictAndRollback(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	svc := NewTrialAuthorService(pool)
	q := store.New(pool)
	tag := trialTestTag()
	scope := TrialAuthorScope{
		Env:    "pre-" + tag,
		Source: "legacy-" + tag,
		Batch:  "batch-" + tag,
	}
	u1, u2, u4 := "t844a"+tag, "t844b"+tag, "t844d"+tag
	old1, old2, old3, old4 := "old1-"+tag, "old2-"+tag, "old3-"+tag, "old4-"+tag
	longSource := "legacy_author_long_" + tag
	longUsername, ok := NormalizeTrialAuthorUsername(longSource)
	if !ok {
		t.Fatalf("测试夹具超长用户名应可归一: %q", longSource)
	}
	subs := []string{
		TrialAuthorSub(scope.Env, scope.Source, old1),
		TrialAuthorSub(scope.Env, scope.Source, old2),
		TrialAuthorSub(scope.Env, scope.Source, old3),
		TrialAuthorSub(scope.Env, scope.Source, old4),
	}
	t.Cleanup(func() {
		for _, sub := range subs {
			cleanupTrialAuthor(t, pool, sub)
		}
	})

	first, err := svc.Import(ctx, scope, []TrialAuthorInput{
		{OldID: old1, Username: u1, DisplayName: trialDisplayName("一")},
		{OldID: old2, Username: u2, DisplayName: trialDisplayName("一")},
		{OldID: old3, Username: longSource, DisplayName: trialDisplayName("三")},
	})
	if err != nil {
		t.Fatalf("首次导入试迁作者失败: %v", err)
	}
	if first.Status != TrialAuthorImportCompleted || first.Counts.Created != 3 || first.Counts.Unchanged != 0 || len(first.Conflicts) != 0 {
		t.Fatalf("首次导入结果不对: %+v", first)
	}
	rec1, err := q.GetTrialAuthorBySourceOldID(ctx, store.GetTrialAuthorBySourceOldIDParams{Env: scope.Env, Source: scope.Source, OldID: old1})
	if err != nil {
		t.Fatalf("读取试迁作者 old1 失败: %v", err)
	}
	rec2, err := q.GetTrialAuthorBySourceOldID(ctx, store.GetTrialAuthorBySourceOldIDParams{Env: scope.Env, Source: scope.Source, OldID: old2})
	if err != nil {
		t.Fatalf("读取试迁作者 old2 失败: %v", err)
	}
	rec3, err := q.GetTrialAuthorBySourceOldID(ctx, store.GetTrialAuthorBySourceOldIDParams{Env: scope.Env, Source: scope.Source, OldID: old3})
	if err != nil {
		t.Fatalf("读取试迁作者 old3 失败: %v", err)
	}
	if rec1.Sub != subs[0] || len(rec1.Sub) != 26 || rec1.Username != u1 || rec1.ProfileUsername != u1 ||
		rec1.DisplayName != trialDisplayName("一") || rec1.Status != "active" || rec1.Role != "user" ||
		rec1.Sub != rec1.UserSub || rec1.CredentialCount+rec1.EmailCount+rec1.SessionCount+rec1.WebSessionCount != 0 {
		t.Fatalf("试迁作者 old1 目标状态不对: %+v", rec1)
	}
	if rec3.Username != longUsername || rec3.ProfileUsername != longUsername {
		t.Fatalf("超长旧用户名应落为稳定 slug %q，实际 username=%q profile=%q", longUsername, rec3.Username, rec3.ProfileUsername)
	}
	if rec1.UserID == rec2.UserID || rec1.AccountID == rec2.AccountID {
		t.Fatalf("同一公开昵称的不同旧作者不能合并成同一身份: rec1=%+v rec2=%+v", rec1, rec2)
	}

	again, err := svc.Import(ctx, scope, []TrialAuthorInput{
		{OldID: old1, Username: u1, DisplayName: trialDisplayName("一")},
		{OldID: old2, Username: u2, DisplayName: trialDisplayName("一")},
		{OldID: old3, Username: longSource, DisplayName: trialDisplayName("三")},
	})
	if err != nil {
		t.Fatalf("重复导入试迁作者失败: %v", err)
	}
	if again.Counts.Created != 0 || again.Counts.Unchanged != 3 || again.Status != TrialAuthorImportCompleted {
		t.Fatalf("重复导入应为幂等 unchanged: %+v", again)
	}
	var trialCount int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM trial_authors WHERE env = $1 AND source = $2`, scope.Env, scope.Source).Scan(&trialCount); err != nil || trialCount != 3 {
		t.Fatalf("重复导入后试迁记录数 = %d（err=%v），想要 3", trialCount, err)
	}

	updated, err := svc.Import(ctx, scope, []TrialAuthorInput{
		{OldID: old1, Username: u1, DisplayName: trialDisplayName("新")},
	})
	if err != nil {
		t.Fatalf("更新公开昵称失败: %v", err)
	}
	if updated.Counts.Updated != 1 || updated.Items[0].Status != TrialAuthorStatusUpdated {
		t.Fatalf("公开昵称变化应为 updated: %+v", updated)
	}
	rec1, _ = q.GetTrialAuthorBySourceOldID(ctx, store.GetTrialAuthorBySourceOldIDParams{Env: scope.Env, Source: scope.Source, OldID: old1})
	if rec1.ProfileDisplayName != trialDisplayName("新") || rec1.DisplayName != trialDisplayName("新") {
		t.Fatalf("更新后昵称不一致: %+v", rec1)
	}

	// 预发布已有真实账号：同名冲突不覆盖，冲突清单脱敏。
	realSvc := testService(t, pool)
	realEmail, realUsername := mkUser(t, realSvc, "844"+tag)
	conflict, err := svc.Import(ctx, scope, []TrialAuthorInput{
		{OldID: "conflict-" + tag, Username: realUsername, DisplayName: "冲突昵称"},
	})
	if err != nil {
		t.Fatalf("导入冲突作者失败: %v", err)
	}
	if conflict.Status != TrialAuthorImportPartial || conflict.Counts.Conflicts != 1 || len(conflict.Conflicts) != 1 ||
		conflict.Conflicts[0].Reason != "username-taken" || conflict.Conflicts[0].OldID != "conflict-"+tag {
		t.Fatalf("真实账号同名冲突报告不对: %+v", conflict)
	}
	conflictRaw, _ := json.Marshal(conflict)
	if strings.Contains(string(conflictRaw), realEmail) || strings.Contains(string(conflictRaw), "@") {
		t.Fatalf("冲突报告泄露邮箱: %s", conflictRaw)
	}
	realAcc, err := realSvc.q.GetLoginByEmail(ctx, realEmail)
	if err != nil || realAcc.Status != "active" || realAcc.Username != realUsername {
		t.Fatalf("冲突后真实账号被改动: %+v err=%v", realAcc, err)
	}

	// 同公开昵称、不同用户名：不按昵称自动认领或合并到已有账号。
	realProfile, err := q.GetProfileAccountByUsername(ctx, realUsername)
	if err != nil {
		t.Fatalf("读真实账号资料失败: %v", err)
	}
	if _, err := pool.Exec(ctx, `UPDATE profiles SET display_name = $1 WHERE account_id = $2`, trialDisplayName("四"), realProfile.AccountID); err != nil {
		t.Fatalf("造同昵称真实账号失败: %v", err)
	}
	byNickname, err := svc.Import(ctx, scope, []TrialAuthorInput{
		{OldID: old4, Username: u4, DisplayName: trialDisplayName("四")},
	})
	if err != nil {
		t.Fatalf("导入同昵称作者失败: %v", err)
	}
	if byNickname.Counts.Created != 1 {
		t.Fatalf("同昵称不同用户名应新建试迁作者，不应合并: %+v", byNickname)
	}
	rec4, err := q.GetTrialAuthorBySourceOldID(ctx, store.GetTrialAuthorBySourceOldIDParams{Env: scope.Env, Source: scope.Source, OldID: old4})
	if err != nil {
		t.Fatalf("读取 old4 失败: %v", err)
	}
	if rec4.AccountID == realProfile.AccountID || rec4.Sub == realProfile.Sub || rec4.Username == realUsername {
		t.Fatalf("old4 不应被认领为既有真实账号: rec4=%+v real=%+v", rec4, realProfile)
	}

	// 不同旧 ID 撞同一试迁用户名：不覆盖已有试迁作者。
	dup, err := svc.Import(ctx, scope, []TrialAuthorInput{
		{OldID: "dup-" + tag, Username: u1, DisplayName: "重复用户名"},
	})
	if err != nil {
		t.Fatalf("导入同名试迁作者失败: %v", err)
	}
	if dup.Counts.Conflicts != 1 || dup.Conflicts[0].Reason != "username-taken" {
		t.Fatalf("试迁用户名冲突不对: %+v", dup)
	}

	// 目标被人工修改：报告冲突且不覆盖。
	if _, err := pool.Exec(ctx, `UPDATE profiles SET display_name = '手动改' WHERE account_id = $1`, rec2.AccountID); err != nil {
		t.Fatalf("模拟人工修改失败: %v", err)
	}
	modified, err := svc.Import(ctx, scope, []TrialAuthorInput{
		{OldID: old2, Username: u2, DisplayName: trialDisplayName("一")},
	})
	if err != nil {
		t.Fatalf("导入被修改目标失败: %v", err)
	}
	if modified.Counts.Conflicts != 1 || modified.Conflicts[0].Reason != "trial-target-modified" {
		t.Fatalf("人工修改目标应冲突而非覆盖: %+v", modified)
	}

	// 归属解析：匿名/未映射/已映射按旧 ID，不按昵称/嘉宾名认领。
	anon, err := svc.ResolveDemoAuthor(ctx, scope.Env, scope.Source, "", u1)
	if err != nil || !anon.Anonymous || anon.GuestName != u1 || anon.AuthorUserID != nil || anon.Reason != "anonymous" {
		t.Fatalf("匿名作品归属不对: %+v err=%v", anon, err)
	}
	mapped, err := svc.ResolveDemoAuthor(ctx, scope.Env, scope.Source, old1, "")
	if err != nil || mapped.Anonymous || mapped.AuthorUserID == nil || *mapped.AuthorUserID != rec1.UserID {
		t.Fatalf("已映射试迁作者归属不对: %+v err=%v", mapped, err)
	}
	unmapped, err := svc.ResolveDemoAuthor(ctx, scope.Env, scope.Source, "missing-"+tag, u1)
	if err != nil || !unmapped.Anonymous || unmapped.AuthorUserID != nil || unmapped.Reason != "unresolved-author" {
		t.Fatalf("未映射来源作者不应按 guest_name 认领: %+v err=%v", unmapped, err)
	}

	// 被作品引用时回滚跳过并保持可公开访问。
	demoSlug := "it-844-" + tag
	if _, err := pool.Exec(ctx, `INSERT INTO demos (slug, title, author_id) VALUES ($1, $2, $3)`, demoSlug, "试迁作品", rec1.UserID); err != nil {
		t.Fatalf("造试迁作者作品失败: %v", err)
	}
	rbRef, err := svc.Rollback(ctx, TrialAuthorRollbackRequest{Env: scope.Env, Source: scope.Source, OldIDs: []string{old1}})
	if err != nil || rbRef.Status != "rollback_partial" || rbRef.Counts.Skipped != 1 || rbRef.Items[0].Reason != "referenced-by-demos" {
		t.Fatalf("被作品引用的回滚应跳过: %+v err=%v", rbRef, err)
	}
	if profile, err := q.GetPublicProfileByUsername(ctx, u1); err != nil || profile.Username != u1 {
		t.Fatalf("被引用回滚后作者页应保持可见: prof=%+v err=%v", profile, err)
	}

	// 被人工修改的目标回滚跳过。
	rbMod, err := svc.Rollback(ctx, TrialAuthorRollbackRequest{Env: scope.Env, Source: scope.Source, OldIDs: []string{old2}})
	if err != nil || rbMod.Status != "rollback_partial" || rbMod.Items[0].Reason != "protected-modified" {
		t.Fatalf("被人工修改目标回滚应跳过: %+v err=%v", rbMod, err)
	}

	// 未引用且健康的试迁作者：回滚隐藏作者页，再导入恢复；重复回滚幂等报告。
	rb4, err := svc.Rollback(ctx, TrialAuthorRollbackRequest{Env: scope.Env, Source: scope.Source, OldIDs: []string{old4}})
	if err != nil || rb4.Status != "rolled_back" || rb4.Counts.RolledBack != 1 || rb4.Items[0].Status != TrialAuthorStatusRolledBack {
		t.Fatalf("old4 回滚失败: %+v err=%v", rb4, err)
	}
	if _, err := q.GetPublicProfileByUsername(ctx, u4); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("回滚后试迁作者应不可公开访问，err=%v", err)
	}
	rolled, err := q.GetTrialAuthorBySourceOldID(ctx, store.GetTrialAuthorBySourceOldIDParams{Env: scope.Env, Source: scope.Source, OldID: old4})
	if err != nil || rolled.State != TrialAuthorStateRolledBack || rolled.Status != "suspended" || rolled.PreviousStatus.String != "active" {
		t.Fatalf("回滚后账号状态不对: %+v err=%v", rolled, err)
	}
	inactive, _ := svc.ResolveDemoAuthor(ctx, scope.Env, scope.Source, old4, "")
	if !inactive.Anonymous || inactive.AuthorUserID != nil || inactive.Reason != "inactive-author" {
		t.Fatalf("回滚后作者归属应转匿名: %+v", inactive)
	}
	if againRB, err := svc.Rollback(ctx, TrialAuthorRollbackRequest{Env: scope.Env, Source: scope.Source, OldIDs: []string{old4}}); err != nil ||
		againRB.Status != "rollback_partial" || againRB.Items[0].Reason != "already-rolled-back" {
		t.Fatalf("重复回滚应幂等跳过: %+v err=%v", againRB, err)
	}
	restored, err := svc.Import(ctx, scope, []TrialAuthorInput{
		{OldID: old4, Username: u4, DisplayName: trialDisplayName("四")},
	})
	if err != nil || restored.Counts.Restored != 1 || restored.Items[0].Status != TrialAuthorStatusRestored {
		t.Fatalf("回滚后重导应恢复试迁身份: %+v err=%v", restored, err)
	}
	rec4After, _ := q.GetTrialAuthorBySourceOldID(ctx, store.GetTrialAuthorBySourceOldIDParams{Env: scope.Env, Source: scope.Source, OldID: old4})
	if rec4After.Status != "active" || rec4After.PreviousStatus.Valid || rec4After.State != TrialAuthorStateActive {
		t.Fatalf("重导恢复后状态不对: %+v", rec4After)
	}
	if profile, err := q.GetPublicProfileByUsername(ctx, u4); err != nil || profile.Username != u4 {
		t.Fatalf("重导恢复后作者页应重新可见: prof=%+v err=%v", profile, err)
	}

	missingRB, err := svc.Rollback(ctx, TrialAuthorRollbackRequest{Env: scope.Env, Source: scope.Source, OldIDs: []string{"missing-" + tag}})
	if err != nil || missingRB.Status != "rollback_partial" || missingRB.Items[0].Reason != "not-found" {
		t.Fatalf("不存在的旧 ID 回滚应报告 not-found: %+v err=%v", missingRB, err)
	}

	// 按批次回滚：old3/old4 可回滚，old1/old2 跳过，因此是部分回滚。
	batchRB, err := svc.Rollback(ctx, TrialAuthorRollbackRequest{Env: scope.Env, Source: scope.Source, Batch: scope.Batch})
	if err != nil || batchRB.Status != "rollback_partial" || batchRB.Counts.RolledBack != 2 || batchRB.Counts.Skipped != 2 {
		t.Fatalf("按批次回滚计数不对: %+v err=%v", batchRB, err)
	}
}

func TestIntegrationTrialAuthorCannotLoginResetOrInheritPermissions(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	svc := NewTrialAuthorService(pool)
	tag := trialTestTag()
	scope := TrialAuthorScope{Env: "pre-" + tag, Source: "legacy-" + tag, Batch: "batch-" + tag}
	username, oldID := "t844g"+tag, "guard-"+tag
	sub := TrialAuthorSub(scope.Env, scope.Source, oldID)
	t.Cleanup(func() { cleanupTrialAuthor(t, pool, sub) })

	res, err := svc.Import(ctx, scope, []TrialAuthorInput{{OldID: oldID, Username: username, DisplayName: "不可登录作者"}})
	if err != nil || res.Counts.Created != 1 {
		t.Fatalf("建试迁作者失败: %+v err=%v", res, err)
	}
	q := store.New(pool)
	rec, err := q.GetTrialAuthorBySourceOldID(ctx, store.GetTrialAuthorBySourceOldIDParams{Env: scope.Env, Source: scope.Source, OldID: oldID})
	if err != nil {
		t.Fatalf("读试迁作者失败: %v", err)
	}

	// 故意伪造凭据/邮箱/会话与提权，验证兜底查询仍一律拒绝（不只依赖“没写凭据”）。
	hash, err := HashPassword("trial-password-123")
	if err != nil {
		t.Fatalf("生成测试密码哈希失败: %v", err)
	}
	email := "it-trial-" + tag + "@example.com"
	sessionID := "it-trial-session-" + tag
	if _, err := pool.Exec(ctx, `INSERT INTO credentials (account_id, kind, identifier, secret_hash) VALUES ($1, 'password', '', $2)`, rec.AccountID, hash); err != nil {
		t.Fatalf("伪造凭据失败: %v", err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO account_emails (account_id, email, is_primary, verified_at) VALUES ($1, $2, true, now())`, rec.AccountID, email); err != nil {
		t.Fatalf("伪造邮箱失败: %v", err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO web_sessions (id, account_sub, username, display_name, role, status, verified_at) VALUES ($1, $2, $3, '不可登录作者', 'admin', 'active', now())`, sessionID, sub, username); err != nil {
		t.Fatalf("伪造会话失败: %v", err)
	}
	if _, err := pool.Exec(ctx, `UPDATE accounts SET role = 'admin' WHERE id = $1`, rec.AccountID); err != nil {
		t.Fatalf("伪造角色失败: %v", err)
	}
	idSvc := testService(t, pool)

	if _, _, err := idSvc.Login(ctx, LoginInput{Identifier: username, Password: "trial-password-123", IP: "198.51.100.11"}); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("试迁身份即使有伪造凭据也不能登录，err=%v", err)
	}
	if _, err := idSvc.Me(ctx, sessionID); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("试迁身份伪造会话必须失效，err=%v", err)
	}
	authz := NewAuthorizer(idSvc, NewStorePermissionChecker(q))
	if _, err := authz.Require(ctx, sessionID); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("试迁身份伪造会话不得通过鉴权，err=%v", err)
	}
	if ok, err := NewStorePermissionChecker(q).HasPermission(ctx, sub, "audit.read"); err != nil || ok {
		t.Fatalf("试迁身份即使被改成 admin 也不能继承权限: ok=%v err=%v", ok, err)
	}
	if reset, err := idSvc.RequestPasswordResetCode(ctx, email, "198.51.100.12"); err != nil || reset.To != "" {
		t.Fatalf("试迁身份不得收到重置密码邮件: delivery=%+v err=%v", reset, err)
	}
	if verify, err := idSvc.RequestEmailVerification(ctx, email, "198.51.100.13"); err != nil || verify.To != "" {
		t.Fatalf("试迁身份不得收到验证邮件: delivery=%+v err=%v", verify, err)
	}
	if code, err := idSvc.RequestEmailCode(ctx, username, "198.51.100.14"); err != nil || code.To != "" {
		t.Fatalf("试迁身份不得收到登录验证码邮件: delivery=%+v err=%v", code, err)
	}
}
