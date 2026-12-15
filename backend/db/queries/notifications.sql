-- 通知域（#437 / NTF-001 – NTF-008）。

-- name: GetDemoNotifyTarget :one
-- 通知接收者：作品作者对应的账号。作者注销后 account 为空，调用方跳过。
SELECT d.slug,
       COALESCE(d.title, '')::text AS title,
       ac.id AS account_id
FROM demos d
JOIN users u ON u.id = d.author_id
LEFT JOIN accounts ac ON ac.sub = u.sub
WHERE d.slug = @slug;

-- name: InsertNotification :exec
-- payload 是事件自己的数据（reason / score），由调用方序列化。
--
-- 对象用「类型 + 键 + 快照标题」写，不存外键（NTF-007）。作品类事件把 slug 与标题写进
-- object_key / object_title；模型与提案同理，库结构不要求「每条通知都得挂一件作品」
-- 兼容期内作品通知继续双写 demo_slug / demo_title，供滚动发布与回滚的旧实例读取。
INSERT INTO notifications (
    account_id, kind, object_type, object_key, object_title, demo_slug, demo_title, payload
)
VALUES (
    @account_id, @kind, @object_type, @object_key, @object_title,
    CASE WHEN @object_type = 'demo' THEN @object_key ELSE NULL END,
    CASE WHEN @object_type = 'demo' THEN @object_title ELSE NULL END,
    @payload::jsonb
);

-- name: ListNotifications :many
-- accessible：对象当前是否可访问。判据**按对象类型分支**：
--   · 作品（demo）：只有在公开视图 demo_public_demos 里才算可访问（软删 / 下架 / 擦除后 false）。
--   · 非作品（model / proposal）：**不套**作品可见性——它们的读取入口由各自域决定，
--     当前过渡口径是「对象键在就算可访问」；各域的判据落地时在这里加分支。
-- 新实例只读对象快照三列；旧的作品列仅用于兼容滚动发布与回滚。
SELECT n.id,
       n.kind,
       n.object_type,
       n.object_key,
       n.object_title,
       n.payload,
       n.read_at,
       n.created_at,
       (CASE
           WHEN n.object_type = 'demo' THEN EXISTS (
               SELECT 1 FROM demos d
               JOIN demo_public_demos p ON p.demo_id = d.id
               WHERE d.slug = n.object_key
           )
           ELSE n.object_key <> ''
       END)::boolean AS accessible
FROM notifications n
WHERE n.account_id = @account_id
ORDER BY n.created_at DESC, n.id DESC
LIMIT @row_limit OFFSET @row_offset;

-- name: CountNotifications :one
SELECT count(*)::bigint AS total
FROM notifications
WHERE account_id = @account_id;

-- name: CountUnreadNotifications :one
SELECT count(*)::bigint AS total
FROM notifications
WHERE account_id = @account_id AND read_at IS NULL;

-- name: MarkNotificationRead :execrows
-- 只认自己的；已经读过也是 0 行，调用方照样 204（幂等）。
UPDATE notifications
SET read_at = now()
WHERE id = @id AND account_id = @account_id AND read_at IS NULL;

-- name: MarkAllNotificationsRead :execrows
UPDATE notifications
SET read_at = now()
WHERE account_id = @account_id AND read_at IS NULL;

-- name: GetNotificationRetentionDays :one
-- 按账号计算有效保留天数 = LEAST(站点生效值, 用户生效值)（#796 / NTF-008）。
-- 两级都走「值行 COALESCE 注册表默认值」，默认值只在 setting_keys（缺省 90 天）；
-- 管理员调小站点值不回溯已有用户偏好，读时取较小值，用户偏好不得延长站点上限。
SELECT LEAST(
    (COALESCE(s.value, sk.default_value) #>> '{}')::numeric,
    (COALESCE(p.value, uk.default_value) #>> '{}')::numeric
)::text AS raw
FROM setting_keys sk
JOIN setting_keys uk
  ON uk.key = sk.key
 AND uk.scope = 'user'
 AND uk.value_type = 'number'
LEFT JOIN site_settings s
  ON s.key = sk.key
 AND s.scope = 'site'
LEFT JOIN user_preferences p
  ON p.key = uk.key
 AND p.account_id = @account_id
 AND p.scope = 'user'
WHERE sk.key = 'notify.retention_days'
  AND sk.scope = 'site'
  AND sk.value_type = 'number';

-- name: DeleteExpiredNotifications :execrows
-- 读时清理：保留天数由调用方按账号取「站点与用户有效保留期的较小值」传入。
DELETE FROM notifications
WHERE account_id = @account_id
  AND created_at < now() - make_interval(days => @days::int);


-- name: GetNotificationReadAt :one
-- 单项已读 0 行时区分「已经读过」与「不是自己的 / 不存在」：前者 204，后者 404。
SELECT read_at
FROM notifications
WHERE id = @id AND account_id = @account_id;
