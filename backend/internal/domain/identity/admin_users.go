package identity

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

var (
	ErrAdminUserNotFound  = errors.New("identity: 账号不存在")
	ErrAdminUserForbidden = errors.New("identity: 账号操作不允许")
	ErrAdminUserConflict  = errors.New("identity: 账号操作冲突")
)

func (s *Service) SetAdminUserRole(ctx context.Context, actorID, targetID int64, role, reason string) (store.GetAdminUserRow, error) {
	if role == "" || len(role) > 32 || strings.ContainsRune(role, 0) {
		return store.GetAdminUserRow{}, fmt.Errorf("%w: 角色键无效", ErrInvalidInput)
	}
	return s.changeAdminUser(ctx, actorID, targetID, "user.role", reason, func(q *store.Queries, target store.LockAdminUserChangeRow, lastAdmin bool) (string, any, any, error) {
		switch {
		case actorID == targetID:
			return "", nil, nil, fmt.Errorf("%w: 不能修改自己的角色", ErrAdminUserForbidden)
		case target.Status == "deleted":
			return "", nil, nil, fmt.Errorf("%w: 不能修改已注销账号的角色", ErrAdminUserConflict)
		case target.Role == role:
			return "", nil, nil, nil
		case lastAdmin:
			return "", nil, nil, fmt.Errorf("%w: 系统至少需要一个管理员", ErrAdminUserConflict)
		}
		exists, err := q.RoleExists(ctx, role)
		if err != nil {
			return "", nil, nil, fmt.Errorf("identity: 查询角色: %w", err)
		}
		if !exists {
			return "", nil, nil, ErrUnknownRole
		}
		if err := q.SetAccountRole(ctx, store.SetAccountRoleParams{ID: targetID, Role: role}); err != nil {
			return "", nil, nil, fmt.Errorf("identity: 更新账号角色: %w", err)
		}
		return "role_set", map[string]string{"role": target.Role}, map[string]string{"role": role}, nil
	})
}

func (s *Service) SetAdminUserStatus(ctx context.Context, actorID, targetID int64, status, reason string) (store.GetAdminUserRow, error) {
	if status != "active" && status != "suspended" && status != "banned" {
		return store.GetAdminUserRow{}, fmt.Errorf("%w: 目标状态无效", ErrInvalidInput)
	}
	return s.changeAdminUser(ctx, actorID, targetID, "user.status", reason, func(q *store.Queries, target store.LockAdminUserChangeRow, lastAdmin bool) (string, any, any, error) {
		switch {
		case actorID == targetID && status != "active":
			return "", nil, nil, fmt.Errorf("%w: 不能暂停或封禁自己", ErrAdminUserForbidden)
		case target.Role == "admin" && status == "banned":
			return "", nil, nil, fmt.Errorf("%w: 管理员账号不可封禁", ErrAdminUserConflict)
		case target.Status == "pending" || target.Status == "deleted":
			return "", nil, nil, fmt.Errorf("%w: 当前状态不允许管理员变更", ErrAdminUserConflict)
		case target.Status == status:
			return "", nil, nil, nil
		case lastAdmin && status != "active":
			return "", nil, nil, fmt.Errorf("%w: 系统至少需要一个管理员", ErrAdminUserConflict)
		}
		next, previous := nextAdminUserStatus(target.Status, target.PreviousStatus.String, status)
		if err := q.SetAdminUserStatus(ctx, store.SetAdminUserStatusParams{
			ID: targetID, Status: next, PreviousStatus: pgtype.Text{String: previous, Valid: previous != ""},
		}); err != nil {
			return "", nil, nil, fmt.Errorf("identity: 更新账号状态: %w", err)
		}
		return "status_set", accountStatusSnapshot(target.Status, target.PreviousStatus.String), accountStatusSnapshot(next, previous), nil
	})
}

func nextAdminUserStatus(current, previous, requested string) (next, restoreTo string) {
	switch requested {
	case "suspended":
		return "suspended", "active"
	case "banned":
		return "banned", current
	case "active":
		if previous == "suspended" {
			return "suspended", "active"
		}
	}
	return "active", ""
}

func accountStatusSnapshot(status, previous string) map[string]*string {
	snapshot := map[string]*string{"status": &status, "previous_status": nil}
	if previous != "" {
		snapshot["previous_status"] = &previous
	}
	return snapshot
}

type adminUserChange func(*store.Queries, store.LockAdminUserChangeRow, bool) (action string, before, after any, err error)

func (s *Service) changeAdminUser(ctx context.Context, actorID, targetID int64, permission, reason string, change adminUserChange) (store.GetAdminUserRow, error) {
	reason = strings.TrimSpace(reason)
	if reason == "" || utf8.RuneCountInString(reason) > 500 || strings.ContainsRune(reason, 0) {
		return store.GetAdminUserRow{}, fmt.Errorf("%w: 请填写 1–500 字的理由", ErrInvalidInput)
	}

	var result store.GetAdminUserRow
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		q := s.q.WithTx(tx)
		rows, err := q.LockAdminUserChange(ctx, store.LockAdminUserChangeParams{ActorID: actorID, TargetID: targetID})
		if err != nil {
			return fmt.Errorf("identity: 锁定账号: %w", err)
		}
		var actor, target store.LockAdminUserChangeRow
		activeAdmins := 0
		for _, row := range rows {
			if row.Role == "admin" && row.Status == "active" {
				activeAdmins++
			}
			if row.ID == actorID {
				actor = row
			}
			if row.ID == targetID {
				target = row
			}
		}
		if actor.Status != "active" {
			return ErrAdminUserForbidden
		}
		// 等锁期间操作者可能被另一事务改角色，必须按锁定后的角色重新授权。
		permissions, err := q.ListPermissionsByRole(ctx, actor.Role)
		if err != nil {
			return fmt.Errorf("identity: 读取账号权限: %w", err)
		}
		if !slices.Contains(permissions, permission) {
			return ErrAdminUserForbidden
		}
		if target.ID == 0 {
			return ErrAdminUserNotFound
		}
		lastAdmin := activeAdmins == 1 && target.Role == "admin" && target.Status == "active"
		action, before, after, err := change(q, target, lastAdmin)
		if err != nil {
			return err
		}
		if action != "" {
			if err := writeAdminUserAudit(ctx, q, actor, targetID, action, reason, before, after); err != nil {
				return err
			}
		}
		result, err = q.GetAdminUser(ctx, targetID)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrAdminUserNotFound
		}
		if err != nil {
			return fmt.Errorf("identity: 读取变更后的账号: %w", err)
		}
		return nil
	})
	return result, err
}

func writeAdminUserAudit(ctx context.Context, q *store.Queries, actor store.LockAdminUserChangeRow, targetID int64, action, reason string, before, after any) error {
	beforeJSON, err := json.Marshal(before)
	if err != nil {
		return fmt.Errorf("identity: 编码变更前的快照: %w", err)
	}
	afterJSON, err := json.Marshal(after)
	if err != nil {
		return fmt.Errorf("identity: 编码变更后的快照: %w", err)
	}
	if err := q.InsertAuditLog(ctx, store.InsertAuditLogParams{
		ActorID: pgtype.Int8{Int64: actor.ID, Valid: true}, ActorRole: actor.Role,
		Action: action, EntityType: "account", EntityID: targetID,
		Before: beforeJSON, After: afterJSON, Reason: reason,
	}); err != nil {
		return fmt.Errorf("identity: 写入账号审计: %w", err)
	}
	return nil
}
