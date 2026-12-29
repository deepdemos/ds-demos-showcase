package migration

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// legacyDB 同时由 *pgxpool.Pool 与 pgx.Tx 实现：注册的适配器用连接池，批次导入在单个事务里用
// withDB(tx) 克隆，保证 plan 预演回滚、import 原子提交且目标写入与账本一致。
type legacyDB interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
}

// LegacyAdapter 实现 #842 Adapter：处理 #843 的模型、分类、题目多实体目标表读写，并作为
// Engine 在 --adapter legacy-entities 下执行映射、校验的注册处理器。
type LegacyAdapter struct {
	storageRoot string
	db          legacyDB
}

// NewLegacyAdapter 创建真实实体适配器；写入只落在既有业务表（models / classifications / tasks
// 及关系表），不写 audit_log、不改表结构。
func NewLegacyAdapter(storageRoot string, pool *pgxpool.Pool) (*LegacyAdapter, error) {
	if strings.TrimSpace(storageRoot) == "" {
		return nil, errors.New("legacy 适配器需要 STORAGE_ROOT")
	}
	if pool == nil {
		return nil, errors.New("legacy 适配器需要目标数据库连接")
	}
	abs, err := filepath.Abs(storageRoot)
	if err != nil {
		return nil, fmt.Errorf("解析存储根失败: %w", err)
	}
	return &LegacyAdapter{storageRoot: abs, db: pool}, nil
}

func (a *LegacyAdapter) withDB(db legacyDB) *LegacyAdapter {
	return &LegacyAdapter{storageRoot: a.storageRoot, db: db}
}

func (a *LegacyAdapter) Name() string { return LegacyAdapterName }

func (a *LegacyAdapter) Handles(entityType string) bool {
	switch entityType {
	case LegacyEntityModel, LegacyEntityClassification, LegacyEntityTask:
		return true
	}
	return false
}

type legacyModelDesired struct {
	Slug       string `json:"slug"`
	Name       string `json:"name"`
	Vendor     string `json:"vendor,omitempty"`
	Status     string `json:"status"`
	Resolution string `json:"resolution"`
}

type legacyClassificationDesired struct {
	Dimension   string   `json:"dimension"`
	Slug        string   `json:"slug"`
	Label       string   `json:"label"`
	Description string   `json:"description,omitempty"`
	Aliases     []string `json:"aliases,omitempty"`
	Sort        int      `json:"sort,omitempty"`
	Status      string   `json:"status,omitempty"`
}

type legacyTaskDesired struct {
	Slug     string `json:"slug"`
	Title    string `json:"title"`
	Category string `json:"category,omitempty"`
	Status   string `json:"status"`
}

func (a *LegacyAdapter) Read(ctx context.Context, entityType, newID string) (TargetObject, error) {
	id, err := strconv.ParseInt(newID, 10, 64)
	if err != nil || id <= 0 {
		return TargetObject{}, ErrTargetObjectNotFound
	}
	switch entityType {
	case LegacyEntityModel:
		m, found, err := a.modelsByID(ctx, id)
		if err != nil {
			return TargetObject{}, err
		}
		if !found {
			return TargetObject{}, ErrTargetObjectNotFound
		}
		merged, err := a.modelMergedInto(ctx, id)
		if err != nil {
			return TargetObject{}, err
		}
		return legacyTargetObject(entityType, newID, m.Slug, map[string]any{
			"id": m.ID, "slug": m.Slug, "name": m.Name, "status": m.Status,
			"resolution": m.Resolution, "mergedIntoId": merged,
		})
	case LegacyEntityClassification:
		row, found, err := a.classificationByID(ctx, id)
		if err != nil {
			return TargetObject{}, err
		}
		if !found {
			return TargetObject{}, ErrTargetObjectNotFound
		}
		return legacyTargetObject(entityType, newID, row.Slug, map[string]any{
			"id": row.ID, "dimension": row.Dimension, "slug": row.Slug, "label": row.Label,
			"aliases": row.Aliases, "status": row.Status, "mergedIntoId": row.MergedIntoID,
		})
	case LegacyEntityTask:
		t, found, err := a.taskByID(ctx, id)
		if err != nil {
			return TargetObject{}, err
		}
		if !found {
			return TargetObject{}, ErrTargetObjectNotFound
		}
		merged, err := a.taskMergedInto(ctx, id)
		if err != nil {
			return TargetObject{}, err
		}
		return legacyTargetObject(entityType, newID, t.Slug, map[string]any{
			"id": t.ID, "slug": t.Slug, "title": t.Title, "titleKey": t.TitleKey,
			"titleNorm": t.TitleNorm, "status": t.Status, "mergedIntoId": merged,
		})
	default:
		return TargetObject{}, fmt.Errorf("%w: %s", ErrUnsupportedEntity, entityType)
	}
}

func legacyTargetObject(entityType, newID, slug string, payload map[string]any) (TargetObject, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return TargetObject{}, err
	}
	return TargetObject{
		EntityType: entityType, NewID: newID, Slug: slug,
		Digest: sha256Hex(raw), Visible: true, Raw: raw,
	}, nil
}

func (a *LegacyAdapter) FindBySlug(ctx context.Context, entityType, slug string) (string, bool, error) {
	switch entityType {
	case LegacyEntityModel:
		m, found, err := a.modelBySlug(ctx, slug)
		if err != nil || !found {
			return "", false, err
		}
		return strconv.FormatInt(m.ID, 10), true, nil
	case LegacyEntityClassification:
		rows, err := a.db.Query(ctx, `SELECT id FROM classifications WHERE slug = $1 ORDER BY id LIMIT 2`, slug)
		if err != nil {
			return "", false, err
		}
		defer rows.Close()
		var ids []int64
		for rows.Next() {
			var id int64
			if err := rows.Scan(&id); err != nil {
				return "", false, err
			}
			ids = append(ids, id)
		}
		if err := rows.Err(); err != nil {
			return "", false, err
		}
		if len(ids) > 1 {
			return "", false, fmt.Errorf("分类 slug 跨维度重名: %s", slug)
		}
		if len(ids) == 1 {
			return strconv.FormatInt(ids[0], 10), true, nil
		}
		return "", false, nil
	case LegacyEntityTask:
		t, found, err := a.taskBySlug(ctx, slug)
		if err != nil || !found {
			return "", false, err
		}
		return strconv.FormatInt(t.ID, 10), true, nil
	default:
		return "", false, fmt.Errorf("%w: %s", ErrUnsupportedEntity, entityType)
	}
}

// Write 只创建新目标实体；已存在实体的匹配/保留由映射阶段先行完成，不通过 Write 覆盖站内数据。
// 写入包在 SAVEPOINT 中：唯一约束冲突（23505）时回滚保存点再返回错误，调用方可把该实体降级为
// 待核项并继续写账本，不会让整批事务进入 aborted 状态。
func (a *LegacyAdapter) Write(ctx context.Context, req TargetWrite) (TargetObject, error) {
	var newID string
	err := a.withSavepoint(ctx, func() error {
		switch req.EntityType {
		case LegacyEntityModel:
			var desired legacyModelDesired
			if err := json.Unmarshal(req.Desired, &desired); err != nil {
				return fmt.Errorf("模型写入负载无效: %w", err)
			}
			created, err := a.insertModel(ctx, desired.Slug, desired.Name, desired.Vendor, desired.Status, desired.Resolution)
			if err != nil {
				return err
			}
			newID = strconv.FormatInt(created.ID, 10)
		case LegacyEntityClassification:
			var desired legacyClassificationDesired
			if err := json.Unmarshal(req.Desired, &desired); err != nil {
				return fmt.Errorf("分类写入负载无效: %w", err)
			}
			created, err := a.insertClassification(ctx, desired)
			if err != nil {
				return err
			}
			newID = strconv.FormatInt(created.ID, 10)
		case LegacyEntityTask:
			var desired legacyTaskDesired
			if err := json.Unmarshal(req.Desired, &desired); err != nil {
				return fmt.Errorf("题目写入负载无效: %w", err)
			}
			created, err := a.insertTask(ctx, desired.Slug, desired.Title, desired.Category, desired.Status)
			if err != nil {
				return err
			}
			newID = strconv.FormatInt(created.ID, 10)
		default:
			return fmt.Errorf("%w: %s", ErrUnsupportedEntity, req.EntityType)
		}
		return nil
	})
	if err != nil {
		return TargetObject{}, err
	}
	return a.Read(ctx, req.EntityType, newID)
}

func (a *LegacyAdapter) withSavepoint(ctx context.Context, fn func() error) error {
	if _, ok := a.db.(pgx.Tx); !ok {
		return fn()
	}
	if _, err := a.db.Exec(ctx, "SAVEPOINT legacy_entity_write"); err != nil {
		return err
	}
	if err := fn(); err != nil {
		if _, rbErr := a.db.Exec(ctx, "ROLLBACK TO SAVEPOINT legacy_entity_write"); rbErr != nil {
			return fmt.Errorf("%w（回滚保存点失败: %v）", err, rbErr)
		}
		if _, relErr := a.db.Exec(ctx, "RELEASE SAVEPOINT legacy_entity_write"); relErr != nil {
			return fmt.Errorf("%w（释放保存点失败: %v）", err, relErr)
		}
		return err
	}
	if _, err := a.db.Exec(ctx, "RELEASE SAVEPOINT legacy_entity_write"); err != nil {
		return err
	}
	return nil
}

func (a *LegacyAdapter) Withdraw(context.Context, TargetWithdraw) (TargetObject, error) {
	return TargetObject{}, errors.New("legacy 实体映射不支持撤回目标实体")
}

func (a *LegacyAdapter) Restore(context.Context, TargetRestore) (TargetObject, error) {
	return TargetObject{}, errors.New("legacy 实体映射不支持恢复目标实体")
}

func (a *LegacyAdapter) Remove(ctx context.Context, entityType, newID string) error {
	id, err := strconv.ParseInt(newID, 10, 64)
	if err != nil || id <= 0 {
		return ErrTargetObjectNotFound
	}
	var tag pgconn.CommandTag
	switch entityType {
	case LegacyEntityModel:
		tag, err = a.db.Exec(ctx, `DELETE FROM models WHERE id = $1`, id)
	case LegacyEntityClassification:
		tag, err = a.db.Exec(ctx, `DELETE FROM classifications WHERE id = $1`, id)
	case LegacyEntityTask:
		tag, err = a.db.Exec(ctx, `DELETE FROM tasks WHERE id = $1`, id)
	default:
		return fmt.Errorf("%w: %s", ErrUnsupportedEntity, entityType)
	}
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrTargetObjectNotFound
	}
	return nil
}

func (a *LegacyAdapter) VerifyFile(context.Context, string, string, int64) error {
	return errors.New("legacy 模型/分类/题目映射不引用文件")
}

func (a *LegacyAdapter) DeleteFile(context.Context, string, string) error {
	return errors.New("legacy 模型/分类/题目映射不引用文件")
}

// ---- 目标表查询与写入（复用现有业务表与索引，不新增表/列） ----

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

func legacyIsUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

func (a *LegacyAdapter) modelBySlug(ctx context.Context, slug string) (legacyTargetModel, bool, error) {
	var m legacyTargetModel
	err := a.db.QueryRow(ctx, `SELECT id, slug, name, status, resolution FROM models WHERE slug = $1`, slug).
		Scan(&m.ID, &m.Slug, &m.Name, &m.Status, &m.Resolution)
	if errors.Is(err, pgx.ErrNoRows) {
		return m, false, nil
	}
	if err != nil {
		return m, false, fmt.Errorf("按 slug 查模型失败: %w", err)
	}
	return m, true, nil
}

func (a *LegacyAdapter) modelsByID(ctx context.Context, id int64) (legacyTargetModel, bool, error) {
	var m legacyTargetModel
	err := a.db.QueryRow(ctx, `SELECT id, slug, name, status, resolution FROM models WHERE id = $1`, id).
		Scan(&m.ID, &m.Slug, &m.Name, &m.Status, &m.Resolution)
	if errors.Is(err, pgx.ErrNoRows) {
		return m, false, nil
	}
	if err != nil {
		return m, false, fmt.Errorf("按 id 查模型失败: %w", err)
	}
	return m, true, nil
}

func (a *LegacyAdapter) queryModels(ctx context.Context, query string, args ...any) ([]legacyTargetModel, error) {
	rows, err := a.db.Query(ctx, query, args...)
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

func (a *LegacyAdapter) modelsByAlias(ctx context.Context, alias string) ([]legacyTargetModel, error) {
	return a.queryModels(ctx, `
		SELECT DISTINCT m.id, m.slug, m.name, m.status, m.resolution
		FROM model_aliases al JOIN models m ON m.id = al.model_id
		WHERE lower(al.alias) = lower($1)
		ORDER BY m.id`, alias)
}

func (a *LegacyAdapter) modelsByName(ctx context.Context, name string) ([]legacyTargetModel, error) {
	return a.queryModels(ctx, `
		SELECT id, slug, name, status, resolution
		FROM models WHERE lower(name) = lower($1) ORDER BY id`, name)
}

func (a *LegacyAdapter) modelsByOffering(ctx context.Context, keys []string) ([]legacyTargetModel, error) {
	lowered := make([]string, 0, len(keys))
	for _, k := range keys {
		if k = legacyNormalize(k); k != "" {
			lowered = append(lowered, k)
		}
	}
	if len(lowered) == 0 {
		return nil, nil
	}
	return a.queryModels(ctx, `
		SELECT DISTINCT m.id, m.slug, m.name, m.status, m.resolution
		FROM model_offerings o JOIN models m ON m.id = o.model_id
		WHERE lower(o.external_id) = ANY($1::text[])
		   OR lower(coalesce(o.canonical_id, '')) = ANY($1::text[])
		   OR lower(split_part(coalesce(o.canonical_id, ''), '/', 2)) = ANY($1::text[])
		ORDER BY m.id`, lowered)
}

func (a *LegacyAdapter) modelHasCatalogRef(ctx context.Context, modelID int64) (bool, error) {
	var exists bool
	if err := a.db.QueryRow(ctx, `
		SELECT EXISTS (SELECT 1 FROM model_offerings WHERE model_id = $1 AND authority = 'models.dev')`, modelID).
		Scan(&exists); err != nil {
		return false, err
	}
	return exists, nil
}

func (a *LegacyAdapter) insertModel(ctx context.Context, slug, name, vendor, status, resolution string) (legacyTargetModel, error) {
	var vendorArg any
	if vendor != "" {
		vendorArg = vendor
	}
	var m legacyTargetModel
	err := a.db.QueryRow(ctx, `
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

func (a *LegacyAdapter) setModelMergedInto(ctx context.Context, modelID, targetID int64) (bool, error) {
	tag, err := a.db.Exec(ctx, `
		UPDATE models SET merged_into_id = $2, updated_at = now()
		WHERE id = $1 AND merged_into_id IS NULL AND id <> $2`, modelID, targetID)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

func (a *LegacyAdapter) modelMergedInto(ctx context.Context, modelID int64) (*int64, error) {
	var merged *int64
	if err := a.db.QueryRow(ctx, `SELECT merged_into_id FROM models WHERE id = $1`, modelID).Scan(&merged); err != nil {
		return nil, err
	}
	return merged, nil
}

func (a *LegacyAdapter) aliasModelIDs(ctx context.Context, alias string) ([]int64, error) {
	rows, err := a.db.Query(ctx, `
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

func (a *LegacyAdapter) insertModelAlias(ctx context.Context, alias string, modelID int64) (bool, error) {
	tag, err := a.db.Exec(ctx, `
		INSERT INTO model_aliases (alias, model_id) VALUES ($1, $2)
		ON CONFLICT (alias, model_id) DO NOTHING`, alias, modelID)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}
