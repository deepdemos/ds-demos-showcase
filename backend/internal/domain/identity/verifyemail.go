package identity

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/kernel/verification"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// 邮箱验证：把 `accounts.status` 从 `pending` 推到 `active`，并给主邮箱盖上
// `verified_at`。
//
// # 为什么必须有这一步
//
// 没有它时「邮箱」只是一个用户随手敲进去的字符串：抢注别人的邮箱会让真正的主人在
// 注册时撞唯一索引，而更要命的是**找回密码**——重置码寄往一个不属于注册者的地址，
// 他永远收不到，账号变砖且没有人知道原因。
//
// # 为什么不在这里发信
//
// 域层不认识 SMTP（也不该认识）。`RequestEmailVerification` 只把验证码准备好，投递由
// 传输层做——与 `RequestEmailCode` 同一个形状。

// ErrVerifyCodeInvalid 是「验证码不对或已过期」。
//
// 与 ErrResetCodeInvalid 分开：这两条码的用途不同，报成同一句会让用户拿着验证邮件里的
// 码去重置密码，或者反过来。
var ErrVerifyCodeInvalid = errors.New("identity: 验证码不对或已过期")

// ErrSessionConflict 是「验证请求带 autoLogin，但当前浏览器已有其他账号的有效会话」。
// 返回它之前不消费验证码、不修改账号状态，用户退出原账号后可以拿同一个码重试；
// 该判定先于目标账号状态分流，其他邮箱无论是否存在/已验证都得到同一个 409。
var ErrSessionConflict = errors.New("identity: 当前已登录其他账号，请先退出后再验证")

// RequestEmailVerification 为某个账号准备一封「验证你的邮箱」的验证码。
//
// 传的是邮箱而不是账号 ID：验证页只知道用户填了什么邮箱，不知道 ID；
// 而且「这个邮箱有没有账号」本身不该由验证页的行为暴露出来。
//
// 账号不存在、已注销、或邮箱本来就验证过时，**照样走一遍生成与频率限制**，
// 但返回的 To 为空、调用方不发信。这样「204 / 429」与账号状态无关。
func (s *Service) RequestEmailVerification(ctx context.Context, email, ip string) (EmailCodeDelivery, error) {
	email = strings.TrimSpace(email)
	if err := validateEmail(email); err != nil {
		return EmailCodeDelivery{}, err
	}

	ipHash := s.hashIP(ip)
	if err := s.checkEmailCodeQuota(ctx, ipHash); err != nil {
		return EmailCodeDelivery{}, err
	}

	row, found, err := s.findForVerification(ctx, email)
	if err != nil {
		return EmailCodeDelivery{}, err
	}

	var accountID int64
	if found && row.Status != "deleted" && !row.VerifiedAt.Valid {
		accountID = row.ID
	}

	code, err := s.verification.Issue(ctx, verification.PurposeVerifyEmail, email, accountID)
	if err != nil {
		if errors.Is(err, verification.ErrRateLimited) {
			return EmailCodeDelivery{}, &RateLimitError{RetryAfter: verification.CodeTTL}
		}
		return EmailCodeDelivery{}, err
	}

	// 与发登录码共用一个 IP 配额：换个邮箱就是新额度的话，1000 个邮箱等于没有上限。
	s.recordEmailCodeSend(ctx, ipHash, s.verification.IdentifierHash(verification.PurposeVerifyEmail, email))

	if accountID == 0 {
		return EmailCodeDelivery{Code: code}, nil
	}
	return EmailCodeDelivery{Code: code, To: row.Email, Username: row.DisplayName}, nil
}

// VerifyEmail 消费验证码，把账号从 `pending` 转 `active`。
//
// 这是不带会话的独立验证入口（旧客户端与内部调用沿用）：成功后不发会话，
// 需要登录时走 Login。浏览器首次注册的连续流程用 VerifyEmailAndLogin。
func (s *Service) VerifyEmail(ctx context.Context, email, code string) error {
	_, _, err := s.verifyEmail(ctx, email, code, false, "")
	return err
}

// VerifyEmailAndLogin 在首次邮箱验证真正完成 `pending → active` 激活时，
// 在同一个事务里为该账号创建会话并返回 `(账号, 会话 ID)`；否则会话 ID 为空。
//
// # 为什么只认「本次真正激活」
//
// 已存在幂等分支：已经验证过的账号再提交会直接返回成功、不消费码。若在它之后也发会话，
// 任何人拿已注册邮箱加任意错误验证码都能登进别人的账号。所以只有本次消费了有效验证码
// 且 ActivatePendingAccount 真的改了行（pending → active）才建会话；已验证、重放、
// banned / suspended 等非 pending 状态一律返回空会话 ID，由传输层回 204。
//
// # 已有其他账号会话
//
// 请求携带的会话 cookie 若属于另一个仍然有效的账号，返回 ErrSessionConflict，
// 且发生在按目标账号状态分流、消费验证码与开事务之前——其他邮箱（含不存在、已注销、
// 已验证）统一 409，不泄露目标邮箱是否注册过，也不消费码、不激活账号、不覆盖已有会话。
// 只有目标邮箱就属于当前会话账号自身时继续正常验证流程。
//
// # 一个事务
//
// `verified_at`、`status` 与会话行必须一起改：只改一部分会留下「已验证却没会话」
// 或「账号还能进但邮箱没验证」的半状态。验证码消费保留在事务外（与 ResetPassword
// 同口径），保证错码计数和一次性占用不会被回滚掉。
func (s *Service) VerifyEmailAndLogin(ctx context.Context, email, code, currentSessionID string) (Account, string, error) {
	return s.verifyEmail(ctx, email, code, true, currentSessionID)
}

func (s *Service) verifyEmail(ctx context.Context, email, code string, autoLogin bool, currentSessionID string) (Account, string, error) {
	email = strings.TrimSpace(email)
	if err := validateEmail(email); err != nil {
		return Account{}, "", err
	}
	code = strings.TrimSpace(code)
	if code == "" {
		return Account{}, "", fmt.Errorf("%w: 请填写验证码", ErrInvalidInput)
	}

	row, found, err := s.findForVerification(ctx, email)
	if err != nil {
		return Account{}, "", err
	}

	// 会话冲突必须在按目标账号状态分流之前判定：否则有效会话持有者可以用 204 / 409 / 401
	// 区分已验证 / 已注册待验证 / 不存在或已注销，变成一个免费的邮箱状态探测器。
	// 其他账号（含不存在、已注销、已验证）统一回 409；目标就是当前会话账号自身时继续验证。
	if autoLogin && currentSessionID != "" {
		ownerSub, valid, err := s.sessionOwnerSub(ctx, currentSessionID)
		if err != nil {
			return Account{}, "", err
		}
		if valid && (!found || row.Sub != ownerSub) {
			return Account{}, "", ErrSessionConflict
		}
	}

	if !found || row.Status == "deleted" {
		// 账号不存在与验证码错给同一个答案：区分了就能拿验证页探「这个邮箱注册过没有」。
		return Account{}, "", ErrVerifyCodeInvalid
	}
	if row.VerifiedAt.Valid {
		// 幂等：已验证账号不消费码、不新建会话（重复提交/重放不会变成登录凭据）。
		return Account{}, "", nil
	}

	if err := s.verification.Consume(ctx, verification.PurposeVerifyEmail, email, code); err != nil {
		if errors.Is(err, verification.ErrNotFound) ||
			errors.Is(err, verification.ErrMismatch) ||
			errors.Is(err, verification.ErrTooManyAttempts) {
			return Account{}, "", ErrVerifyCodeInvalid
		}
		return Account{}, "", err
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return Account{}, "", fmt.Errorf("identity: 开事务失败: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	q := s.q.WithTx(tx)
	if err := q.MarkEmailVerified(ctx, store.MarkEmailVerifiedParams{
		AccountID: row.ID,
		Email:     row.Email,
	}); err != nil {
		return Account{}, "", fmt.Errorf("identity: 标记邮箱已验证失败: %w", err)
	}
	activated, err := q.ActivatePendingAccount(ctx, row.ID)
	if err != nil {
		return Account{}, "", fmt.Errorf("identity: 启用账号失败: %w", err)
	}

	sessionID := ""
	if autoLogin && activated > 0 {
		sessionID, err = newSessionID()
		if err != nil {
			return Account{}, "", err
		}
		if err := q.CreateWebSession(ctx, store.CreateWebSessionParams{
			ID:          sessionID,
			AccountSub:  row.Sub,
			Username:    row.Username,
			DisplayName: row.DisplayName,
			Role:        row.Role,
			Status:      "active",
		}); err != nil {
			return Account{}, "", fmt.Errorf("identity: 建会话失败: %w", err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return Account{}, "", fmt.Errorf("identity: 提交邮箱验证失败: %w", err)
	}
	if sessionID == "" {
		return Account{}, "", nil
	}

	// 用与 /me 相同的查询回读刚建的会话，避免这里手拼的 Me 字段与登录响应漂移。
	account, err := s.Me(ctx, sessionID)
	if err != nil {
		return Account{}, "", fmt.Errorf("identity: 读取新会话失败: %w", err)
	}
	return account, sessionID, nil
}

// sessionOwnerSub 判断请求携带的会话是否属于一个仍然可用的账号。
// 不存在 / 过期 / 已吊销 / 已注销或已封禁的会话都视为「没有有效会话」，不构成冲突。
func (s *Service) sessionOwnerSub(ctx context.Context, sessionID string) (string, bool, error) {
	row, err := s.q.GetMeBySession(ctx, sessionID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, fmt.Errorf("identity: 查当前会话失败: %w", err)
	}
	if row.Status == "banned" {
		return "", false, nil
	}
	return row.Sub, true, nil
}

// findForVerification 按邮箱取账号。
//
// 这里**不过滤 status**：`suspended` / `banned` 的账号也要能被找到，
// 否则它们会一直留在 `pending` 里（或者更糟：验证按钮点了没反应）。
// 允不允许登录是登录那一层的事，这里只负责「证明邮箱归属」。
func (s *Service) findForVerification(ctx context.Context, email string) (store.GetAccountForVerificationRow, bool, error) {
	row, err := s.q.GetAccountForVerification(ctx, email)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return store.GetAccountForVerificationRow{}, false, nil
		}
		return store.GetAccountForVerificationRow{}, false, fmt.Errorf("identity: 查账号失败: %w", err)
	}
	return row, true, nil
}
