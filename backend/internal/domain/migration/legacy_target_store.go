package migration

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

func (s *legacyStore) modelBySlug(ctx context.Context, slug string) (legacyTargetModel, bool, error) {
	var m legacyTargetModel
	err := s.tx.QueryRow(ctx, `
		SELECT id, slug, name, status, resolution FROM models WHERE slug = $1`, slug).
		Scan(&m.ID, &m.Slug, &m.Name, &m.Status, &m.Resolution)
	if errors.Is(err, pgx.ErrNoRows) {
		return m, false, nil
	}
	if err != nil {
		return m, false, fmt.Errorf("按 slug 查模型失败: %w", err)
	}
	return m, true, nil
}

func (s *legacyStore) modelsByID(ctx context.Context, id int64) (legacyTargetModel, bool, error) {
	var m legacyTargetModel
	err := s.tx.QueryRow(ctx, `
		SELECT id, slug, name, status, resolution FROM models WHERE id = $1`, id).
		Scan(&m.ID, &m.Slug, &m.Name, &m.Status, &m.Resolution)
	if errors.Is(err, pgx.ErrNoRows) {
		return m, false, nil
	}
	if err != nil {
		return m, false, fmt.Errorf("按 id 查模型失败: %w", err)
	}
	return m, true, nil
}

func (s *legacyStore) queryModels(ctx context.Context, query string, args ...any) ([]legacyTargetModel, error) {
	rows, err := s.tx.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]legacyTargetModel, 0)
	for rows.Next() {
		var m legacyTargetModel
		if err := rows.Scan(&m.ID, &m.Slug, &m.Name, &m.Status, &m.Resolution); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

func (s *legacyStore) modelsByAlias(ctx context.Context, alias string) ([]legacyTargetModel, error) {
	return s.queryModels(ctx, `
		SELECT DISTINCT m.id, m.slug, m.name, m.status, m.resolution
		FROM model_aliases a JOIN models m ON m.id = a.model_id
		WHERE lower(a.alias) = lower($1)
		ORDER BY m.id`, alias)
}

func (s *legacyStore) modelsByName(ctx context.Context, name string) ([]legacyTargetModel, error) {
	return s.queryModels(ctx, `
		SELECT id, slug, name, status, resolution
		FROM models WHERE lower(name) = lower($1) ORDER BY id`, name)
}

func (s *legacyStore) modelsByOffering(ctx context.Context, keys []string) ([]legacyTargetModel, error) {
	lowered := make([]string, 0, len(keys))
	for _, k := range keys {
		if k = legacyNormalize(k); k != "" {
			lowered = append(lowered, k)
		}
	}
	if len(lowered) == 0 {
		return nil, nil
	}
	return s.queryModels(ctx, `
		SELECT DISTINCT m.id, m.slug, m.name, m.status, m.resolution
		FROM model_offerings o JOIN models m ON m.id = o.model_id
		WHERE lower(o.external_id) = ANY($1::text[])
		   OR lower(coalesce(o.canonical_id, '')) = ANY($1::text[])
		   OR lower(split_part(coalesce(o.canonical_id, ''), '/', 2)) = ANY($1::text[])
		ORDER BY m.id`, lowered)
}

func (s *legacyStore) modelHasCatalogRef(ctx context.Context, modelID int64) (bool, error) {
	var exists bool
	if err := s.tx.QueryRow(ctx, `
		SELECT EXISTS (SELECT 1 FROM model_offerings WHERE model_id = $1 AND authority = 'models.dev')`, modelID).
		Scan(&exists); err != nil {
		return false, err
	}
	return exists, nil
}

func (s *legacyStore) insertModel(ctx context.Context, slug, name, vendor, status, resolution string) (legacyTargetModel, error) {
	var vendorArg any
	if vendor != "" {
		vendorArg = vendor
	}
	var m legacyTargetModel
	err := s.tx.QueryRow(ctx, `
		INSERT INTO models (slug, name, vendor, status, resolution)
		VALUES ($1, $2, $3, $4, $5)
		RETURNING id, slug, name, status, resolution`,
		slug, name, vendorArg, status, resolution).
		Scan(&m.ID, &m.Slug, &m.Name, &m.Status, &m.Resolution)
	if err != nil {
		return legacyTargetModel{}, fmt.Errorf("新建模型失败: %w", err)
	}
	return m, nil
}

func (s *legacyStore) setModelMergedInto(ctx context.Context, modelID, targetID int64) (bool, error) {
	tag, err := s.tx.Exec(ctx, `
		UPDATE models SET merged_into_id = $2, updated_at = now()
		WHERE id = $1 AND merged_into_id IS NULL AND id <> $2`, modelID, targetID)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

func (s *legacyStore) modelMergedInto(ctx context.Context, modelID int64) (*int64, error) {
	var merged *int64
	if err := s.tx.QueryRow(ctx, `SELECT merged_into_id FROM models WHERE id = $1`, modelID).Scan(&merged); err != nil {
		return nil, err
	}
	return merged, nil
}

func (s *legacyStore) listClassifications(ctx context.Context) ([]legacyClassificationRow, error) {
	rows, err := s.tx.Query(ctx, `
		SELECT id, dimension, slug, label, aliases, status, merged_into_id
		FROM classifications ORDER BY id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]legacyClassificationRow, 0)
	for rows.Next() {
		var r legacyClassificationRow
		if err := rows.Scan(&r.ID, &r.Dimension, &r.Slug, &r.Label, &r.Aliases, &r.Status, &r.MergedIntoID); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func (s *legacyStore) insertSubjectClassification(ctx context.Context, value string) (legacyClassificationRow, error) {
	var r legacyClassificationRow
	err := s.tx.QueryRow(ctx, `
		INSERT INTO classifications (dimension, slug, label, aliases, status, sort)
		VALUES ('subject', $1, $1, '{}', 'active', 0)
		ON CONFLICT (dimension, slug) DO UPDATE SET label = classifications.label
		RETURNING id, dimension, slug, label, aliases, status, merged_into_id`, value).
		Scan(&r.ID, &r.Dimension, &r.Slug, &r.Label, &r.Aliases, &r.Status, &r.MergedIntoID)
	if err != nil {
		return legacyClassificationRow{}, fmt.Errorf("新建题材分类失败: %w", err)
	}
	return r, nil
}

func (s *legacyStore) taskBySlug(ctx context.Context, slug string) (legacyTargetTask, bool, error) {
	var t legacyTargetTask
	err := s.tx.QueryRow(ctx, `
		SELECT id, slug, title, title_key, title_norm, status, merged_into_id
		FROM tasks WHERE slug = $1 AND deleted_at IS NULL`, slug).
		Scan(&t.ID, &t.Slug, &t.Title, &t.TitleKey, &t.TitleNorm, &t.Status, &t.MergedIntoID)
	if errors.Is(err, pgx.ErrNoRows) {
		return t, false, nil
	}
	if err != nil {
		return t, false, err
	}
	return t, true, nil
}

func (s *legacyStore) taskByID(ctx context.Context, id int64) (legacyTargetTask, bool, error) {
	var t legacyTargetTask
	err := s.tx.QueryRow(ctx, `
		SELECT id, slug, title, title_key, title_norm, status, merged_into_id
		FROM tasks WHERE id = $1 AND deleted_at IS NULL`, id).
		Scan(&t.ID, &t.Slug, &t.Title, &t.TitleKey, &t.TitleNorm, &t.Status, &t.MergedIntoID)
	if errors.Is(err, pgx.ErrNoRows) {
		return t, false, nil
	}
	if err != nil {
		return t, false, err
	}
	return t, true, nil
}

func (s *legacyStore) tasksByTitleKey(ctx context.Context, key string) ([]legacyTargetTask, error) {
	rows, err := s.tx.Query(ctx, `
		SELECT id, slug, title, title_key, title_norm, status, merged_into_id
		FROM tasks WHERE title_key = $1 AND deleted_at IS NULL ORDER BY id`, key)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]legacyTargetTask, 0)
	for rows.Next() {
		var t legacyTargetTask
		if err := rows.Scan(&t.ID, &t.Slug, &t.Title, &t.TitleKey, &t.TitleNorm, &t.Status, &t.MergedIntoID); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

func (s *legacyStore) insertTask(ctx context.Context, slug, title, category, status string) (legacyTargetTask, error) {
	titleKey := legacyTitleKey(title)
	titleNorm := legacyTitleNorm(title)
	var categoryArg any
	if strings.TrimSpace(category) != "" {
		categoryArg = category
	}
	var t legacyTargetTask
	err := s.tx.QueryRow(ctx, `
		INSERT INTO tasks (slug, title, title_key, title_norm, brief, category, status)
		VALUES ($1, $2, $3, $4, '', $5, $6)
		RETURNING id, slug, title, title_key, title_norm, status, merged_into_id`,
		slug, title, titleKey, titleNorm, categoryArg, status).
		Scan(&t.ID, &t.Slug, &t.Title, &t.TitleKey, &t.TitleNorm, &t.Status, &t.MergedIntoID)
	if err != nil {
		return legacyTargetTask{}, fmt.Errorf("新建题目失败: %w", err)
	}
	return t, nil
}

func (s *legacyStore) setTaskMergedInto(ctx context.Context, taskID, targetID int64) (bool, error) {
	tag, err := s.tx.Exec(ctx, `
		UPDATE tasks SET merged_into_id = $2, updated_at = now()
		WHERE id = $1 AND merged_into_id IS NULL AND id <> $2`, taskID, targetID)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

func (s *legacyStore) taskMergedInto(ctx context.Context, taskID int64) (*int64, error) {
	var merged *int64
	if err := s.tx.QueryRow(ctx, `SELECT merged_into_id FROM tasks WHERE id = $1`, taskID).Scan(&merged); err != nil {
		return nil, err
	}
	return merged, nil
}

func (s *legacyStore) targetDemoBySlug(ctx context.Context, slug string) (legacyTargetDemo, bool, error) {
	var d legacyTargetDemo
	var revID *int64
	err := s.tx.QueryRow(ctx, `
		SELECT id, current_revision_id FROM demos WHERE slug = $1 AND deleted_at IS NULL`, slug).
		Scan(&d.ID, &revID)
	if errors.Is(err, pgx.ErrNoRows) {
		return d, false, nil
	}
	if err != nil {
		return d, false, err
	}
	if revID != nil {
		d.RevisionID, d.HasRevision = *revID, true
	}
	return d, true, nil
}

func (s *legacyStore) aliasModelIDs(ctx context.Context, alias string) ([]int64, error) {
	rows, err := s.tx.Query(ctx, `
		SELECT DISTINCT model_id FROM model_aliases WHERE lower(alias) = lower($1) ORDER BY model_id`, alias)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

func (s *legacyStore) insertModelAlias(ctx context.Context, alias string, modelID int64) (bool, error) {
	tag, err := s.tx.Exec(ctx, `
		INSERT INTO model_aliases (alias, model_id) VALUES ($1, $2)
		ON CONFLICT (alias, model_id) DO NOTHING`, alias, modelID)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

func (s *legacyStore) insertDemoClassification(ctx context.Context, demoID int64, dim string, classificationID int64) (bool, error) {
	tag, err := s.tx.Exec(ctx, `
		INSERT INTO demo_classifications (demo_id, dimension, classification_id)
		VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, demoID, dim, classificationID)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

func (s *legacyStore) insertDemoRevisionModel(ctx context.Context, revisionID, modelID int64, source string) (bool, error) {
	tag, err := s.tx.Exec(ctx, `
		INSERT INTO demo_revision_models (revision_id, model_id, source)
		VALUES ($1, $2, $3)
		ON CONFLICT ON CONSTRAINT demo_revision_models_pkey DO NOTHING`, revisionID, modelID, source)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

func (s *legacyStore) insertDemoTaskOverride(ctx context.Context, demoID, taskID int64, reason string) (bool, error) {
	tag, err := s.tx.Exec(ctx, `
		INSERT INTO demo_task_overrides (demo_id, task_id, reason)
		VALUES ($1, $2, $3) ON CONFLICT (demo_id, task_id) DO NOTHING`, demoID, taskID, reason)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

func legacyIsUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}
