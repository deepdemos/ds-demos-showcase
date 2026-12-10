-- 审计日志读取（#429 / 治理域 §8.4）。只读：查询本身不写审计行（GOV-018）。

-- name: ListAdminAudit :many
-- 管理端审计列表：按创建时间倒序；actor 名称走 profiles，账号删除后 FK 置空，
-- 所以 LEFT JOIN 不能省。筛选条件全部可选，空值 = 不过滤。
SELECT l.id, l.actor_type, l.actor_id, l.actor_role,
       COALESCE(NULLIF(p.display_name, ''), p.username, '')::text AS actor_name,
       l.action, l.entity_type, l.entity_id,
       l.before, l.after, l.reason, l.batch_id, l.request_id, l.created_at
FROM audit_log l
LEFT JOIN accounts a ON a.id = l.actor_id
LEFT JOIN profiles p ON p.account_id = a.id
WHERE (sqlc.narg('entity_type')::text IS NULL OR l.entity_type = sqlc.narg('entity_type')::text)
  AND (sqlc.narg('entity_id')::bigint IS NULL OR l.entity_id = sqlc.narg('entity_id')::bigint)
  AND (sqlc.narg('action')::text IS NULL OR l.action = sqlc.narg('action')::text)
  AND (sqlc.narg('actor_id')::bigint IS NULL OR l.actor_id = sqlc.narg('actor_id')::bigint)
  AND (sqlc.narg('batch_id')::uuid IS NULL OR l.batch_id = sqlc.narg('batch_id')::uuid)
  AND (sqlc.narg('from_time')::timestamptz IS NULL OR l.created_at >= sqlc.narg('from_time')::timestamptz)
  AND (sqlc.narg('to_time')::timestamptz IS NULL OR l.created_at <= sqlc.narg('to_time')::timestamptz)
  AND (sqlc.narg('reason')::text IS NULL
       OR strpos(lower(l.reason), lower(sqlc.narg('reason')::text)) > 0)
ORDER BY l.created_at DESC, l.id DESC
LIMIT sqlc.arg('row_limit') OFFSET sqlc.arg('row_offset');

-- name: CountAdminAudit :one
-- 与 ListAdminAudit 同一组筛选条件；两处必须一起改。
SELECT count(*)::bigint AS total
FROM audit_log l
WHERE (sqlc.narg('entity_type')::text IS NULL OR l.entity_type = sqlc.narg('entity_type')::text)
  AND (sqlc.narg('entity_id')::bigint IS NULL OR l.entity_id = sqlc.narg('entity_id')::bigint)
  AND (sqlc.narg('action')::text IS NULL OR l.action = sqlc.narg('action')::text)
  AND (sqlc.narg('actor_id')::bigint IS NULL OR l.actor_id = sqlc.narg('actor_id')::bigint)
  AND (sqlc.narg('batch_id')::uuid IS NULL OR l.batch_id = sqlc.narg('batch_id')::uuid)
  AND (sqlc.narg('from_time')::timestamptz IS NULL OR l.created_at >= sqlc.narg('from_time')::timestamptz)
  AND (sqlc.narg('to_time')::timestamptz IS NULL OR l.created_at <= sqlc.narg('to_time')::timestamptz)
  AND (sqlc.narg('reason')::text IS NULL
       OR strpos(lower(l.reason), lower(sqlc.narg('reason')::text)) > 0);

-- name: ListAuditActionCatalog :many
SELECT key, description, is_active FROM audit_actions ORDER BY is_active DESC, key;

-- name: ListAuditEntityTypeCatalog :many
SELECT key, description, table_name, route_template, is_active
FROM audit_entity_types
ORDER BY is_active DESC, key;
