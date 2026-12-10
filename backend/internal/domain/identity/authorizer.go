package identity

import (
	"context"
	"errors"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// ErrForbidden 表示调用者已登录但缺少所需权限键（领域层不产生中文文案）。
var ErrForbidden = errors.New("identity: forbidden")

// 身份与治理域权限键（与 db/schema/20-governance.sql 逐字一致）。
const (
	PermUserRead           = "user.read"
	PermUserRole           = "user.role"
	PermUserStatus         = "user.status"
	PermAuditRead          = "audit.read"
	PermSettingWrite       = "setting.write"
	PermClassificationEdit = "classification.edit"
)

// Actor 是已授权调用者的最小身份快照。
type Actor struct {
	AccountID int64
	UserID    int64
	Sub       string
	Role      string
	Status    string
}

// SessionReader 用会话 ID 换回当前账号。
type SessionReader interface {
	Me(ctx context.Context, sessionID string) (Account, error)
}

// PermissionChecker 对给定 sub 检查单个权限键。
type PermissionChecker interface {
	HasPermission(ctx context.Context, sub, permission string) (bool, error)
}

type storePermissionChecker struct{ q *store.Queries }

// NewStorePermissionChecker 将 store.Queries 适配为 PermissionChecker。
func NewStorePermissionChecker(q *store.Queries) PermissionChecker {
	if q == nil {
		return nil
	}
	return storePermissionChecker{q: q}
}

func (c storePermissionChecker) HasPermission(ctx context.Context, sub, permission string) (bool, error) {
	return c.q.HasPermission(ctx, store.HasPermissionParams{Sub: sub, PermissionKey: permission})
}

// Authorizer 收口「谁在调用、此刻能做什么」的领域判定。
//
// 状态口径是**白名单**（fail-closed，#498）：
// active / suspended → 放行；banned → ErrAccountBanned；
// 其余（pending、deleted、未知或空状态）→ ErrUnauthorized。
// 写成白名单而不是「逐个状态拒绝」，是为了让将来新增的状态默认被拒：
// 漏一个 case 的代价从「悄悄放行」变成「悄悄拒绝」，后者至少是安全的。
type Authorizer struct {
	sessions SessionReader
	perms    PermissionChecker
}

func NewAuthorizer(sessions SessionReader, perms PermissionChecker) *Authorizer {
	return &Authorizer{sessions: sessions, perms: perms}
}

// Require 确认会话有效并返回最小 Actor 快照。
//
// 接线检查排在最前：没接 SessionReader 是装配错误，必须原样上抛成 503，
// 不能被下面「空会话 ID」那条抢先答成 401「请先登录」——那会把部署缺陷
// 伪装成用户没登录，运维永远看不到它。
func (a *Authorizer) Require(ctx context.Context, sessionID string) (Actor, error) {
	if a == nil || a.sessions == nil {
		return Actor{}, errors.New("identity: authorizer sessions not configured")
	}
	if sessionID == "" {
		return Actor{}, ErrUnauthorized
	}
	acc, err := a.sessions.Me(ctx, sessionID)
	if err != nil {
		return Actor{}, err
	}
	switch acc.Status {
	case "active", "suspended":
		// 暂停只停新增动作（#498 接口保证），读与登录照常放行。
	case "banned":
		return Actor{}, ErrAccountBanned
	default:
		// pending、deleted 与任何未知/空状态一律当未认证：
		// 白名单之外不放行，新增状态不会因为漏了一个 case 就被放进来。
		return Actor{}, ErrUnauthorized
	}
	return Actor{
		AccountID: acc.ID, UserID: acc.UserID, Sub: acc.Sub, Role: acc.Role, Status: acc.Status,
	}, nil
}

// RequirePermission 确认会话有效且持有指定权限键。
func (a *Authorizer) RequirePermission(ctx context.Context, sessionID, permission string) (Actor, error) {
	actor, err := a.Require(ctx, sessionID)
	if err != nil {
		return Actor{}, err
	}
	allowed, err := a.Check(ctx, actor.Sub, permission)
	if err != nil {
		return Actor{}, err
	}
	if !allowed {
		return Actor{}, ErrForbidden
	}
	return actor, nil
}

// Check 对任意 sub 检查是否持有指定权限键。
//
// 接线检查同样排最前：没接 PermissionChecker 是装配错误（503），
// 不是「这个人没有权限」（403），两者的修复动作完全不同。
func (a *Authorizer) Check(ctx context.Context, sub, permission string) (bool, error) {
	if a == nil || a.perms == nil {
		return false, errors.New("identity: authorizer permissions not configured")
	}
	if permission == "" {
		// 空权限键是调用方写错了常量，不是「没有权限」：
		// 返回 (false, nil) 会让它伪装成一个 403，永远查不出来。
		return false, errors.New("identity: permission key required")
	}
	if sub == "" {
		// 匿名调用者没有 sub，合法地没有任何权限。
		return false, nil
	}
	return a.perms.HasPermission(ctx, sub, permission)
}
