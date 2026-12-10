-- name: ListDemoRuntimeGrants :many
SELECT c.key, c.is_active, c.needs_review, c.quota_default, g.granted_by
FROM demo_grants g
JOIN demo_capabilities c ON c.key = g.capability
WHERE g.demo_id = $1 AND g.revoked_at IS NULL
ORDER BY c.key;

-- name: ConsumeDemoRuntimeUsage :one
INSERT INTO demo_usage (demo_id, capability, window_kind, window_start, count)
VALUES ($1, $2, $3, $4, 1)
ON CONFLICT (demo_id, capability, window_kind, window_start)
DO UPDATE SET count = demo_usage.count + 1
WHERE demo_usage.count < sqlc.arg(quota_limit)::bigint
RETURNING count;

-- name: GetDemoRuntimeIdentity :one
SELECT p.username, p.display_name, av.url AS avatar_url
FROM accounts a
JOIN profiles p ON p.account_id = a.id
LEFT JOIN avatars av ON av.account_id = a.id
WHERE a.sub = $1 AND a.status = 'active';
