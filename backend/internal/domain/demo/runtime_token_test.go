package demo

import (
	"errors"
	"strings"
	"testing"
	"time"
)

func TestRuntimeVerify(t *testing.T) {
	runtime, err := NewRuntime(nil, []byte(strings.Repeat("k", 32)))
	if err != nil {
		t.Fatal(err)
	}
	now := time.Unix(1_800_000_000, 0)
	for _, tc := range []struct {
		name   string
		change func(*RuntimeClaims)
		edit   func(string) string
		want   error
	}{
		{name: "valid"},
		{name: "issuer", change: func(c *RuntimeClaims) { c.Issuer = "https://example.org" }, want: ErrRuntimeToken},
		{name: "expired at boundary", change: func(c *RuntimeClaims) { c.ExpiresAt = now.Unix() }, want: ErrRuntimeToken},
		{name: "missing expiry", change: func(c *RuntimeClaims) { c.ExpiresAt = 0 }, want: ErrRuntimeToken},
		{name: "audience", change: func(c *RuntimeClaims) { c.Audience = "demo:another" }, want: ErrRuntimeAudience},
		{name: "scope", change: func(c *RuntimeClaims) { c.Caps = []string{"identity.read.extra"} }, want: ErrRuntimeGrant},
		{name: "no algorithm", edit: func(token string) string {
			return strings.Replace(token, runtimeJWTHeader, "eyJhbGciOiJub25lIn0", 1)
		}, want: ErrRuntimeToken},
		{name: "bad signature", edit: func(token string) string {
			idx := strings.LastIndexByte(token, '.') + 1
			replacement := "A"
			if token[idx] == 'A' {
				replacement = "B"
			}
			return token[:idx] + replacement + token[idx+1:]
		}, want: ErrRuntimeToken},
	} {
		t.Run(tc.name, func(t *testing.T) {
			claims := RuntimeClaims{
				Issuer: runtimeIssuer, Audience: "demo:example", Subject: "example-sub", DemoID: 5,
				Caps: []string{RuntimeIdentityRead}, IssuedAt: now.Unix(), ExpiresAt: now.Add(time.Hour).Unix(),
			}
			if tc.change != nil {
				tc.change(&claims)
			}
			token, err := runtime.sign(claims)
			if err != nil {
				t.Fatal(err)
			}
			if tc.edit != nil {
				token = tc.edit(token)
			}
			got, err := runtime.Verify(token, "example", RuntimeIdentityRead, now)
			if !errors.Is(err, tc.want) {
				t.Fatalf("Verify: got %v, want %v", err, tc.want)
			}
			if tc.want == nil && (got.Subject != claims.Subject || got.DemoID != claims.DemoID) {
				t.Fatalf("错误主体: %+v", got)
			}
		})
	}
}
