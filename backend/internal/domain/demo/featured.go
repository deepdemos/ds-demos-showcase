package demo

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

const maxFeaturedItems = 50

// ErrFeaturedNotListed 表示作品存在，但没有对外公开且已上架（listed）的渠道行（CUR-004）。
var ErrFeaturedNotListed = errors.New("demo: 未上架或未公开的作品不能加入精选")

// FeaturedItem 是写入后的单条精选记录（含写入的 users.id 策展人标识）。
type FeaturedItem struct {
	Slug          string
	Title         *string
	Channel       string
	FeaturedOrder int
	CuratedBy     *int64
}

type featuredAuditItem struct {
	Slug    string `json:"slug"`
	Channel string `json:"channel"`
	Order   int    `json:"order"`
}

type featuredAuditSnapshot struct {
	Items []featuredAuditItem `json:"items"`
}

// ReplaceFeatured 在单事务内整体替换首页精选池与排序（#428 / #504）。
//
// 约束：
//   - slugs 允许空切片（清空精选池），但不允许 nil、空白或重复；
//   - 每件作品必须存在且满足公开上列表条件（由 demo_public_demos + demo_listed_channels 判定）；
//   - demo_channels.curated_by 写入 actor.UserID（外键指向 users.id）；
//   - audit_log.actor_id 写入 actor.AccountID（外键指向 accounts.id），以 entity_type='demo'、
//     entity_id=0 落一条 featured_order 汇总审计记录改前改后的完整有序列表。
func (s *Service) ReplaceFeatured(ctx context.Context, actor Actor, slugs []string) ([]FeaturedItem, error) {
	if actor.Role == "" || actor.UserID <= 0 || actor.AccountID <= 0 {
		return nil, fmt.Errorf("%w: 缺少操作者身份信息", ErrInvalidInput)
	}
	if slugs == nil {
		return nil, fmt.Errorf("%w: 缺少 slugs 字段", ErrInvalidInput)
	}
	if len(slugs) > maxFeaturedItems {
		return nil, fmt.Errorf("%w: 精选作品最多 %d 件", ErrInvalidInput, maxFeaturedItems)
	}

	normalized := make([]string, 0, len(slugs))
	seen := make(map[string]struct{}, len(slugs))
	for _, raw := range slugs {
		slug := strings.TrimSpace(raw)
		if slug == "" {
			return nil, fmt.Errorf("%w: 作品 slug 不能为空", ErrInvalidInput)
		}
		if len(slug) > maxSlugLen {
			return nil, fmt.Errorf("%w: 作品 slug 过长", ErrInvalidInput)
		}
		if _, dup := seen[slug]; dup {
			return nil, fmt.Errorf("%w: 精选列表不能包含重复作品 %s", ErrInvalidInput, slug)
		}
		seen[slug] = struct{}{}
		normalized = append(normalized, slug)
	}

	out := []FeaturedItem{}
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		q := s.q.WithTx(tx)

		// 串行化并发的整池替换，防止两个管理员同时写入时把顺序和审计快照写花。
		if err := q.AcquireFeaturedLock(ctx); err != nil {
			return fmt.Errorf("demo: 锁精选池失败: %w", err)
		}

		beforeRows, err := q.ListFeaturedDemos(ctx)
		if err != nil {
			return fmt.Errorf("demo: 读精选前态失败: %w", err)
		}

		targets := make([]store.GetListedChannelForFeaturedRow, 0, len(normalized))
		targetIDs := make([]int64, 0, len(normalized))
		for _, slug := range normalized {
			ch, err := q.GetListedChannelForFeatured(ctx, slug)
			if err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					exists, exErr := q.DemoExistsActiveBySlug(ctx, slug)
					if exErr != nil {
						return fmt.Errorf("demo: 检查作品是否存在失败: %w", exErr)
					}
					if !exists {
						return fmt.Errorf("%w: %s", ErrNotFound, slug)
					}
					return fmt.Errorf("%w: %s", ErrFeaturedNotListed, slug)
				}
				return fmt.Errorf("demo: 查上架渠道失败: %w", err)
			}
			targets = append(targets, ch)
			targetIDs = append(targetIDs, ch.ID)
		}

		existingIDs, err := q.ListFeaturedChannelIDs(ctx)
		if err != nil {
			return fmt.Errorf("demo: 读现有精选渠道失败: %w", err)
		}

		curatorUserID := int8(actor.UserID)
		for _, id := range existingIDs {
			if slices.Contains(targetIDs, id) {
				continue
			}
			if err := q.ClearChannelFeatured(ctx, store.ClearChannelFeaturedParams{
				CuratedBy: curatorUserID,
				ID:        id,
			}); err != nil {
				return fmt.Errorf("demo: 移出精选失败: %w", err)
			}
		}

		afterAudit := make([]featuredAuditItem, 0, len(targets))
		result := make([]FeaturedItem, 0, len(targets))
		for i, ch := range targets {
			order := i + 1
			if err := q.SetChannelFeatured(ctx, store.SetChannelFeaturedParams{
				FeaturedOrder: pgtype.Int4{Int32: int32(order), Valid: true},
				CuratedBy:     curatorUserID,
				ID:            ch.ID,
			}); err != nil {
				return fmt.Errorf("demo: 写精选位失败: %w", err)
			}
			var title *string
			if ch.Title.Valid {
				t := ch.Title.String
				title = &t
			}
			curatedBy := actor.UserID
			result = append(result, FeaturedItem{
				Slug:          normalized[i],
				Title:         title,
				Channel:       ch.Channel,
				FeaturedOrder: order,
				CuratedBy:     &curatedBy,
			})
			afterAudit = append(afterAudit, featuredAuditItem{
				Slug:    normalized[i],
				Channel: ch.Channel,
				Order:   order,
			})
		}

		beforeAudit := make([]featuredAuditItem, 0, len(beforeRows))
		for _, row := range beforeRows {
			beforeAudit = append(beforeAudit, featuredAuditItem{
				Slug:    row.Slug,
				Channel: row.Channel,
				Order:   int(row.FeaturedOrder.Int32),
			})
		}
		beforeJSON, err := json.Marshal(featuredAuditSnapshot{Items: beforeAudit})
		if err != nil {
			return fmt.Errorf("demo: 序列化精选审计前态失败: %w", err)
		}
		afterJSON, err := json.Marshal(featuredAuditSnapshot{Items: afterAudit})
		if err != nil {
			return fmt.Errorf("demo: 序列化精选审计后态失败: %w", err)
		}
		if err := q.InsertAuditLog(ctx, store.InsertAuditLogParams{
			ActorID:    int8(actor.AccountID),
			ActorRole:  actor.Role,
			Action:     "featured_order",
			EntityType: "demo",
			EntityID:   0,
			Before:     beforeJSON,
			After:      afterJSON,
			Reason:     "",
		}); err != nil {
			return fmt.Errorf("demo: 写精选审计失败: %w", err)
		}

		out = result
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}
