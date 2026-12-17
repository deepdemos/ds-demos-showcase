-- 身份域：会话查询。这一刀只有「我是谁」，建账号与会话在下一刀。

-- name: GetMeBySession :one
-- 会话有效性一次判完：没过期、没被吊销、账号还在且没注销。其余 status 一律放行——
-- 被封/待验证的账号也要能读出自己；但 deleted 例外，会话必须失效，不能靠注销流程兜底。
SELECT a.id,
       u.id AS user_id,
       a.sub,
       p.username,
       p.display_name,
       e.email,
       a.role,
       a.status,
       a.level,
       a.created_at
FROM web_sessions s
JOIN accounts a ON a.sub = s.account_sub
-- users 是 demo 站的投影表：业务列（demos.author_id 等）用它的 id，
-- 身份的东西一律留在 accounts。两者靠 sub 对齐。
JOIN users u ON u.sub = a.sub
JOIN profiles p ON p.account_id = a.id
JOIN account_emails e ON e.account_id = a.id AND e.is_primary
WHERE s.id = $1
  AND s.revoked_at IS NULL
  AND s.expires_at > now()
  AND a.status <> 'deleted';

-- ===== 注册（一事务六张表）=====

-- name: CreateAccount :one
-- 新账号一律 `pending`：邮箱还没证明过属于本人，所以既不能登录，也不能投稿。
-- 表上 default 就是 pending，这里仍显式写出——读这一行的人不该去翻 schema 才知道。
INSERT INTO accounts (sub, status, role)
VALUES ($1, 'pending', 'user')
RETURNING id, created_at;

-- name: CreateProfile :exec
INSERT INTO profiles (account_id, username, display_name)
VALUES ($1, $2, $3);

-- name: CreatePrimaryEmail :exec
INSERT INTO account_emails (account_id, email, is_primary, verified_at)
VALUES ($1, $2, true, NULL);

-- name: CreatePasswordCredential :exec
INSERT INTO credentials (account_id, kind, identifier, secret_hash)
VALUES ($1, 'password', '', $2);

-- name: CreateWebSession :exec
-- 不写 expires_at：表上有 DEFAULT now() + interval '30 days'。绝对寿命只有那一个来源，
-- 在 Go 里再写一份就等于两个数字迟早对不上（运行手册 §3 记的是这条线的 anchor）。
INSERT INTO web_sessions (id, account_sub, username, display_name, role, status, verified_at)
VALUES ($1, $2, $3, $4, $5, $6, now());

-- ===== 登录 / 登出 =====

-- name: GetLoginByEmail :one
-- 登录标识是邮箱或用户名，先按邮箱找，找不到再按用户名——两条分开查是为了避免
-- 「某人的用户名恰好等于另一个人的邮箱」时命中错的那个人。
SELECT a.id, a.sub, a.status, a.role, a.level, a.created_at,
       p.username, p.display_name, e.email, c.secret_hash
FROM accounts a
JOIN profiles p ON p.account_id = a.id
JOIN account_emails e ON e.account_id = a.id AND e.is_primary
JOIN credentials c ON c.account_id = a.id AND c.kind = 'password'
WHERE lower(e.email) = lower($1);

-- name: GetLoginByUsername :one
SELECT a.id, a.sub, a.status, a.role, a.level, a.created_at,
       p.username, p.display_name, e.email, c.secret_hash
FROM accounts a
JOIN profiles p ON p.account_id = a.id
JOIN account_emails e ON e.account_id = a.id AND e.is_primary
JOIN credentials c ON c.account_id = a.id AND c.kind = 'password'
WHERE lower(p.username) = lower($1);

-- name: RevokeWebSession :exec
UPDATE web_sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL;

-- ===== 登录限流（身份域 §11.3）=====

-- name: CountLoginFailures :one
-- 三层各自的窗口必须写在**各自的 FILTER 里**，不能写在外层 WHERE。
--
-- 旧写法外层 `created_at > now() - interval '10 minutes'` 会把内层的
-- 「1 小时」压成「10 分钟」，于是 `ip_fails_hour` 实际是「200 次/10 分钟」——
-- 不是设计要的「200 次/小时」，而且更严，会误伤正常用户。外层只能筛最宽的那个
-- 窗口（1 小时），每一档在 FILTER 里再收窄。
--
-- account_id 传 NULL 时账号维度恒为 0（`account_id = NULL` 不成立），
-- IP 维度照常计数——这正是「无效邮箱也要被 IP 层看到」的实现方式。
--
-- kind = 'login'：发验证码的记录同表但不算登录失败，不能混进来。
SELECT
    count(*) FILTER (
        WHERE account_id = sqlc.narg(account_id)::bigint
          AND ip_hash = sqlc.arg(ip_hash)::text
          AND created_at > now() - interval '10 minutes'
    )::int AS account_ip_fails,
    count(*) FILTER (
        WHERE ip_hash = sqlc.arg(ip_hash)::text
          AND created_at > now() - interval '10 minutes'
    )::int AS ip_fails,
    count(*) FILTER (
        WHERE ip_hash = sqlc.arg(ip_hash)::text
          AND created_at > now() - interval '1 hour'
    )::int AS ip_fails_hour
FROM login_attempts
WHERE succeeded = false
  AND kind = 'login'
  AND created_at > now() - interval '1 hour';

-- name: RecordLoginAttempt :exec
-- identifier_hash 是「用户输进来的那个标识符」的 HMAC，与账号存不存在无关。
-- 第②层按它计数，所以对着不存在的邮箱撞库同样会被拦住。
--
-- kind 把「登录失败」与「发了一封验证码」分开：两者同表，但前者算失败、后者不算。
-- 混在一起的话，正常用户连要两次码就会触发第①层的锁定。
INSERT INTO login_attempts (ip_hash, account_id, identifier_hash, succeeded, kind)
VALUES (sqlc.arg(ip_hash), sqlc.narg(account_id), sqlc.narg(identifier_hash), sqlc.arg(succeeded), sqlc.arg(kind));

-- name: CountEmailCodeSends :one
-- 发码配额：同一个 IP 一小时内发了多少封。
--
-- 它挡的是「换着邮箱把站点当邮件炮台」，不是挡某个人收不到信——后者由
-- kernel 里按 (purpose, identifier) 的 1/分 5/时 管。两层各管一件事。
SELECT count(*)::int AS sends
FROM login_attempts
WHERE kind = 'email_code'
  AND ip_hash = sqlc.arg(ip_hash)::text
  AND created_at > now() - interval '1 hour';

-- name: CountIdentifierFailures :one
-- 第②层（身份域 §11.3）：同一标识符 10 分钟内失败次数，成功登录后清零。
-- 不区分账号是否存在——这正是「无效邮箱也要被要求验证码」的实现。
-- last_ok 必须也带 kind = 'login'：发码记录同样是 succeeded=true，
-- 不筛的话「刚刚发过一封验证码」会被当成「刚刚登录成功」，把之前 5 次失败
-- 一起清零，第②层就永远触发不了。
WITH last_ok AS (
    SELECT COALESCE(max(created_at), '-infinity'::timestamptz) AS at
    FROM login_attempts
    WHERE identifier_hash = sqlc.arg(identifier_hash)::text
      AND succeeded
      AND kind = 'login'
)
SELECT count(*) FILTER (WHERE created_at > last_ok.at)::int AS fails
FROM login_attempts, last_ok
WHERE succeeded = false
  AND kind = 'login'
  AND identifier_hash = sqlc.arg(identifier_hash)::text
  AND created_at > now() - interval '10 minutes';

-- name: PurgeLoginAttempts :exec
DELETE FROM login_attempts WHERE created_at < now() - interval '1 hour';

-- ===== 密码重置 =====

-- name: GetPasswordResetTarget :one
-- 找回密码只认**邮箱**，不认用户名：用户名是公开的，拿它发起重置等于给攻击者
-- 一个「只要知道昵称就能骚扰到人」的入口。
SELECT a.id, a.sub, a.status, p.username, p.display_name, e.email
FROM accounts a
JOIN profiles p ON p.account_id = a.id
JOIN account_emails e ON e.account_id = a.id AND e.is_primary
JOIN credentials c ON c.account_id = a.id AND c.kind = 'password'
WHERE lower(e.email) = lower($1);

-- name: UpdatePasswordHash :one
-- 同时写 rotated_at：这两件事必须同一个事务，否则会出现「密码换了但旧会话还有效」
-- 或者「会话被踢了但密码没换成」的中间态。
--
-- 把 rotated_at 用 RETURNING 带回来，而不是更新后再 SELECT 一次：两句话之间
-- 别人也可能改这一行，读回来的就不一定是本次写入的那个时刻了。
UPDATE credentials
SET secret_hash = $2,
    rotated_at  = now(),
    last_used_at = now()
WHERE account_id = $1 AND kind = 'password'
RETURNING rotated_at;

-- name: RevokeSessionsBefore :execrows
-- 撤销这个账号在 $2 之前签发的全部会话。$2 是刚写下的 rotated_at，
-- 所以本次重置自己新发的会话（created_at 更晚）不受影响。
UPDATE web_sessions
SET revoked_at = now()
WHERE account_sub = $1
  AND revoked_at IS NULL
  AND created_at < $2;

-- name: CreateUser :one
-- demo 站的投影行：只带 sub，业务外键指向它的 id。
-- 与 accounts 同一个事务里建，生命周期一致。
INSERT INTO users (sub) VALUES ($1)
RETURNING id, sub;

-- name: GetAccountByEmail :one
-- 运维命令（cmd/admin-grant）用：按邮箱找账号。
-- 邮箱在 account_emails（一个账号可以有多个），uq_account_emails_email 保证极小写唯一，
-- 所以这里最多命中一个账号，不需要再挑 primary。
-- 注意：不 JOIN accounts.role 的取值域——role 列没有外键，合法性由 RoleExists 单独查。
SELECT a.id, a.sub, a.role, a.status, p.username, p.display_name
FROM accounts a
JOIN account_emails e ON e.account_id = a.id
JOIN profiles p ON p.account_id = a.id
WHERE lower(e.email) = lower(@email::text);

-- name: SetAccountRole :exec
-- accounts.role 没有外键指向 roles（两域同库但刻意不加），所以调用方必须先
-- 用 RoleExists 确认这个角色是登记过的；否则一个拼错的角色名会安静地留在库里，
-- 表现为「这个人什么权限都没有」而不是「配置错了」。
UPDATE accounts
SET role = @role::text, updated_at = now()
WHERE id = @id;

-- name: RoleExists :one
SELECT EXISTS (SELECT 1 FROM roles WHERE key = @key::text)::bool AS exists;

-- ===== 邮箱验证（issue #169）=====

-- name: GetAccountForVerification :one
-- 按邮箱找账号，并带回「已经验证过没有」。
-- 只取一列 verified_at 而不取 emails 全部：这个查询只服务于「能不能验」，别的不需要。
SELECT a.id,
       a.sub,
       a.status,
       p.username,
       p.display_name,
       e.email,
       e.verified_at
FROM accounts a
JOIN profiles p ON p.account_id = a.id
JOIN account_emails e ON e.account_id = a.id
WHERE lower(e.email) = lower(@email::text);

-- name: MarkEmailVerified :exec
-- 只标主邮箱那一行；同一账号若有多条邮箱（未来可能加），验证的是被请求的那一条。
UPDATE account_emails
SET verified_at = now()
WHERE account_id = @account_id
  AND lower(email) = lower(@email::text);

-- name: ActivatePendingAccount :exec
-- 只从 pending 转 active：已验证过的账号重复调用不该把它从 suspended 拉回 active。
UPDATE accounts
SET status = 'active', updated_at = now()
WHERE id = @id AND status = 'pending';

-- ---------- 提权审计（治理域 §5.2）----------

-- name: InsertRoleSetAudit :exec
-- 提权是「能把整个站拆掉」的那一类动作，必须留痕。
--
-- actor_type 写 `system` 而不是 `user`：这条记录来自运维命令，运行者没有会话。
-- 硬塞一个 user 身份等于伪造 actor——审计表里宁可写「系统做的」，
-- 也不能写一个「看起来像某个人点的」。
INSERT INTO audit_log (actor_type, actor_id, actor_role, action,
                       entity_type, entity_id, before, after, reason)
VALUES ('system', NULL, 'system', 'role_set',
        'account', sqlc.arg(entity_id), sqlc.arg(before), sqlc.arg(after), sqlc.arg(reason));

-- name: ListPermissionsByRole :many
-- 角色 → 权限键。会话接口用它把权限摊平给前端（IA §7.2：按权限键判，不按角色字符串）。
-- 排序固定，测试与前端都靠它；emit_empty_slices 保证没有权限时是空切片而不是 nil。
SELECT permission_key
FROM role_permissions
WHERE role_key = $1
ORDER BY permission_key;

-- ===== 注销账号（治理域 §7.3 / 数据生命周期 §5.2）=====

-- name: LockEmailHmac :exec
-- 注销与注册在同一把 advisory lock 上排队：否则「清掉旧哈希」与「检查哈希是否已占用」
-- 会交错，同一邮箱能在前一秒注销、后一秒重新建号，而旧哈希的擦除核验对象已经错位。
-- 键用 email_hmac 而不是明文邮箱——锁的名字也不该带 PII。
SELECT pg_advisory_xact_lock(hashtextextended(@email_hmac::text, 0));

-- name: EmailHmacTaken :one
-- 只可能是「已注销且哈希尚未被擦除核验清空」的账号。active 账号平时不写
-- email_hmac，同邮箱的重复注册由 account_emails 的唯一索引挡。
SELECT EXISTS (
    SELECT 1 FROM accounts WHERE email_hmac = @email_hmac::text
)::bool AS taken;

-- name: GetAccountForSelfDeletion :one
-- 会话有效性一次判完；返回 primary 邮箱与头像 URL 供同一事务后续使用。
-- 邮箱取 `is_primary DESC` 而不是 JOIN primary：历史数据缺 primary 时也该能注销。
-- `FOR UPDATE OF a` 只锁账号行，不锁会话——注销期间并发的登出不该被阻塞。
SELECT a.id,
       a.sub,
       a.status,
       a.role,
       COALESCE((SELECT e.email
                 FROM account_emails e
                 WHERE e.account_id = a.id
                 ORDER BY e.is_primary DESC, e.id
                 LIMIT 1), '')::text AS email,
       COALESCE((SELECT av.url FROM avatars av WHERE av.account_id = a.id), '')::text AS avatar_url
FROM web_sessions ws
JOIN accounts a ON a.sub = ws.account_sub
WHERE ws.id = @session_id::text
  AND ws.revoked_at IS NULL
  AND ws.expires_at > now()
FOR UPDATE OF a;

-- name: ClearEmailHmac :exec
-- 注销时先释放同邮箱上一轮留下的哈希：唯一索引不允许两行同时持有同一个邮箱键。
-- 正常情况下最多命中一行（前一个已注销账号，尚未做擦除核验）。
UPDATE accounts
SET email_hmac = NULL
WHERE email_hmac = @email_hmac::text;

-- name: MarkAccountDeleted :execrows
-- 只允许 active → deleted（标准对象 §ST-1 第 6 条边）。状态不是 active 时
-- 影响行数为 0，调用方据此回滚，不能把 banned 的人「注销」成 deleted。
UPDATE accounts
SET status          = 'deleted',
    previous_status = NULL,
    closed_at       = now(),
    email_hmac      = @email_hmac::text,
    updated_at      = now()
WHERE id = @id
  AND status = 'active';

-- name: AnonymizeDeletedProfile :execrows
-- 保留 username（永久占位防冒充），只清可展示的身份信息；locale / timezone 是偏好不是内容，保留。
UPDATE profiles
SET display_name = '已注销用户',
    bio          = '',
    updated_at   = now()
WHERE account_id = @account_id;

-- name: DeleteAccountEmails :execrows
DELETE FROM account_emails WHERE account_id = @account_id;

-- name: DeleteAccountCredentials :execrows
DELETE FROM credentials WHERE account_id = @account_id;

-- name: RevokeAccountSessions :execrows
UPDATE sessions
SET revoked_at = now()
WHERE account_id = @account_id
  AND revoked_at IS NULL;

-- name: DeleteAccountMarks :execrows
DELETE FROM account_marks WHERE account_id = @account_id;

-- name: DeleteAccountAvatar :execrows
DELETE FROM avatars WHERE account_id = @account_id;

-- name: EnqueueAvatarGc :exec
-- 头像行删掉之后文件还要有人清。purge_after 与内容软删共用 30 天缓冲，
-- 不是留给「撤回注销」的（注销不可逆），而是给误操作与客服介入留窗口。
INSERT INTO gc_queue (kind, object_key, entity_type, entity_id, reason, purge_after)
VALUES ('oss_object', @object_key::text, 'account', @entity_id, 'delete',
        now() + interval '30 days')
ON CONFLICT (kind, object_key) DO UPDATE
SET purge_after  = LEAST(gc_queue.purge_after, EXCLUDED.purge_after),
    entity_type  = EXCLUDED.entity_type,
    entity_id    = EXCLUDED.entity_id,
    reason       = EXCLUDED.reason,
    purged_at    = NULL,
    abandoned_at = NULL,
    last_error   = NULL;

-- name: RevokeAccountConsents :execrows
UPDATE consents
SET revoked_at = now()
WHERE account_id = @account_id
  AND revoked_at IS NULL;

-- name: ClearExternalLinkEmails :execrows
-- external_links 行保留：下游的 external_id 还活着，删了这条映射下次登录会重复建号。
-- 只清 external_email——那是我们额外存的一份邮箱快照，没有下游用途。
UPDATE external_links
SET external_email = ''
WHERE account_id = @account_id
  AND external_email <> '';

-- name: DeleteWebSessions :execrows
-- demo 站自己的 cookie 会话投影。只撤 sessions 不删它，浏览器里那个 cookie 还能接着用。
DELETE FROM web_sessions WHERE account_sub = @account_sub;

-- name: DeleteGroupMemberships :execrows
DELETE FROM group_members WHERE account_id = @account_id;

-- name: MarkUserDeleted :execrows
-- 治理域 §7.3：账号软删同步 demo 站投影。用户名仍在 profiles，作品外键不受影响。
UPDATE users
SET deleted_at = now()
WHERE sub = @sub
  AND deleted_at IS NULL;

-- name: InsertAccountDeletedOutbox :exec
-- 与注销同一个事务：事件写不出去，整个注销回滚——否则下游永远收不到。
INSERT INTO outbox_events (account_id, event_type, payload)
VALUES (@account_id, 'account.deleted',
        jsonb_build_object('sub', @account_sub::text, 'closed_at', now()));
