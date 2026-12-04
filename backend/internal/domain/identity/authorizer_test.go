package identity

import (
	"context"
	"errors"
	"testing"
)

type fakeSessionReader struct {
	accounts map[string]Account
	err      error
}

func (f fakeSessionReader) Me(_ context.Context, sessionID string) (Account, error) {
	if f.err != nil {
		return Account{}, f.err
	}
	acc, ok := f.accounts[sessionID]
	if !ok {
		return Account{}, ErrUnauthorized
	}
	return acc, nil
}

type fakePermissionChecker struct {
	allowed map[string]map[string]bool
	err     error
}

func (f fakePermissionChecker) HasPermission(_ context.Context, sub, permission string) (bool, error) {
	if f.err != nil {
		return false, f.err
	}
	return f.allowed[sub][permission], nil
}

func TestAuthorizerRequireEmptySessionID(t *testing.T) {
	authz := NewAuthorizer(fakeSessionReader{}, fakePermissionChecker{})
	if _, err := authz.Require(context.Background(), ""); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("空会话 ID 期望 ErrUnauthorized，实际 %v", err)
	}
}

func TestAuthorizerRequireMissingOrExpiredSession(t *testing.T) {
	authz := NewAuthorizer(fakeSessionReader{
		accounts: map[string]Account{},
	}, fakePermissionChecker{})
	if _, err := authz.Require(context.Background(), "expired-session"); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("不存在/过期会话期望 ErrUnauthorized，实际 %v", err)
	}
}

func TestAuthorizerRequireStatusPolicy(t *testing.T) {
	sessions := fakeSessionReader{
		accounts: map[string]Account{
			"sid-banned": {
				ID: 1, UserID: 11, Sub: "sub-banned", Role: "user", Status: "banned",
			},
			"sid-deleted": {
				ID: 2, UserID: 12, Sub: "sub-deleted", Role: "user", Status: "deleted",
			},
			"sid-suspended": {
				ID: 3, UserID: 13, Sub: "sub-suspended", Role: "user", Status: "suspended",
			},
		},
	}
	authz := NewAuthorizer(sessions, fakePermissionChecker{})

	if _, err := authz.Require(context.Background(), "sid-banned"); !errors.Is(err, ErrAccountBanned) {
		t.Fatalf("封禁账号期望 ErrAccountBanned，实际 %v", err)
	}
	if _, err := authz.Require(context.Background(), "sid-deleted"); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("已删除账号期望 ErrUnauthorized，实际 %v", err)
	}
	actor, err := authz.Require(context.Background(), "sid-suspended")
	if err != nil {
		t.Fatalf("暂停账号期望放行，实际错误 %v", err)
	}
	if actor.AccountID != 3 || actor.UserID != 13 || actor.Sub != "sub-suspended" || actor.Role != "user" || actor.Status != "suspended" {
		t.Fatalf("暂停账号 Actor 字段不一致: %+v", actor)
	}
}

func TestAuthorizerRequirePermissionAllowed(t *testing.T) {
	authz := NewAuthorizer(
		fakeSessionReader{
			accounts: map[string]Account{
				"sid-admin": {
					ID: 42, UserID: 108, Sub: "sub-admin", Role: "admin", Status: "active",
				},
			},
		},
		fakePermissionChecker{
			allowed: map[string]map[string]bool{
				"sub-admin": {PermAuditRead: true},
			},
		},
	)

	actor, err := authz.RequirePermission(context.Background(), "sid-admin", PermAuditRead)
	if err != nil {
		t.Fatalf("持权限期望放行，实际 %v", err)
	}
	want := Actor{
		AccountID: 42,
		UserID:    108,
		Sub:       "sub-admin",
		Role:      "admin",
		Status:    "active",
	}
	if actor != want {
		t.Fatalf("Actor = %+v，期望 %+v", actor, want)
	}
}

func TestAuthorizerRequirePermissionDeniedAndCheckerError(t *testing.T) {
	sessions := fakeSessionReader{
		accounts: map[string]Account{
			"sid-user": {
				ID: 7, UserID: 77, Sub: "sub-user", Role: "user", Status: "active",
			},
		},
	}

	denied := NewAuthorizer(sessions, fakePermissionChecker{
		allowed: map[string]map[string]bool{},
	})
	if _, err := denied.RequirePermission(context.Background(), "sid-user", PermUserRole); !errors.Is(err, ErrForbidden) {
		t.Fatalf("无权限期望 ErrForbidden，实际 %v", err)
	}

	boom := errors.New("db timeout")
	broken := NewAuthorizer(sessions, fakePermissionChecker{err: boom})
	if _, err := broken.RequirePermission(context.Background(), "sid-user", PermUserRole); !errors.Is(err, boom) {
		t.Fatalf("权限查询错误期望原样上抛，实际 %v", err)
	}
}

func TestAuthorizerCheck(t *testing.T) {
	boom := errors.New("query failed")
	okAuthz := NewAuthorizer(nil, fakePermissionChecker{
		allowed: map[string]map[string]bool{
			"sub-mod": {"demo.review": true},
		},
	})

	if ok, err := okAuthz.Check(context.Background(), "sub-mod", "demo.review"); err != nil || !ok {
		t.Fatalf("Check 持权限 = (%v, %v)，期望 (true, nil)", ok, err)
	}
	if ok, err := okAuthz.Check(context.Background(), "sub-mod", "demo.publish"); err != nil || ok {
		t.Fatalf("Check 无权限 = (%v, %v)，期望 (false, nil)", ok, err)
	}
	if ok, err := okAuthz.Check(context.Background(), "", "demo.review"); err != nil || ok {
		t.Fatalf("Check 空 sub = (%v, %v)，期望 (false, nil)", ok, err)
	}

	errAuthz := NewAuthorizer(nil, fakePermissionChecker{err: boom})
	if ok, err := errAuthz.Check(context.Background(), "sub-mod", "demo.review"); ok || !errors.Is(err, boom) {
		t.Fatalf("Check 查询错误 = (%v, %v)，期望 (false, %v)", ok, err, boom)
	}
}
