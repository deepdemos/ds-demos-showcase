package identity

import (
	"context"
	"crypto/sha256"
	"encoding/base32"
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// 试迁作者（#844）：试迁身份只承载公开作者页与作品归属，不承载登录能力。
//
// 试迁作者落在 accounts（active + role=user）+ users 投影 + profiles，作者页因此无需改动；
// 关键约束是**不创建任何 credentials / account_emails / sessions / verification_codes**，
// 并由 trial_authors 表登记护栏，登录/找回/验证/会话/权限查询显式排除试迁账号。
const (
	TrialAuthorStateActive     = "active"
	TrialAuthorStateRolledBack = "rolled_back"

	TrialAuthorImportCompleted = "completed"
	TrialAuthorImportPartial   = "partial"

	TrialAuthorStatusCreated    = "created"
	TrialAuthorStatusUpdated    = "updated"
	TrialAuthorStatusRestored   = "restored"
	TrialAuthorStatusUnchanged  = "unchanged"
	TrialAuthorStatusConflict   = "conflict"
	TrialAuthorStatusRolledBack = "rolled_back"
	TrialAuthorStatusSkipped    = "skipped"
)

// ErrTrialAuthorBatchNotFound 表示按批次回滚时没有任何试迁作者记录命中该批次。
var ErrTrialAuthorBatchNotFound = errors.New("identity: 试迁作者批次不存在")

// TrialAuthorScope 是试迁作者映射的环境/来源/批次边界。
type TrialAuthorScope struct {
	Env    string `json:"env"`
	Source string `json:"source"`
	Batch  string `json:"batch,omitempty"`
}

// TrialAuthorInput 只接受 #841 导出允许的公开字段（users.id / username / display_name）。
// 不接收邮箱、密码哈希、bio、头像、IP 或会话；私人资料在这一层没有入口。
type TrialAuthorInput struct {
	OldID       string `json:"oldId"`
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
}

// TrialAuthorConflict 是脱敏冲突清单的一项：只有来源旧 ID、候选公开用户名与原因，
// 不含账号内部 ID、邮箱、密码、会话或 IP。
type TrialAuthorConflict struct {
	OldID    string `json:"oldId"`
	Username string `json:"username"`
	Reason   string `json:"reason"`
}

// TrialAuthorItem 是逐项导入/回滚结果（同样不含私人资料）。
type TrialAuthorItem struct {
	OldID       string `json:"oldId"`
	Username    string `json:"username"`
	DisplayName string `json:"displayName,omitempty"`
	Status      string `json:"status"`
	Reason      string `json:"reason,omitempty"`
}

// TrialAuthorImportCounts 汇总一次导入的处理结果。
type TrialAuthorImportCounts struct {
	Created   int `json:"created"`
	Updated   int `json:"updated"`
	Restored  int `json:"restored"`
	Unchanged int `json:"unchanged"`
	Conflicts int `json:"conflicts"`
}

// TrialAuthorImportResult 是幂等导入报告；冲突时不覆盖既有账号，只写入 Conflicts。
type TrialAuthorImportResult struct {
	Status    string                  `json:"status"`
	Env       string                  `json:"env"`
	Source    string                  `json:"source"`
	Batch     string                  `json:"batch,omitempty"`
	Counts    TrialAuthorImportCounts `json:"counts"`
	Items     []TrialAuthorItem       `json:"items"`
	Conflicts []TrialAuthorConflict   `json:"conflicts"`
}

// TrialAuthorRollbackRequest 指定要回滚的试迁作者：按批次或按来源旧 ID 列表，二选一。
type TrialAuthorRollbackRequest struct {
	Env    string   `json:"env"`
	Source string   `json:"source"`
	Batch  string   `json:"batch,omitempty"`
	OldIDs []string `json:"oldIds,omitempty"`
}

// TrialAuthorRollbackCounts 汇总回滚结果；任何跳过都使状态成为 rollback_partial。
type TrialAuthorRollbackCounts struct {
	RolledBack int `json:"rolledBack"`
	Skipped    int `json:"skipped"`
}

// TrialAuthorRollbackResult 是回滚报告。
type TrialAuthorRollbackResult struct {
	Status string                    `json:"status"`
	Env    string                    `json:"env"`
	Source string                    `json:"source"`
	Batch  string                    `json:"batch,omitempty"`
	Counts TrialAuthorRollbackCounts `json:"counts"`
	Items  []TrialAuthorItem         `json:"items"`
}

// DemoAuthorResolution 是 #845 作品适配器写入 demos 前应使用的作者归属结果。
// 匿名作品保留 guest_name 且 author_id 保持 NULL；不会按昵称/同名/邮箱自动认领。
type DemoAuthorResolution struct {
	SourceAuthorID string `json:"sourceAuthorId,omitempty"`
	AuthorUserID   *int64 `json:"authorUserId,omitempty"`
	GuestName      string `json:"guestName,omitempty"`
	Anonymous      bool   `json:"anonymous"`
	Reason         string `json:"reason"`
}

// TrialAuthorService 负责试迁作者身份的幂等导入、冲突报告、回滚与匿名归属解析。
// 它不写 audit_log、不发邮件、不创建会话/凭据/邮箱；正式迁移的持久化映射仍由
// #842 账本 migration_records 维护，本服务只登记试迁身份护栏与公开资料。
type TrialAuthorService struct {
	pool *pgxpool.Pool
	q    *store.Queries
}

// NewTrialAuthorService 装配试迁作者服务。pool 为 nil 时查询会失败而不是 panic。
func NewTrialAuthorService(pool *pgxpool.Pool) *TrialAuthorService {
	s := &TrialAuthorService{pool: pool}
	if pool != nil {
		s.q = store.New(pool)
	}
	return s
}

var (
	trialAuthorUsernamePattern  = regexp.MustCompile(`^[A-Za-z0-9_-]{3,20}$`)
	legacyAuthorUsernamePattern = regexp.MustCompile(`^[A-Za-z0-9_]{3,32}$`)
	trialAuthorSubEncoding      = base32.StdEncoding.WithPadding(base32.NoPadding)
)

// TrialAuthorSub 生成试迁作者的确定性对外标识：同一 env/source/旧 ID 重跑得到同一个
// 26 字符 base32(128 bit) sub，不等于旧 ID，也不泄露旧站主键；不同环境/来源隔离。
func TrialAuthorSub(env, source, oldID string) string {
	sum := sha256.Sum256([]byte("legacy-trial-author\x00" + env + "\x00" + source + "\x00" + oldID))
	return trialAuthorSubEncoding.EncodeToString(sum[:16])
}

// NormalizeTrialAuthorUsername 把旧站用户名映射成新版 profiles.username 可用的 slug。
// 合法旧名原样保留；超过 20 字符的旧名（旧栈允许到 32）截前 11 位加 8 位哈希后缀，
// 保证同一旧名映射稳定且不超长。其它非法形态返回 false，由导入报告为冲突。
func NormalizeTrialAuthorUsername(raw string) (string, bool) {
	username := strings.TrimSpace(raw)
	if trialAuthorUsernamePattern.MatchString(username) {
		return username, true
	}
	if !legacyAuthorUsernamePattern.MatchString(username) {
		return "", false
	}
	sum := sha256.Sum256([]byte("legacy-trial-author-username\x00" + strings.ToLower(username)))
	suffix := hex.EncodeToString(sum[:])[:8]
	prefix := username
	if len(prefix) > 11 {
		prefix = prefix[:11]
	}
	slug := prefix + "-" + suffix
	return slug, trialAuthorUsernamePattern.MatchString(slug)
}

func normalizeTrialAuthorDisplayName(raw string) (string, bool) {
	if !utf8.ValidString(raw) || strings.ContainsRune(raw, 0) {
		return "", false
	}
	if utf8.RuneCountInString(raw) > 50 {
		return "", false
	}
	return raw, true
}

func normalizeTrialAuthorScope(env, source, batch string) (string, string, string, error) {
	env = strings.TrimSpace(env)
	source = strings.TrimSpace(source)
	batch = strings.TrimSpace(batch)
	if env == "" || len(env) > 32 {
		return "", "", "", fmt.Errorf("%w: 试迁作者需要 1–32 字符的 env", ErrInvalidInput)
	}
	if source == "" || len(source) > 64 {
		return "", "", "", fmt.Errorf("%w: 试迁作者需要 1–64 字符的 source", ErrInvalidInput)
	}
	if len(batch) > 128 || strings.ContainsRune(batch, 0) {
		return "", "", "", fmt.Errorf("%w: 试迁作者批次名非法", ErrInvalidInput)
	}
	return env, source, batch, nil
}

// trialAuthorRecord 统一 sqlc 两种行类型（单条/批次）里与试迁身份判定相关的字段。
type trialAuthorRecord struct {
	ID                 int64
	AccountID          int64
	UserID             int64
	OldID              string
	Username           string
	DisplayName        string
	State              string
	Status             string
	Role               string
	PreviousStatus     pgtype.Text
	ClosedAt           pgtype.Timestamptz
	Sub                string
	ProfileUsername    string
	ProfileDisplayName string
	UserSub            string
	CredentialCount    int64
	EmailCount         int64
	SessionCount       int64
	WebSessionCount    int64
	DemoCount          int64
}

func trialAuthorRecordFromSingle(r store.GetTrialAuthorBySourceOldIDForUpdateRow) trialAuthorRecord {
	return trialAuthorRecord{
		ID: r.ID, AccountID: r.AccountID, UserID: r.UserID, OldID: r.OldID,
		Username: r.Username, DisplayName: r.DisplayName, State: r.State,
		Status: r.Status, Role: r.Role, PreviousStatus: r.PreviousStatus, ClosedAt: r.ClosedAt,
		Sub: r.Sub, ProfileUsername: r.ProfileUsername, ProfileDisplayName: r.ProfileDisplayName,
		UserSub: r.UserSub, CredentialCount: r.CredentialCount, EmailCount: r.EmailCount,
		SessionCount: r.SessionCount, WebSessionCount: r.WebSessionCount, DemoCount: r.DemoCount,
	}
}

func trialAuthorRecordFromBatch(r store.ListTrialAuthorsByBatchForUpdateRow) trialAuthorRecord {
	return trialAuthorRecord{
		ID: r.ID, AccountID: r.AccountID, UserID: r.UserID, OldID: r.OldID,
		Username: r.Username, DisplayName: r.DisplayName, State: r.State,
		Status: r.Status, Role: r.Role, PreviousStatus: r.PreviousStatus, ClosedAt: r.ClosedAt,
		Sub: r.Sub, ProfileUsername: r.ProfileUsername, ProfileDisplayName: r.ProfileDisplayName,
		UserSub: r.UserSub, CredentialCount: r.CredentialCount, EmailCount: r.EmailCount,
		SessionCount: r.SessionCount, WebSessionCount: r.WebSessionCount, DemoCount: r.DemoCount,
	}
}

func conflictItem(item TrialAuthorItem, reason string) TrialAuthorItem {
	item.Status = TrialAuthorStatusConflict
	item.Reason = reason
	return item
}

func skippedItem(item TrialAuthorItem, reason string) TrialAuthorItem {
	item.Status = TrialAuthorStatusSkipped
	item.Reason = reason
	return item
}

func trialAuthorWriteConflictReason(err error) (string, bool) {
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) || pgErr.Code != "23505" {
		return "", false
	}
	switch pgErr.ConstraintName {
	case "uq_profiles_username", "uq_trial_authors_username_lower":
		return "username-taken", true
	case "uq_trial_authors_source_old":
		return "source-old-id-conflict", true
	case "accounts_sub_key", "uq_accounts_sub":
		return "sub-conflict", true
	case "uq_trial_authors_account", "uq_trial_authors_user":
		return "trial-author-account-conflict", true
	default:
		return "", false
	}
}

func trialAuthorHealthyActive(rec trialAuthorRecord) bool {
	return rec.State == TrialAuthorStateActive &&
		rec.Status == "active" && rec.Role == "user" &&
		!rec.PreviousStatus.Valid && !rec.ClosedAt.Valid &&
		rec.ProfileUsername == rec.Username && rec.ProfileDisplayName == rec.DisplayName &&
		rec.Sub == rec.UserSub &&
		rec.CredentialCount == 0 && rec.EmailCount == 0 &&
		rec.SessionCount == 0 && rec.WebSessionCount == 0
}

func trialAuthorHealthyRolledBack(rec trialAuthorRecord) bool {
	return rec.State == TrialAuthorStateRolledBack &&
		rec.Status == "suspended" && rec.Role == "user" &&
		rec.PreviousStatus.Valid && rec.PreviousStatus.String == "active" &&
		!rec.ClosedAt.Valid &&
		rec.ProfileUsername == rec.Username && rec.ProfileDisplayName == rec.DisplayName &&
		rec.Sub == rec.UserSub &&
		rec.CredentialCount == 0 && rec.EmailCount == 0 &&
		rec.SessionCount == 0 && rec.WebSessionCount == 0
}

// Import 幂等导入一批试迁作者：同一 (env, source, oldId) 重跑不新建账号；公开昵称变了
// 就更新；预发布已有账号/用户名冲突或目标被人工修改时只进脱敏冲突清单，不覆盖。
func (s *TrialAuthorService) Import(ctx context.Context, scope TrialAuthorScope, authors []TrialAuthorInput) (TrialAuthorImportResult, error) {
	env, source, batch, err := normalizeTrialAuthorScope(scope.Env, scope.Source, scope.Batch)
	if err != nil {
		return TrialAuthorImportResult{}, err
	}
	res := TrialAuthorImportResult{
		Status:    TrialAuthorImportCompleted,
		Env:       env,
		Source:    source,
		Batch:     batch,
		Items:     []TrialAuthorItem{},
		Conflicts: []TrialAuthorConflict{},
	}
	if s.pool == nil || s.q == nil {
		return res, errors.New("identity: 试迁作者服务未配置数据库")
	}
	for _, input := range authors {
		item, ierr := s.importOne(ctx, env, source, batch, input)
		if ierr != nil {
			return res, ierr
		}
		res.Items = append(res.Items, item)
		switch item.Status {
		case TrialAuthorStatusCreated:
			res.Counts.Created++
		case TrialAuthorStatusUpdated:
			res.Counts.Updated++
		case TrialAuthorStatusRestored:
			res.Counts.Restored++
		case TrialAuthorStatusUnchanged:
			res.Counts.Unchanged++
		case TrialAuthorStatusConflict:
			res.Counts.Conflicts++
			res.Conflicts = append(res.Conflicts, TrialAuthorConflict{
				OldID: item.OldID, Username: item.Username, Reason: item.Reason,
			})
		}
	}
	if res.Counts.Conflicts > 0 {
		res.Status = TrialAuthorImportPartial
	}
	return res, nil
}

func (s *TrialAuthorService) importOne(ctx context.Context, env, source, batch string, input TrialAuthorInput) (TrialAuthorItem, error) {
	oldID := strings.TrimSpace(input.OldID)
	item := TrialAuthorItem{OldID: oldID, Username: strings.TrimSpace(input.Username), DisplayName: input.DisplayName}
	if oldID == "" || len(oldID) > 256 || strings.ContainsRune(oldID, 0) {
		return conflictItem(item, "invalid-old-id"), nil
	}
	username, ok := NormalizeTrialAuthorUsername(input.Username)
	if !ok {
		return conflictItem(item, "invalid-username"), nil
	}
	displayName, ok := normalizeTrialAuthorDisplayName(input.DisplayName)
	if !ok {
		return conflictItem(item, "invalid-display-name"), nil
	}
	item.Username, item.DisplayName = username, displayName

	var result TrialAuthorItem
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		q := s.q.WithTx(tx)
		rec, err := q.GetTrialAuthorBySourceOldIDForUpdate(ctx, store.GetTrialAuthorBySourceOldIDForUpdateParams{
			Env: env, Source: source, OldID: oldID,
		})
		switch {
		case err == nil:
			result, err = applyExistingTrialAuthor(ctx, q, trialAuthorRecordFromSingle(rec), batch, item)
			return err
		case !errors.Is(err, pgx.ErrNoRows):
			return err
		}

		// 新来源对象：先查同名账号（无论真实账号还是其它来源的试迁作者），绝不覆盖。
		if _, err := q.GetProfileAccountByUsername(ctx, username); err == nil {
			result = conflictItem(item, "username-taken")
			return nil
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}

		sub := TrialAuthorSub(env, source, oldID)
		acct, err := q.CreateTrialAuthorAccount(ctx, sub)
		if err != nil {
			return err
		}
		user, err := q.CreateUser(ctx, sub)
		if err != nil {
			return err
		}
		if err := q.CreateProfile(ctx, store.CreateProfileParams{
			AccountID: acct.ID, Username: username, DisplayName: displayName,
		}); err != nil {
			return err
		}
		if _, err := q.CreateTrialAuthorRow(ctx, store.CreateTrialAuthorRowParams{
			Env: env, Source: source, OldID: oldID, Batch: batch,
			AccountID: acct.ID, UserID: user.ID, Username: username, DisplayName: displayName,
		}); err != nil {
			return err
		}
		result = item
		result.Status = TrialAuthorStatusCreated
		return nil
	})
	if err != nil {
		if reason, ok := trialAuthorWriteConflictReason(err); ok {
			return conflictItem(item, reason), nil
		}
		return item, fmt.Errorf("identity: 导入试迁作者失败: %w", err)
	}
	return result, nil
}

func applyExistingTrialAuthor(ctx context.Context, q *store.Queries, rec trialAuthorRecord, batch string, item TrialAuthorItem) (TrialAuthorItem, error) {
	if item.Username != rec.Username {
		return conflictItem(item, "username-changed"), nil
	}
	switch rec.State {
	case TrialAuthorStateActive:
		if !trialAuthorHealthyActive(rec) {
			return conflictItem(item, "trial-target-modified"), nil
		}
		if item.DisplayName == rec.DisplayName {
			item.Status = TrialAuthorStatusUnchanged
			return item, nil
		}
		if err := q.UpdateTrialAuthorProfile(ctx, store.UpdateTrialAuthorProfileParams{
			DisplayName: item.DisplayName, AccountID: rec.AccountID,
		}); err != nil {
			return item, err
		}
		if err := q.UpdateTrialAuthorImported(ctx, store.UpdateTrialAuthorImportedParams{
			DisplayName: item.DisplayName, Batch: batch, ID: rec.ID,
		}); err != nil {
			return item, err
		}
		item.Status = TrialAuthorStatusUpdated
		return item, nil
	case TrialAuthorStateRolledBack:
		if !trialAuthorHealthyRolledBack(rec) {
			return conflictItem(item, "trial-target-modified"), nil
		}
		rows, err := q.ReactivateTrialAuthorAccount(ctx, rec.AccountID)
		if err != nil {
			return item, err
		}
		if rows != 1 {
			return conflictItem(item, "trial-target-modified"), nil
		}
		if item.DisplayName != rec.DisplayName {
			if err := q.UpdateTrialAuthorProfile(ctx, store.UpdateTrialAuthorProfileParams{
				DisplayName: item.DisplayName, AccountID: rec.AccountID,
			}); err != nil {
				return item, err
			}
		}
		rows, err = q.MarkTrialAuthorActive(ctx, store.MarkTrialAuthorActiveParams{
			DisplayName: item.DisplayName, Batch: batch, ID: rec.ID,
		})
		if err != nil {
			return item, err
		}
		if rows != 1 {
			return item, fmt.Errorf("identity: 恢复试迁作者状态失败")
		}
		item.Status = TrialAuthorStatusRestored
		return item, nil
	default:
		return conflictItem(item, "trial-target-modified"), nil
	}
}
