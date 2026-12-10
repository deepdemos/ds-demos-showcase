package demo

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

var (
	ErrRuntimeDemo        = errors.New("demo runtime: 作品不可用")
	ErrRuntimeUnsupported = errors.New("demo runtime: 作品声明了尚未实现的能力")
)

type Runtime struct {
	pool *pgxpool.Pool
	q    *store.Queries
	key  []byte
}

func NewRuntime(pool *pgxpool.Pool, key []byte) (*Runtime, error) {
	if len(key) < 32 {
		return nil, errors.New("作品运行令牌密钥至少需要 32 字节")
	}
	return &Runtime{pool: pool, q: store.New(pool), key: append([]byte(nil), key...)}, nil
}

func (s *Runtime) VisibleDemo(ctx context.Context, slug string) (int64, error) {
	row, err := s.q.GetDemoForPreview(ctx, slug)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, ErrRuntimeDemo
	}
	if err != nil {
		return 0, fmt.Errorf("查找运行时作品: %w", err)
	}
	if !row.HasPublicPreview || row.DeletedAt.Valid || row.ErasedAt.Valid || row.PublishedRevNo <= 0 ||
		row.PublishedDeletedAt.Valid || row.PublishedErasedAt.Valid {
		return 0, ErrRuntimeDemo
	}
	return row.ID, nil
}

func (s *Runtime) Issue(ctx context.Context, slug, sub string, now time.Time) (string, int64, error) {
	id, err := s.VisibleDemo(ctx, slug)
	if err != nil {
		return "", 0, err
	}
	grants, err := s.q.ListDemoRuntimeGrants(ctx, id)
	if err != nil {
		return "", 0, fmt.Errorf("读取运行时能力授予: %w", err)
	}
	claims := RuntimeClaims{
		Issuer: runtimeIssuer, Audience: "demo:" + slug, Subject: sub, DemoID: id,
		IssuedAt: now.Unix(), ExpiresAt: now.Add(runtimeLifetime).Unix(),
		Quota: make(map[string]runtimeQuota),
	}
	for _, grant := range grants {
		if grant.Key != RuntimeIdentityRead {
			return "", 0, ErrRuntimeUnsupported
		}
		if !grant.IsActive || (grant.NeedsReview && !grant.GrantedBy.Valid) {
			continue
		}
		quota, err := parseRuntimeQuota(grant.QuotaDefault)
		if err != nil {
			return "", 0, err
		}
		claims.Caps = append(claims.Caps, grant.Key)
		claims.Quota[grant.Key] = quota
	}
	if len(claims.Caps) == 0 {
		return "", 0, ErrRuntimeGrant
	}
	token, err := s.sign(claims)
	return token, claims.ExpiresAt, err
}

type runtimeQuota struct {
	PerMinute int64 `json:"per_minute,omitempty"`
	PerDay    int64 `json:"per_day,omitempty"`
}

func parseRuntimeQuota(raw []byte) (runtimeQuota, error) {
	var limits map[string]int64
	if err := json.Unmarshal(raw, &limits); err != nil {
		return runtimeQuota{}, fmt.Errorf("读取运行时配额: %w", err)
	}
	if limits == nil {
		return runtimeQuota{}, errors.New("运行时配额必须为对象")
	}
	var quota runtimeQuota
	for key, value := range limits {
		if value <= 0 {
			return runtimeQuota{}, fmt.Errorf("运行时配额 %s 必须为正整数", key)
		}
		switch key {
		case "per_minute":
			quota.PerMinute = value
		case "per_day":
			quota.PerDay = value
		default:
			return runtimeQuota{}, fmt.Errorf("identity.read 不支持配额 %s", key)
		}
	}
	return quota, nil
}

type RuntimeQuotaExceeded struct {
	Kind  string
	Limit int64
	End   time.Time
}

func (e *RuntimeQuotaExceeded) Error() string { return "demo runtime: 超出调用配额" }

func (s *Runtime) Consume(ctx context.Context, claims RuntimeClaims, capability string, now time.Time) error {
	quota := claims.Quota[capability]
	if quota == (runtimeQuota{}) {
		return nil
	}
	// 分钟和日配额共用事务：日配额拒绝时也要撤回本次分钟计数。
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("开启配额事务: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	q := s.q.WithTx(tx)
	for _, window := range []struct {
		kind string
		size time.Duration
		max  int64
	}{
		{"minute", time.Minute, quota.PerMinute},
		{"day", 24 * time.Hour, quota.PerDay},
	} {
		if window.max == 0 {
			continue
		}
		start := now.UTC().Truncate(window.size)
		_, err := q.ConsumeDemoRuntimeUsage(ctx, store.ConsumeDemoRuntimeUsageParams{
			DemoID: claims.DemoID, Capability: capability, WindowKind: window.kind,
			WindowStart: pgtype.Timestamptz{Time: start, Valid: true}, QuotaLimit: window.max,
		})
		if errors.Is(err, pgx.ErrNoRows) {
			return &RuntimeQuotaExceeded{Kind: window.kind, Limit: window.max, End: start.Add(window.size)}
		}
		if err != nil {
			return fmt.Errorf("扣减运行时配额: %w", err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("提交配额事务: %w", err)
	}
	return nil
}

const (
	RuntimeIdentityRead = "identity.read"
	runtimeIssuer       = "https://id.deepdemos.top"
	runtimeLifetime     = time.Hour
	runtimeJWTHeader    = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9" // {"alg":"HS256","typ":"JWT"}
)

var (
	ErrRuntimeToken    = errors.New("demo runtime: 令牌无效")
	ErrRuntimeAudience = errors.New("demo runtime: 令牌不属于该作品")
	ErrRuntimeGrant    = errors.New("demo runtime: 能力未授予")
)

type RuntimeClaims struct {
	Issuer    string                  `json:"iss"`
	Audience  string                  `json:"aud"`
	Subject   string                  `json:"sub"`
	DemoID    int64                   `json:"demo_id"`
	Caps      []string                `json:"caps"`
	Quota     map[string]runtimeQuota `json:"quota"`
	IssuedAt  int64                   `json:"iat"`
	ExpiresAt int64                   `json:"exp"`
}

func (s *Runtime) sign(claims RuntimeClaims) (string, error) {
	payload, err := json.Marshal(claims)
	if err != nil {
		return "", err
	}
	input := runtimeJWTHeader + "." + base64.RawURLEncoding.EncodeToString(payload)
	return input + "." + base64.RawURLEncoding.EncodeToString(s.signature(input)), nil
}

func (s *Runtime) signature(input string) []byte {
	mac := hmac.New(sha256.New, s.key)
	_, _ = mac.Write([]byte(input))
	return mac.Sum(nil)
}

func (s *Runtime) Verify(token, slug, capability string, now time.Time) (RuntimeClaims, error) {
	header, rest, ok := strings.Cut(token, ".")
	payload, signature, hasSignature := strings.Cut(rest, ".")
	if len(token) > 4096 || !ok || !hasSignature || header != runtimeJWTHeader {
		return RuntimeClaims{}, ErrRuntimeToken
	}
	encoding := base64.RawURLEncoding.Strict()
	mac, err := encoding.DecodeString(signature)
	if err != nil || !hmac.Equal(mac, s.signature(header+"."+payload)) {
		return RuntimeClaims{}, ErrRuntimeToken
	}
	data, err := encoding.DecodeString(payload)
	if err != nil {
		return RuntimeClaims{}, ErrRuntimeToken
	}
	var claims RuntimeClaims
	if err := json.Unmarshal(data, &claims); err != nil ||
		claims.Issuer != runtimeIssuer || claims.ExpiresAt <= now.Unix() ||
		claims.Subject == "" || claims.DemoID <= 0 {
		return RuntimeClaims{}, ErrRuntimeToken
	}
	if claims.Audience != "demo:"+slug {
		return RuntimeClaims{}, ErrRuntimeAudience
	}
	if !slices.Contains(claims.Caps, capability) {
		return RuntimeClaims{}, ErrRuntimeGrant
	}
	return claims, nil
}
