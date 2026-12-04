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
		"banned":    {ID: 1, UserID: 11, Sub: "sub-b", Role: "user", Status: "banned"},
		"deleted":   {ID: 2, UserID: 12, Sub: "sub-d", Role: "user", Status: "deleted"},
		"suspended": {ID: 3, UserID: 13, Sub: "sub-s", Role: "user", Status: "suspended"},
	}}, fakePermissionChecker{})

	for _, tc := range []struct {
		name    string
		sid     string
		wantErr error
		want    Actor
	}{
		{"空会话ID", "", ErrUnauthorized, Actor{}},
		{"不存在/过期", "missing", ErrUnauthorized, Actor{}},
		{"封禁拒绝", "banned", ErrAccountBanned, Actor{}},
		{"删除拒绝", "deleted", ErrUnauthorized, Actor{}},
		{"暂停放行", "suspended", nil, Actor{AccountID: 3, UserID: 13, Sub: "sub-s", Role: "user", Status: "suspended"}},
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
}
