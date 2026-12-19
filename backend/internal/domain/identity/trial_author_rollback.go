package identity

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/store"
)

// Rollback 回滚试迁作者：按批次或旧 ID 列表，把未被作品引用的试迁身份置为
// suspended + state=rolled_back（保留账号行，符合账号永不物理删除的生命周期约定）。
// 被作品引用、已被人工修改、已回滚或不存在都逐项跳过；只要有跳过，状态就是 rollback_partial。
func (s *TrialAuthorService) Rollback(ctx context.Context, req TrialAuthorRollbackRequest) (TrialAuthorRollbackResult, error) {
	env, source, batch, err := normalizeTrialAuthorScope(req.Env, req.Source, req.Batch)
	if err != nil {
		return TrialAuthorRollbackResult{}, err
	}
	oldIDs := make([]string, 0, len(req.OldIDs))
	for _, id := range req.OldIDs {
		id = strings.TrimSpace(id)
		if id == "" || len(id) > 256 || strings.ContainsRune(id, 0) {
			return TrialAuthorRollbackResult{}, fmt.Errorf("%w: 回滚旧 ID 非法", ErrInvalidInput)
		}
		oldIDs = append(oldIDs, id)
	}
	if batch == "" && len(oldIDs) == 0 {
		return TrialAuthorRollbackResult{}, fmt.Errorf("%w: 回滚需要批次或旧 ID 列表", ErrInvalidInput)
	}
	if s.pool == nil || s.q == nil {
		return TrialAuthorRollbackResult{}, errors.New("identity: 试迁作者服务未配置数据库")
	}
	res := TrialAuthorRollbackResult{
		Status: TrialAuthorStatusRolledBack,
		Env:    env,
		Source: source,
		Batch:  batch,
		Items:  []TrialAuthorItem{},
	}
	err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		q := s.q.WithTx(tx)
		if len(oldIDs) > 0 {
			for _, oldID := range oldIDs {
				rec, err := q.GetTrialAuthorBySourceOldIDForUpdate(ctx, store.GetTrialAuthorBySourceOldIDForUpdateParams{
					Env: env, Source: source, OldID: oldID,
				})
				if errors.Is(err, pgx.ErrNoRows) {
					res.Items = append(res.Items, skippedItem(TrialAuthorItem{OldID: oldID}, "not-found"))
					continue
				}
				if err != nil {
					return err
				}
				item, err := rollbackTrialAuthorRecord(ctx, q, trialAuthorRecordFromSingle(rec))
				if err != nil {
					return err
				}
				res.Items = append(res.Items, item)
			}
			return nil
		}
		rows, err := q.ListTrialAuthorsByBatchForUpdate(ctx, store.ListTrialAuthorsByBatchForUpdateParams{
			Env: env, Source: source, Batch: batch,
		})
		if err != nil {
			return err
		}
		if len(rows) == 0 {
			return ErrTrialAuthorBatchNotFound
		}
		for _, rec := range rows {
			item, err := rollbackTrialAuthorRecord(ctx, q, trialAuthorRecordFromBatch(rec))
			if err != nil {
				return err
			}
			res.Items = append(res.Items, item)
		}
		return nil
	})
	if err != nil {
		return res, err
	}
	for _, item := range res.Items {
		if item.Status == TrialAuthorStatusRolledBack {
			res.Counts.RolledBack++
		} else {
			res.Counts.Skipped++
		}
	}
	if res.Counts.Skipped > 0 {
		res.Status = "rollback_partial"
	}
	return res, nil
}

func rollbackTrialAuthorRecord(ctx context.Context, q *store.Queries, rec trialAuthorRecord) (TrialAuthorItem, error) {
	item := TrialAuthorItem{OldID: rec.OldID, Username: rec.Username, DisplayName: rec.DisplayName}
	if rec.State == TrialAuthorStateRolledBack {
		return skippedItem(item, "already-rolled-back"), nil
	}
	if rec.State != TrialAuthorStateActive {
		return skippedItem(item, "not-active"), nil
	}
	if rec.DemoCount > 0 {
		return skippedItem(item, "referenced-by-demos"), nil
	}
	if !trialAuthorHealthyActive(rec) {
		return skippedItem(item, "protected-modified"), nil
	}
	rows, err := q.SuspendTrialAuthorAccount(ctx, rec.AccountID)
	if err != nil {
		return item, err
	}
	if rows != 1 {
		return skippedItem(item, "protected-modified"), nil
	}
	rows, err = q.MarkTrialAuthorRolledBack(ctx, rec.ID)
	if err != nil {
		return item, err
	}
	if rows != 1 {
		return item, fmt.Errorf("identity: 标记试迁作者回滚失败")
	}
	item.Status = TrialAuthorStatusRolledBack
	return item, nil
}

// ResolveDemoAuthor 只按 (env, source, 旧作者 ID) 查试迁作者映射；来源为空即匿名。
// 未映射、已回滚或任何异常都返回匿名/未归属，不按 guest_name、昵称、同名或邮箱认领。
func (s *TrialAuthorService) ResolveDemoAuthor(ctx context.Context, env, source, legacyAuthorID, guestName string) (DemoAuthorResolution, error) {
	env, source, _, err := normalizeTrialAuthorScope(env, source, "")
	if err != nil {
		return DemoAuthorResolution{}, err
	}
	if s.q == nil {
		return DemoAuthorResolution{}, errors.New("identity: 试迁作者服务未配置数据库")
	}
	oldID := strings.TrimSpace(legacyAuthorID)
	out := DemoAuthorResolution{SourceAuthorID: oldID, GuestName: guestName}
	if oldID == "" {
		out.Anonymous = true
		out.Reason = "anonymous"
		return out, nil
	}
	rec, err := s.q.GetTrialAuthorBySourceOldID(ctx, store.GetTrialAuthorBySourceOldIDParams{
		Env: env, Source: source, OldID: oldID,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		out.Anonymous = true
		out.Reason = "unresolved-author"
		return out, nil
	}
	if err != nil {
		return DemoAuthorResolution{}, fmt.Errorf("identity: 查试迁作者映射失败: %w", err)
	}
	if rec.State != TrialAuthorStateActive || rec.Status != "active" || rec.Role != "user" {
		out.Anonymous = true
		out.Reason = "inactive-author"
		return out, nil
	}
	userID := rec.UserID
	out.AuthorUserID = &userID
	out.Anonymous = false
	out.Reason = "mapped-trial-author"
	return out, nil
}
