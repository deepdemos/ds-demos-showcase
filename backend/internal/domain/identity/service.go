package identity

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"strconv"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/kernel/verification"
	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

type Service struct {
	pool         *pgxpool.Pool
	q            *store.Queries
	ipSecret     []byte
	verification *verification.Service
}

// New 组装身份域。ipSecret 用于把客户端 IP 变成不可逆的 ip_hash——
// 明文 IP 不落库（身份域 §11.3 / §6）。
//
// verification 是 kernel 里的通用验证码机制，第②层限流要用它。
func New(pool *pgxpool.Pool, ipSecret []byte, verif *verification.Service) *Service {
	return &Service{pool: pool, q: store.New(pool), ipSecret: ipSecret, verification: verif}
}

// hashIP 把客户端 IP 变成不可逆的 ip_hash。
//
// 用 HMAC 而不是裸 SHA-256：IPv4 只有 2^32 种取值，裸哈希可以枚举反推。
// 密钥只在进程内，不入库、不出现在日志里。
func (s *Service) hashIP(ip string) string {
	mac := hmac.New(sha256.New, s.ipSecret)
	mac.Write([]byte(ip))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

// ViewerKey 把一个请求折成「去重用的标识」。
//
// 登录用户按账号（`user:<id>`），匿名按 IP 哈希（`anon:<hmac>`）。
// 两种状态用不同前缀是**有意的**：同一个人登录前看过、登录后又看，
// 不该因为「后来知道他是谁」就把匿名那次并进账号的记录里。
//
// 这套口径与 `demo_ratings.rater_key` 一致，两处「谁算一次」不会打架。
// IP 为空时返回空串——调用方据此跳过计数，而不是造一个把所有人并成一次的键。
func (s *Service) ViewerKey(accountID int64, ip string) string {
	if accountID > 0 {
		return "user:" + strconv.FormatInt(accountID, 10)
	}
	if ip == "" {
		return ""
	}
	return "anon:" + s.hashIP(ip)
}

// Me 用会话 ID 换回当前账号。查不到就是没登录——「不存在 / 过期 / 已吊销」
// **故意不区分**：区分了等于告诉攻击者「这个 ID 曾经存在过」。
func (s *Service) Me(ctx context.Context, sessionID string) (Account, error) {
	if sessionID == "" {
		return Account{}, ErrUnauthorized
	}
	row, err := s.q.GetMeBySession(ctx, sessionID)
	if errors.Is(err, pgx.ErrNoRows) {
		return Account{}, ErrUnauthorized
	}
	if err != nil {
		return Account{}, fmt.Errorf("identity: 查会话失败: %w", err)
	}
	// 会话只存签发时的状态，用账号当前状态才能立即拦住暂停或封禁前发出的 cookie。
	if err := accountRestriction(row.Status); err != nil {
		return Account{}, err
	}
	perms, err := s.permissionsOf(ctx, row.Role)
	if err != nil {
		return Account{}, err
	}
	return Account{
		ID:          row.ID,
		UserID:      row.UserID,
		Sub:         row.Sub,
		Username:    row.Username,
		DisplayName: row.DisplayName,
		Email:       row.Email,
		Role:        row.Role,
		Permissions: perms,
		Status:      row.Status,
		Level:       int32(row.Level),
		CreatedAt:   row.CreatedAt.Time,
	}, nil
}

func accountRestriction(status string) error {
	switch status {
	case "suspended":
		return ErrAccountSuspended
	case "banned":
		return ErrAccountBanned
	default:
		return nil
	}
}

// permissionsOf 把角色展开成权限键。
//
// 会话（Me）与登录（Login）两条出口都要它：只给 /me 而不给登录响应的话，
// 管理员登录后第一屏没有发布按钮，直到下一次 /me 才回来——同一个事实的两份快照。
// 排序由 SQL 固定，前端与测试都按它断言；没有权限的角色得到空切片而不是 nil。
func (s *Service) permissionsOf(ctx context.Context, role string) ([]string, error) {
	perms, err := s.q.ListPermissionsByRole(ctx, role)
	if err != nil {
		return nil, fmt.Errorf("identity: 查权限失败: %w", err)
	}
	if perms == nil {
		perms = []string{}
	}
	return perms, nil
}
