-- name: LockAdminUserChange :many
-- 统一按账号 ID 取锁，避免两个管理员同时互降时以相反顺序持锁。
SELECT id, role, status, previous_status
FROM accounts
WHERE (role = 'admin' AND status = 'active')
   OR id IN (sqlc.arg(actor_id), sqlc.arg(target_id))
ORDER BY id
FOR UPDATE;

-- name: GetAdminUser :one
SELECT a.id, p.username, p.display_name, a.role, a.status, a.previous_status,
       a.updated_at, COALESCE(last_status.reason, '')::text AS status_reason
FROM accounts a
JOIN profiles p ON p.account_id = a.id
LEFT JOIN LATERAL (
    SELECT reason
    FROM audit_log
    WHERE entity_type = 'account' AND entity_id = a.id AND action = 'status_set'
    ORDER BY id DESC
    LIMIT 1
) last_status ON true
WHERE a.id = $1;

-- name: ListAdminUsers :many
SELECT a.id, p.username, p.display_name, a.role, a.status, a.previous_status,
       a.updated_at, COALESCE(last_status.reason, '')::text AS status_reason
FROM accounts a
JOIN profiles p ON p.account_id = a.id
LEFT JOIN LATERAL (
    SELECT reason
    FROM audit_log
    WHERE entity_type = 'account' AND entity_id = a.id AND action = 'status_set'
    ORDER BY id DESC
    LIMIT 1
) last_status ON true
WHERE strpos(lower(p.username), lower(sqlc.arg(search)::text)) > 0
   OR strpos(lower(p.display_name), lower(sqlc.arg(search)::text)) > 0
ORDER BY a.id DESC
LIMIT sqlc.arg(row_limit)::int OFFSET sqlc.arg(row_offset)::bigint;

-- name: CountAdminUsers :one
SELECT count(*)
FROM profiles
WHERE strpos(lower(username), lower(sqlc.arg(search)::text)) > 0
   OR strpos(lower(display_name), lower(sqlc.arg(search)::text)) > 0;

-- name: SetAdminUserStatus :exec
UPDATE accounts
SET status = sqlc.arg(status), previous_status = sqlc.narg(previous_status), updated_at = now()
WHERE id = sqlc.arg(id);
