-- 迁移账本查询（#842）。账本表结构见 db/migrations/0053_migration_ledger.sql。
-- 工具本身不写 audit_log、不新增权限键；这些查询只服务迁移 CLI 的预演/导入/校验/回滚。

-- name: GetMigrationTargetIdentity :one
SELECT env, target_id, updated_at
FROM migration_target_identity
WHERE singleton;

-- name: GetMigrationBatch :one
SELECT id, env, source, batch, manifest_sha256, allowlist_version, source_captured_at,
       recovery_point_ref, recovery_point_sha256, status, report, started_at, finished_at, updated_at
FROM migration_batches
WHERE env = @env AND source = @source AND batch = @batch;

-- name: InsertMigrationBatch :one
INSERT INTO migration_batches (
    env, source, batch, manifest_sha256, allowlist_version, source_captured_at,
    recovery_point_ref, recovery_point_sha256, status, report
) VALUES (
    @env, @source, @batch, @manifest_sha256, @allowlist_version, @source_captured_at,
    @recovery_point_ref, @recovery_point_sha256, @status, @report::jsonb
)
RETURNING id;

-- name: UpdateMigrationBatchStatus :exec
UPDATE migration_batches
SET status = @status,
    report = @report::jsonb,
    finished_at = @finished_at,
    updated_at = now()
WHERE id = @id;

-- name: GetMigrationRecord :one
SELECT id, env, source, entity_type, old_id, new_id, version, content_digest, target_digest,
       batch, created_by_batch, state, protected, metadata, created_at, updated_at
FROM migration_records
WHERE env = @env AND source = @source AND entity_type = @entity_type AND old_id = @old_id;

-- name: ListMigrationRecords :many
SELECT id, env, source, entity_type, old_id, new_id, version, content_digest, target_digest,
       batch, created_by_batch, state, protected, metadata, created_at, updated_at
FROM migration_records
WHERE env = @env AND source = @source AND entity_type = @entity_type
ORDER BY old_id;

-- name: UpsertMigrationRecord :one
INSERT INTO migration_records (
    env, source, entity_type, old_id, new_id, version, content_digest, target_digest,
    batch, created_by_batch, state, protected, metadata
) VALUES (
    @env, @source, @entity_type, @old_id, @new_id, @version, @content_digest, @target_digest,
    @batch, @created_by_batch, @state, @protected, @metadata::jsonb
)
ON CONFLICT (env, source, entity_type, old_id) DO UPDATE SET
    new_id = EXCLUDED.new_id,
    version = EXCLUDED.version,
    content_digest = EXCLUDED.content_digest,
    target_digest = EXCLUDED.target_digest,
    batch = EXCLUDED.batch,
    created_by_batch = EXCLUDED.created_by_batch,
    state = EXCLUDED.state,
    protected = EXCLUDED.protected,
    metadata = EXCLUDED.metadata,
    updated_at = now()
RETURNING id;

-- name: GetMigrationChange :one
SELECT id, batch_id, env, source, entity_type, old_id, new_id, action, status, reason, error,
       target_digest_before, target_digest_after, content_digest_before, content_digest_after,
       version_before, version_after, batch_before, target_before, target_after, created_at, updated_at
FROM migration_changes
WHERE batch_id = @batch_id AND entity_type = @entity_type AND old_id = @old_id AND action = @action;

-- name: UpsertMigrationChange :one
INSERT INTO migration_changes (
    batch_id, env, source, entity_type, old_id, new_id, action, status, reason, error,
    target_digest_before, target_digest_after, content_digest_before, content_digest_after,
    version_before, version_after, batch_before, target_before, target_after
) VALUES (
    @batch_id, @env, @source, @entity_type, @old_id, @new_id, @action, @status, @reason, @error,
    @target_digest_before, @target_digest_after, @content_digest_before, @content_digest_after,
    @version_before, @version_after, @batch_before, @target_before::jsonb, @target_after::jsonb
)
ON CONFLICT (batch_id, entity_type, old_id, action) DO UPDATE SET
    new_id = EXCLUDED.new_id,
    status = EXCLUDED.status,
    reason = EXCLUDED.reason,
    error = EXCLUDED.error,
    target_digest_before = EXCLUDED.target_digest_before,
    target_digest_after = EXCLUDED.target_digest_after,
    content_digest_before = EXCLUDED.content_digest_before,
    content_digest_after = EXCLUDED.content_digest_after,
    version_before = EXCLUDED.version_before,
    version_after = EXCLUDED.version_after,
    batch_before = EXCLUDED.batch_before,
    target_before = EXCLUDED.target_before,
    target_after = EXCLUDED.target_after,
    updated_at = now()
RETURNING id;

-- name: ListMigrationChangesByBatch :many
SELECT id, batch_id, env, source, entity_type, old_id, new_id, action, status, reason, error,
       target_digest_before, target_digest_after, content_digest_before, content_digest_after,
       version_before, version_after, batch_before, target_before, target_after, created_at, updated_at
FROM migration_changes
WHERE batch_id = @batch_id
ORDER BY old_id, action;

-- name: ListMigrationChangesForRollback :many
SELECT id, batch_id, env, source, entity_type, old_id, new_id, action, status, reason, error,
       target_digest_before, target_digest_after, content_digest_before, content_digest_after,
       version_before, version_after, batch_before, target_before, target_after, created_at, updated_at
FROM migration_changes
WHERE batch_id = @batch_id AND action IN ('create', 'update') AND status = 'applied'
ORDER BY old_id, action;

-- name: ListMigrationFileRefs :many
SELECT id, env, source, entity_type, old_id, batch, sha256, storage_path, size, role, created_at
FROM migration_file_refs
WHERE env = @env AND source = @source AND entity_type = @entity_type AND old_id = @old_id
ORDER BY storage_path;

-- name: DeleteMigrationFileRefs :exec
DELETE FROM migration_file_refs
WHERE env = @env AND source = @source AND entity_type = @entity_type AND old_id = @old_id;

-- name: InsertMigrationFileRef :exec
INSERT INTO migration_file_refs (
    env, source, entity_type, old_id, batch, sha256, storage_path, size, role
) VALUES (
    @env, @source, @entity_type, @old_id, @batch, @sha256, @storage_path, @size, @role
)
ON CONFLICT (env, source, entity_type, old_id, storage_path) DO UPDATE SET
    batch = EXCLUDED.batch,
    sha256 = EXCLUDED.sha256,
    size = EXCLUDED.size,
    role = EXCLUDED.role;

-- name: CountMigrationFileRefsByPath :one
SELECT count(*)::bigint
FROM migration_file_refs
WHERE env = @env AND storage_path = @storage_path AND sha256 = @sha256;

-- name: ListRollbackBeforeImageFiles :many
-- 仍可回滚的更新前快照文件：active 记录上已应用且尚未被回滚（版本恢复会使其自然失效）的 update target_before。
SELECT DISTINCT
       (file.value->>'storagePath')::text AS storage_path,
       (file.value->>'sha256')::text AS sha256
FROM migration_changes c
JOIN migration_records r
  ON r.env = c.env AND r.source = c.source
 AND r.entity_type = c.entity_type AND r.old_id = c.old_id
CROSS JOIN LATERAL jsonb_array_elements(
    CASE
        WHEN jsonb_typeof(c.target_before) = 'object' AND jsonb_typeof(c.target_before->'files') = 'array'
            THEN c.target_before->'files'
        ELSE '[]'::jsonb
    END
) AS file(value)
WHERE c.env = @env
  AND c.source = @source
  AND c.action = 'update'
  AND c.status = 'applied'
  AND r.state = 'active'
  AND NOT r.protected
  AND c.version_after > 0
  AND c.version_after <= r.version
  AND NULLIF(file.value->>'storagePath', '') IS NOT NULL
  AND NULLIF(file.value->>'sha256', '') IS NOT NULL;
