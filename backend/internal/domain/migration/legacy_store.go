package migration

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
)

// legacyStore 封装 #843 映射账本的参数化 SQL。
type legacyStore struct {
	tx     pgx.Tx
	env    string
	source string
	batch  string
}

type legacyMappingRow struct {
	EntityType    string
	OldID         string
	NewID         string
	MatchKind     string
	Status        string
	Reason        string
	Verified      bool
	ContentDigest string
	Metadata      []byte
	Batch         string
}

type legacyTargetModel struct {
	ID         int64
	Slug       string
	Name       string
	Status     string
	Resolution string
}

type legacyClassificationRow struct {
	ID           int64
	Dimension    string
	Slug         string
	Label        string
	Aliases      []string
	Status       string
	MergedIntoID *int64
}

type legacyTargetTask struct {
	ID           int64
	Slug         string
	Title        string
	TitleKey     string
	TitleNorm    string
	Status       string
	MergedIntoID *int64
}

type legacyTargetDemo struct {
	ID          int64
	RevisionID  int64
	HasRevision bool
}

func legacyMapKey(entityType, oldID string) string {
	return entityType + "\x00" + oldID
}

func (s *legacyStore) loadMappings(ctx context.Context) (map[string]legacyMappingRow, error) {
	rows, err := s.tx.Query(ctx, `
		SELECT entity_type, old_id, new_id, match_kind, status, reason, verified, content_digest, metadata, batch
		FROM legacy_entity_mappings
		WHERE env = $1 AND source = $2`, s.env, s.source)
	if err != nil {
		return nil, fmt.Errorf("读取映射账本失败: %w", err)
	}
	defer rows.Close()
	out := map[string]legacyMappingRow{}
	for rows.Next() {
		var m legacyMappingRow
		if err := rows.Scan(&m.EntityType, &m.OldID, &m.NewID, &m.MatchKind, &m.Status, &m.Reason,
			&m.Verified, &m.ContentDigest, &m.Metadata, &m.Batch); err != nil {
			return nil, fmt.Errorf("扫描映射账本失败: %w", err)
		}
		out[legacyMapKey(m.EntityType, m.OldID)] = m
	}
	return out, rows.Err()
}

func (s *legacyStore) saveMapping(ctx context.Context, m legacyMappingRow) error {
	if m.Metadata == nil {
		m.Metadata = []byte("{}")
	}
	_, err := s.tx.Exec(ctx, `
		INSERT INTO legacy_entity_mappings (
			env, source, entity_type, old_id, new_id, match_kind, status, reason,
			verified, content_digest, metadata, batch
		) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12)
		ON CONFLICT (env, source, entity_type, old_id) DO UPDATE SET
			new_id = EXCLUDED.new_id,
			match_kind = EXCLUDED.match_kind,
			status = EXCLUDED.status,
			reason = EXCLUDED.reason,
			verified = EXCLUDED.verified,
			content_digest = EXCLUDED.content_digest,
			metadata = EXCLUDED.metadata,
			batch = EXCLUDED.batch,
			updated_at = now()`,
		s.env, s.source, m.EntityType, m.OldID, m.NewID, m.MatchKind, m.Status, m.Reason,
		m.Verified, m.ContentDigest, string(m.Metadata), s.batch)
	if err != nil {
		return fmt.Errorf("写入映射账本失败: %w", err)
	}
	return nil
}

func legacyPendingDedupeKey(item LegacyPendingItem) string {
	raw := strings.Join([]string{
		item.ClaimKind, item.EntityType, item.OldID, item.DemoOldID, item.RawValue,
	}, "\x1f")
	return legacyDigestBytes([]byte(raw))
}

func (s *legacyStore) addPending(ctx context.Context, item LegacyPendingItem) (bool, error) {
	details := []byte("{}")
	if len(item.Details) > 0 {
		if raw, err := json.Marshal(item.Details); err == nil {
			details = raw
		}
	}
	var id int64
	err := s.tx.QueryRow(ctx, `
		INSERT INTO legacy_pending_claims (
			env, source, batch, dedupe_key, claim_kind, old_entity_type, old_entity_id,
			old_demo_id, raw_value, reason, details
		) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb)
		ON CONFLICT (env, source, dedupe_key) DO UPDATE SET
			batch = EXCLUDED.batch,
			reason = EXCLUDED.reason,
			details = EXCLUDED.details,
			updated_at = now()
		WHERE legacy_pending_claims.status = 'pending'
		RETURNING id`,
		s.env, s.source, s.batch, legacyPendingDedupeKey(item), item.ClaimKind,
		item.EntityType, item.OldID, item.DemoOldID, item.RawValue, item.Reason, string(details)).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		// 已人工 resolved/dismissed 的同一待核项不再重新激活。
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("写入待核清单失败: %w", err)
	}
	return true, nil
}

func (s *legacyStore) listPending(ctx context.Context) ([]LegacyPendingItem, error) {
	rows, err := s.tx.Query(ctx, `
		SELECT claim_kind, old_entity_type, old_entity_id, old_demo_id, raw_value, reason, details
		FROM legacy_pending_claims
		WHERE env = $1 AND source = $2 AND status = 'pending'
		ORDER BY claim_kind, old_entity_type, old_entity_id, old_demo_id, raw_value, reason`,
		s.env, s.source)
	if err != nil {
		return nil, fmt.Errorf("读取待核清单失败: %w", err)
	}
	defer rows.Close()
	out := make([]LegacyPendingItem, 0)
	for rows.Next() {
		var item LegacyPendingItem
		var rawDetails []byte
		if err := rows.Scan(&item.ClaimKind, &item.EntityType, &item.OldID, &item.DemoOldID,
			&item.RawValue, &item.Reason, &rawDetails); err != nil {
			return nil, err
		}
		if len(rawDetails) > 0 && string(rawDetails) != "{}" {
			var details map[string]any
			if json.Unmarshal(rawDetails, &details) == nil && len(details) > 0 {
				item.Details = details
			}
		}
		out = append(out, item)
	}
	return out, rows.Err()
}
