-- 站内反馈（#522）。一表一语义：不塞进 proposals / demo_appeals。

-- name: LockFeedbackAccount :one
-- 同账号提交串行化。等锁结束后，下一条查询才能看到前一次已提交的反馈。
SELECT id FROM accounts WHERE id = @account_id FOR NO KEY UPDATE;

-- name: FeedbackQuotaReached :one
SELECT (count(*) FILTER (WHERE created_at > statement_timestamp() - interval '1 hour') >= 5
        OR count(*) >= 20)::boolean AS reached
FROM feedbacks
WHERE account_id = @account_id AND created_at > statement_timestamp() - interval '24 hours';

-- name: CreateFeedback :one
-- 提交只要求登录：account_id 由会话给出，不接受请求体自报。
INSERT INTO feedbacks (account_id, body, created_at)
VALUES (@account_id, @body, statement_timestamp())
RETURNING id, status, created_at;

-- name: CountAdminFeedbacks :one
SELECT count(*)::bigint AS total
FROM feedbacks
WHERE status = @status;

-- name: ListAdminFeedbacks :many
-- 管理员列表：默认 open，按提交时间正序（先来先处理，与申诉列表同一口径）。
-- 带提交人 / 处理人显示名：已裁决的行不该是一条看不见去向的记录。
-- handled_by 指 users.id，显示名要再经 users.sub → accounts.id 才落到 profiles。
SELECT f.id,
       f.body,
       f.status,
       f.created_at,
       f.handled_at,
       COALESCE(NULLIF(p.display_name, ''), p.username, '')::text AS author_name,
       COALESCE(NULLIF(hp.display_name, ''), hp.username, '')::text AS handler_name
FROM feedbacks f
LEFT JOIN accounts ac ON ac.id = f.account_id AND ac.status <> 'deleted'
LEFT JOIN profiles p ON p.account_id = ac.id
LEFT JOIN users hu ON hu.id = f.handled_by
LEFT JOIN accounts hac ON hac.sub = hu.sub AND hac.status <> 'deleted'
LEFT JOIN profiles hp ON hp.account_id = hac.id
WHERE f.status = @status
ORDER BY f.created_at ASC, f.id ASC
LIMIT @row_limit OFFSET @row_offset;

-- name: GetFeedbackForReview :one
SELECT id, account_id, status, created_at
FROM feedbacks
WHERE id = @id;

-- name: DecideFeedback :one
-- 条件里要求仍是 open：并发裁决时 0 行，调用方回 409 而不是把后一次覆盖前一次。
-- handled_at 由库给（now()），与 demo_appeals 的 reviewed_at 同一口径。
UPDATE feedbacks
SET status = @status,
    handled_by = @handled_by,
    handled_at = now()
WHERE id = @id
  AND status = 'open'
RETURNING id, account_id;
