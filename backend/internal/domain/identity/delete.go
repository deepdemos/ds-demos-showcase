package identity

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// deleteConfirm 是注销的二次确认词。用字符串而不是 true：注销不可逆，
// 抄一遍这个词能把误触留在最后一步（治理域 §7.5 / 生命周期 §5.1）。
const deleteConfirm = "DELETE"

// DeleteAccount 执行本人注销：一个事务里动 15 张表（accounts / profiles / account_emails /
// credentials / sessions / account_marks / avatars / gc_queue / consents / external_links /
// web_sessions / group_members / users / outbox_events / audit_log），任何一步失败都回滚。
//
// 为什么整件事必须同事务：
//   - 先删邮箱再写 email_hmac 的话，中途失败就留下一个「邮箱没了、指纹也没了」
//     的账号，之后既不能登录也不能验明本人；
//   - outbox 与审计漏写，下游永远收不到 `account.deleted`，而账号已经没了。
//
// 会话只认当前这一条：调用方传进来的 sessionID 查不到有效会话就是 401。
// 账号行用 FOR UPDATE 锁住，避免并发的封禁 / 第二次注销在状态判断后插进来。
func (s *Service) DeleteAccount(ctx context.Context, sessionID, confirm string) error {
	if sessionID == "" {
		return ErrUnauthorized
	}
	if confirm != deleteConfirm {
		return ErrConfirmRequired
	}
	if len(s.emailSecret) == 0 {
		return errors.New("identity: EMAIL_HMAC_SECRET 未配置，无法写注销邮箱指纹")
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("identity: 开注销事务失败: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	q := s.q.WithTx(tx)

	row, err := q.GetAccountForSelfDeletion(ctx, sessionID)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrUnauthorized
	}
	if err != nil {
		return fmt.Errorf("identity: 查注销账号失败: %w", err)
	}
	switch row.Status {
	case "active":
		// 唯一允许进入 deleted 的入口。
	case "banned":
		return ErrAccountBanned
	default:
		// suspended / pending / deleted：治理域 §7.1 只给了 active → deleted
		// 这一条本人路径，其余状态必须走管理员流程。
		return ErrCannotSelfDelete
	}

	emailHMAC := s.emailHMAC(row.Email)
	if emailHMAC == "" {
		return errors.New("identity: 注销账号没有可用邮箱")
	}

	// 同一把锁与注册路径互斥：释放上一个已注销账号留下的同邮箱指纹，
	// 再把自己的指纹写进去。uq_accounts_email_hmac 不允许两行同时持有。
	if err := q.LockEmailHmac(ctx, emailHMAC); err != nil {
		return fmt.Errorf("identity: 锁定邮箱指纹失败: %w", err)
	}
	if err := q.ClearEmailHmac(ctx, emailHMAC); err != nil {
		return fmt.Errorf("identity: 清理旧邮箱指纹失败: %w", err)
	}

	affected, err := q.MarkAccountDeleted(ctx, store.MarkAccountDeletedParams{
		ID:        row.ID,
		EmailHmac: emailHMAC,
	})
	if err != nil {
		return fmt.Errorf("identity: 注销账号失败: %w", err)
	}
	if affected != 1 {
		// 行在 FOR UPDATE 期间被改成非 active（例如管理员封禁）：不能把它洗成 deleted。
		return ErrCannotSelfDelete
	}

	if affected, err := q.AnonymizeDeletedProfile(ctx, row.ID); err != nil {
		return fmt.Errorf("identity: 匿名化档案失败: %w", err)
	} else if affected != 1 {
		return fmt.Errorf("identity: 注销账号缺少档案行")
	}
	if _, err := q.DeleteAccountEmails(ctx, row.ID); err != nil {
		return fmt.Errorf("identity: 删除账号邮箱失败: %w", err)
	}
	if _, err := q.DeleteAccountCredentials(ctx, row.ID); err != nil {
		return fmt.Errorf("identity: 删除账号凭据失败: %w", err)
	}
	if _, err := q.RevokeAccountSessions(ctx, row.ID); err != nil {
		return fmt.Errorf("identity: 吊销账号会话失败: %w", err)
	}
	if _, err := q.DeleteAccountMarks(ctx, row.ID); err != nil {
		return fmt.Errorf("identity: 删除账号头衔失败: %w", err)
	}
	if _, err := q.DeleteAccountAvatar(ctx, row.ID); err != nil {
		return fmt.Errorf("identity: 删除账号头像失败: %w", err)
	}
	if row.AvatarUrl != "" {
		if err := q.EnqueueAvatarGc(ctx, store.EnqueueAvatarGcParams{
			ObjectKey: row.AvatarUrl,
			EntityID:  pgtype.Int8{Int64: row.ID, Valid: true},
		}); err != nil {
			return fmt.Errorf("identity: 头像入队 GC 失败: %w", err)
		}
	}
	if _, err := q.RevokeAccountConsents(ctx, row.ID); err != nil {
		return fmt.Errorf("identity: 撤销账号授权失败: %w", err)
	}
	if _, err := q.ClearExternalLinkEmails(ctx, row.ID); err != nil {
		return fmt.Errorf("identity: 清空下游邮箱快照失败: %w", err)
	}
	if _, err := q.DeleteWebSessions(ctx, row.Sub); err != nil {
		return fmt.Errorf("identity: 删除本站会话失败: %w", err)
	}
	if _, err := q.DeleteGroupMemberships(ctx, row.ID); err != nil {
		return fmt.Errorf("identity: 删除组关系失败: %w", err)
	}
	if affected, err := q.MarkUserDeleted(ctx, row.Sub); err != nil {
		return fmt.Errorf("identity: 同步作品作者投影失败: %w", err)
	} else if affected != 1 {
		return fmt.Errorf("identity: 注销账号缺少 users 投影行")
	}

	if err := q.InsertAccountDeletedOutbox(ctx, store.InsertAccountDeletedOutboxParams{
		AccountID:  row.ID,
		AccountSub: row.Sub,
	}); err != nil {
		return fmt.Errorf("identity: 写注销事件失败: %w", err)
	}
	if err := q.InsertAuditLog(ctx, store.InsertAuditLogParams{
		ActorID:    pgtype.Int8{Int64: row.ID, Valid: true},
		ActorRole:  row.Role,
		Action:     "status_set",
		EntityType: "account",
		EntityID:   row.ID,
		Before:     []byte(`{"status":"active"}`),
		After:      []byte(`{"status":"deleted"}`),
		Reason:     "用户自助注销",
	}); err != nil {
		return fmt.Errorf("identity: 写注销审计失败: %w", err)
	}

	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("identity: 提交注销事务失败: %w", err)
	}
	return nil
}
