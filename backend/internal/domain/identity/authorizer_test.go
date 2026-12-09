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

func (f fakeSessionReader) Me(_ context.Context, sid string) (Account, error) {
	if f.err != nil {
		return Account{}, f.err
	}
	acc, ok := f.accounts[sid]
	if !ok {
		return Account{}, ErrUnauthorized
	}
	return acc, nil
}

type fakePermissionChecker struct {
	allowed map[string]map[string]bool
	err     error
}

func (f fakePermissionChecker) HasPermission(_ context.Context, sub, perm string) (bool, error) {
	if f.err != nil {
		return false, f.err
	}
	return f.allowed[sub][perm], nil
}

func TestAuthorizerRequire(t *testing.T) {
	authz := NewAuthorizer(fakeSessionReader{accounts: map[string]Account{
		"active":    {ID: 4, UserID: 14, Sub: "sub-a", Role: "user", Status: "active"},
		"banned":    {ID: 1, UserID: 11, Sub: "sub-b", Role: "user", Status: "banned"},
		"deleted":   {ID: 2, UserID: 12, Sub: "sub-d", Role: "user", Status: "deleted"},
		"suspended": {ID: 3, UserID: 13, Sub: "sub-s", Role: "user", Status: "suspended"},
		"pending":   {ID: 5, UserID: 15, Sub: "sub-p", Role: "user", Status: "pending"},
		"unknown":   {ID: 6, UserID: 16, Sub: "sub-x", Role: "user", Status: "shadow-banned"},
		"blank":     {ID: 7, UserID: 17, Sub: "sub-0", Role: "user", Status: ""},
	}}, fakePermissionChecker{})

	for _, tc := range []struct {
		name    string
		sid     string
		wantErr error
		want    Actor
	}{
		{"空会话ID", "", ErrUnauthorized, Actor{}},
		{"不存在/过期", "missing", ErrUnauthorized, Actor{}},
		{"活跃放行", "active", nil, Actor{AccountID: 4, UserID: 14, Sub: "sub-a", Role: "user", Status: "active"}},
		{"封禁拒绝", "banned", ErrAccountBanned, Actor{}},
		{"删除拒绝", "deleted", ErrUnauthorized, Actor{}},
		{"暂停放行", "suspended", nil, Actor{AccountID: 3, UserID: 13, Sub: "sub-s", Role: "user", Status: "suspended"}},
		{"未验证拒绝", "pending", ErrUnauthorized, Actor{}},
		{"未知状态拒绝", "unknown", ErrUnauthorized, Actor{}},
		{"空状态拒绝", "blank", ErrUnauthorized, Actor{}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := authz.Require(context.Background(), tc.sid)
			if !errors.Is(err, tc.wantErr) {
				t.Fatalf("err = %v，期望 %v", err, tc.wantErr)
			}
			if tc.wantErr == nil && got != tc.want {
				t.Fatalf("Actor = %+v，期望 %+v", got, tc.want)
			}
		})
	}
}

// 接线缺失必须冒成「配置错误」，不能被空会话 ID 抢先答成 ErrUnauthorized。
// 前者在 HTTP 层是 503（运维要看日志），后者是 401「请先登录」（用户要重登）。
func TestAuthorizerUnwiredSurfacesConfigError(t *testing.T) {
	var nilAuthorizer *Authorizer
	for _, tc := range []struct {
		name string
		a    *Authorizer
	}{
		{"零值指针", nilAuthorizer},
		{"无 SessionReader", NewAuthorizer(nil, fakePermissionChecker{})},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := tc.a.Require(context.Background(), ""); err == nil || errors.Is(err, ErrUnauthorized) {
				t.Fatalf("未接线 Require 空会话 = %v，期望配置错误而不是 ErrUnauthorized", err)
			}
		})
	}
	for _, tc := range []struct {
		name string
		a    *Authorizer
	}{
		{"零值指针", nilAuthorizer},
		{"无 PermissionChecker", NewAuthorizer(fakeSessionReader{}, nil)},
	} {
		t.Run(tc.name+"检查权限", func(t *testing.T) {
			if ok, err := tc.a.Check(context.Background(), "", PermAuditRead); ok || err == nil {
				t.Fatalf("未接线 Check = (%v, %v)，期望配置错误", ok, err)
			}
		})
	}
}

func TestAuthorizerRequirePermissionAndCheck(t *testing.T) {
	sessions := fakeSessionReader{accounts: map[string]Account{
		"admin": {ID: 42, UserID: 108, Sub: "sub-a", Role: "admin", Status: "active"},
		"user":  {ID: 7, UserID: 77, Sub: "sub-u", Role: "user", Status: "active"},
	}}
	perms := fakePermissionChecker{allowed: map[string]map[string]bool{
		"sub-a": {PermAuditRead: true, "demo.review": true},
	}}
	authz := NewAuthorizer(sessions, perms)

	want := Actor{AccountID: 42, UserID: 108, Sub: "sub-a", Role: "admin", Status: "active"}
	if got, err := authz.RequirePermission(context.Background(), "admin", PermAuditRead); err != nil || got != want {
		t.Fatalf("持权限 = (%+v, %v)，期望 (%+v, nil)", got, err, want)
	}
	if _, err := authz.RequirePermission(context.Background(), "user", PermUserRole); !errors.Is(err, ErrForbidden) {
		t.Fatalf("无权限期望 ErrForbidden，实际 %v", err)
	}
	boom := errors.New("db timeout")
	broken := NewAuthorizer(sessions, fakePermissionChecker{err: boom})
	if _, err := broken.RequirePermission(context.Background(), "user", PermUserRole); !errors.Is(err, boom) {
		t.Fatalf("权限查询错误期望原样上抛，实际 %v", err)
	}
	if ok, err := authz.Check(context.Background(), "sub-a", "demo.review"); err != nil || !ok {
		t.Fatalf("Check 持权限 = (%v, %v)", ok, err)
	}
	if ok, err := authz.Check(context.Background(), "sub-u", "demo.review"); err != nil || ok {
		t.Fatalf("Check 无权限 = (%v, %v)", ok, err)
	}
	if ok, err := broken.Check(context.Background(), "sub-a", "demo.review"); ok || !errors.Is(err, boom) {
		t.Fatalf("Check 查询错误 = (%v, %v)", ok, err)
	}
	// 空权限键是调用方写错常量：必须是错误，不能伪装成「没有权限」的 403。
	if ok, err := authz.Check(context.Background(), "sub-a", ""); ok || err == nil {
		t.Fatalf("Check 空权限键 = (%v, %v)，期望错误", ok, err)
	}
	// 匿名调用者没有 sub，合法地没有权限——这不是故障，不该上抛。
	if ok, err := authz.Check(context.Background(), "", "demo.review"); ok || err != nil {
		t.Fatalf("Check 空 sub = (%v, %v)，期望 (false, nil)", ok, err)
	}
	if _, err := authz.RequirePermission(context.Background(), "admin", ""); err == nil || errors.Is(err, ErrForbidden) {
		t.Fatalf("RequirePermission 空权限键 = %v，期望错误而不是 ErrForbidden", err)
	}
}
