-- 试迁作者身份（#844）的读写查询。
--
-- 只保存/返回试迁身份护栏与公开资料所需字段；不读取也不写入邮箱、密码哈希、
-- 验证码、会话或 IP。正式迁移的来源→目标映射由 #842 的 migration_records 维护。

-- name: GetTrialAuthorBySourceOldID :one
SELECT t.id, t.env, t.source, t.old_id, t.batch, t.account_id, t.user_id,
       t.username, t.display_name, t.state, t.created_at, t.updated_at, t.rolled_back_at,
       a.sub, a.status, a.role, a.previous_status, a.closed_at,
       COALESCE(p.username, '')::text AS profile_username,
       COALESCE(p.display_name, '')::text AS profile_display_name,
       u.sub AS user_sub,
       (SELECT count(*) FROM credentials c WHERE c.account_id = a.id)::bigint AS credential_count,
       (SELECT count(*) FROM account_emails e WHERE e.account_id = a.id)::bigint AS email_count,
       (SELECT count(*) FROM sessions s WHERE s.account_id = a.id)::bigint AS session_count,
       (SELECT count(*) FROM web_sessions ws WHERE ws.account_sub = a.sub)::bigint AS web_session_count
FROM trial_authors t
JOIN accounts a ON a.id = t.account_id
JOIN users u ON u.id = t.user_id
LEFT JOIN profiles p ON p.account_id = t.account_id
WHERE t.env = sqlc.arg(env) AND t.source = sqlc.arg(source) AND t.old_id = sqlc.arg(old_id);

-- name: GetTrialAuthorBySourceOldIDForUpdate :one
SELECT t.id, t.env, t.source, t.old_id, t.batch, t.account_id, t.user_id,
       t.username, t.display_name, t.state, t.created_at, t.updated_at, t.rolled_back_at,
       a.sub, a.status, a.role, a.previous_status, a.closed_at,
       COALESCE(p.username, '')::text AS profile_username,
       COALESCE(p.display_name, '')::text AS profile_display_name,
       u.sub AS user_sub,
       (SELECT count(*) FROM credentials c WHERE c.account_id = a.id)::bigint AS credential_count,
       (SELECT count(*) FROM account_emails e WHERE e.account_id = a.id)::bigint AS email_count,
       (SELECT count(*) FROM sessions s WHERE s.account_id = a.id)::bigint AS session_count,
       (SELECT count(*) FROM web_sessions ws WHERE ws.account_sub = a.sub)::bigint AS web_session_count,
       (SELECT count(*) FROM demos d WHERE d.author_id = t.user_id)::bigint AS demo_count
FROM trial_authors t
JOIN accounts a ON a.id = t.account_id
JOIN users u ON u.id = t.user_id
LEFT JOIN profiles p ON p.account_id = t.account_id
WHERE t.env = sqlc.arg(env) AND t.source = sqlc.arg(source) AND t.old_id = sqlc.arg(old_id)
FOR UPDATE OF t;

-- name: ListTrialAuthorsByBatchForUpdate :many
SELECT t.id, t.env, t.source, t.old_id, t.batch, t.account_id, t.user_id,
       t.username, t.display_name, t.state, t.created_at, t.updated_at, t.rolled_back_at,
       a.sub, a.status, a.role, a.previous_status, a.closed_at,
       COALESCE(p.username, '')::text AS profile_username,
       COALESCE(p.display_name, '')::text AS profile_display_name,
       u.sub AS user_sub,
       (SELECT count(*) FROM credentials c WHERE c.account_id = a.id)::bigint AS credential_count,
       (SELECT count(*) FROM account_emails e WHERE e.account_id = a.id)::bigint AS email_count,
       (SELECT count(*) FROM sessions s WHERE s.account_id = a.id)::bigint AS session_count,
       (SELECT count(*) FROM web_sessions ws WHERE ws.account_sub = a.sub)::bigint AS web_session_count,
       (SELECT count(*) FROM demos d WHERE d.author_id = t.user_id)::bigint AS demo_count
FROM trial_authors t
JOIN accounts a ON a.id = t.account_id
JOIN users u ON u.id = t.user_id
LEFT JOIN profiles p ON p.account_id = t.account_id
WHERE t.env = sqlc.arg(env) AND t.source = sqlc.arg(source) AND t.batch = sqlc.arg(batch)
ORDER BY t.old_id
FOR UPDATE OF t;

-- name: GetProfileAccountByUsername :one
SELECT p.account_id, p.username, p.display_name,
       a.sub, a.status, a.role,
       EXISTS (SELECT 1 FROM trial_authors t WHERE t.account_id = a.id)::bool AS is_trial
FROM profiles p
JOIN accounts a ON a.id = p.account_id
WHERE lower(p.username) = lower(sqlc.arg(username)::text);

-- name: CreateTrialAuthorAccount :one
INSERT INTO accounts (sub, status, role)
VALUES (sqlc.arg(sub), 'active', 'user')
RETURNING id, created_at;

-- name: CreateTrialAuthorRow :one
INSERT INTO trial_authors (env, source, old_id, batch, account_id, user_id, username, display_name)
VALUES (sqlc.arg(env), sqlc.arg(source), sqlc.arg(old_id), sqlc.arg(batch),
        sqlc.arg(account_id), sqlc.arg(user_id), sqlc.arg(username), sqlc.arg(display_name))
RETURNING id, created_at, updated_at;

-- name: UpdateTrialAuthorProfile :exec
UPDATE profiles
SET display_name = sqlc.arg(display_name), updated_at = now()
WHERE account_id = sqlc.arg(account_id);

-- name: UpdateTrialAuthorImported :exec
UPDATE trial_authors
SET display_name = sqlc.arg(display_name), batch = sqlc.arg(batch), updated_at = now()
WHERE id = sqlc.arg(id);

-- name: ReactivateTrialAuthorAccount :execrows
UPDATE accounts
SET status = 'active', previous_status = NULL, updated_at = now()
WHERE id = sqlc.arg(account_id)
  AND status = 'suspended'
  AND previous_status = 'active'
  AND role = 'user'
  AND closed_at IS NULL;

-- name: MarkTrialAuthorActive :execrows
UPDATE trial_authors
SET state = 'active', rolled_back_at = NULL, display_name = sqlc.arg(display_name),
    batch = sqlc.arg(batch), updated_at = now()
WHERE id = sqlc.arg(id) AND state = 'rolled_back';

-- name: SuspendTrialAuthorAccount :execrows
UPDATE accounts
SET status = 'suspended', previous_status = 'active', updated_at = now()
WHERE id = sqlc.arg(account_id)
  AND status = 'active'
  AND previous_status IS NULL
  AND role = 'user'
  AND closed_at IS NULL;

-- name: MarkTrialAuthorRolledBack :execrows
UPDATE trial_authors
SET state = 'rolled_back', rolled_back_at = now(), updated_at = now()
WHERE id = sqlc.arg(id) AND state = 'active';
