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
// 状态口径：banned → ErrAccountBanned；deleted → ErrUnauthorized；suspended → 放行。
type Authorizer struct {
	sessions SessionReader
	perms    PermissionChecker
}

func NewAuthorizer(sessions SessionReader, perms PermissionChecker) *Authorizer {
	return &Authorizer{sessions: sessions, perms: perms}
}

// Require 确认会话有效并返回最小 Actor 快照。
func (a *Authorizer) Require(ctx context.Context, sessionID string) (Actor, error) {
	if sessionID == "" {
		return Actor{}, ErrUnauthorized
	}
	if a == nil || a.sessions == nil {
		return Actor{}, errors.New("identity: authorizer sessions not configured")
	}
	acc, err := a.sessions.Me(ctx, sessionID)
	if err != nil {
		return Actor{}, err
	}
	switch acc.Status {
	case "banned":
		return Actor{}, ErrAccountBanned
	case "deleted":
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
func (a *Authorizer) Check(ctx context.Context, sub, permission string) (bool, error) {
	if sub == "" || permission == "" {
		return false, nil
	}
	if a == nil || a.perms == nil {
		return false, errors.New("identity: authorizer permissions not configured")
	}
	return a.perms.HasPermission(ctx, sub, permission)
}
