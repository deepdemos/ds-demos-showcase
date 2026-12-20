-- name: GetSiteSettingNumber :one
-- 读一个 number 类型的站点参数：有覆盖读覆盖，没有读注册表里的默认值。
--
-- 返回 text 而不是 numeric：调用方要的是「30」这样的整数天，而 numeric
-- 扫进 Go 会经过 pgtype.Numeric，多一层转换还得处理 NaN。这里统一在 Go 里解析。
--
-- 缺键直接 ErrNoRows（不返回 0）：键名拼错的后果是「恢复窗口变成 0 天」，
-- 那会让每一次删除都立刻不可恢复——必须在开发期就炸，不能静默退化。
SELECT COALESCE(s.value, k.default_value)::text AS raw
FROM setting_keys k
LEFT JOIN site_settings s ON s.key = k.key
WHERE k.key = @key::text
  AND k.scope = 'site'
  AND k.value_type = 'number'
  AND k.is_active;

-- name: ListUserPreferences :many
-- 停用只阻止写入，已有值和注册表默认值仍可读取。
SELECT k.key, COALESCE(p.value, k.default_value)::jsonb AS value
FROM setting_keys k
LEFT JOIN user_preferences p ON p.key = k.key AND p.account_id = @account_id
WHERE k.scope = 'user';

-- name: UpdateUserPreferences :execrows
-- 校验与整批写入共用一条语句，且按键加锁，避免并发多键更新的锁顺序相反。
-- notify.retention_days 必须是 1..36500 的整数且不长于站点有效值；站点遗留非法值
-- 按读侧同一口径回退注册表默认值，避免写校验与清理读取看到两个不同的站点上限。
WITH requested AS (
    SELECT entry.key, entry.value FROM jsonb_each(@preferences::jsonb) AS entry(key, value)
), valid AS (
    SELECT r.key, r.value, k.value_type
    FROM requested r
    JOIN setting_keys k ON k.key = r.key AND k.scope = 'user' AND k.is_active
    WHERE CASE k.value_type
        WHEN 'json' THEN jsonb_typeof(r.value) IN ('object', 'array')
        ELSE jsonb_typeof(r.value) = k.value_type
    END
    AND CASE WHEN r.key = 'notify.retention_days' AND jsonb_typeof(r.value) = 'number'
        THEN (r.value #>> '{}')::numeric BETWEEN 1 AND 36500
         AND (r.value #>> '{}')::numeric = trunc((r.value #>> '{}')::numeric)
         AND (r.value #>> '{}')::numeric <= (
            SELECT CASE
                WHEN s.value IS NOT NULL
                 AND (s.value #>> '{}')::numeric BETWEEN 1 AND 36500
                 AND (s.value #>> '{}')::numeric = trunc((s.value #>> '{}')::numeric)
                    THEN (s.value #>> '{}')::numeric
                ELSE (sk.default_value #>> '{}')::numeric
            END
            FROM setting_keys sk
            LEFT JOIN site_settings s ON s.key = sk.key
            WHERE sk.key = 'notify.retention_days' AND sk.scope = 'site' AND sk.value_type = 'number'
        )
        ELSE true
    END
)
INSERT INTO user_preferences (account_id, key, value_type, value)
SELECT @account_id, valid.key, valid.value_type, valid.value
FROM valid
WHERE (SELECT count(*) FROM valid) = (SELECT count(*) FROM requested)
ORDER BY valid.key
ON CONFLICT (account_id, key) DO UPDATE
SET value = EXCLUDED.value, updated_at = now();

-- name: ListActiveSiteSettings :many
-- 读取全部启用中的站点参数，合并 site_settings 覆盖值与 setting_keys 默认值（SET-001 / SET-002）。
SELECT
    k.key,
    k.value_type,
    k.description,
    COALESCE(s.value, k.default_value)::jsonb AS value,
    k.default_value::jsonb AS default_value,
    s.id AS setting_id,
    s.updated_at
FROM setting_keys k
LEFT JOIN site_settings s ON s.key = k.key
WHERE k.scope = 'site' AND k.is_active
ORDER BY k.key;

-- name: GetSiteSettingForUpdate :one
-- 读取单个站点参数的注册元数据与当前生效值，供 PUT 校验类型、停用态、收紧上限与审计 before 快照。
SELECT
    k.key,
    k.value_type,
    k.is_active,
    COALESCE(s.value, k.default_value)::jsonb AS current_value,
    k.default_value::jsonb AS default_value,
    s.id AS setting_id
FROM setting_keys k
LEFT JOIN site_settings s ON s.key = k.key
WHERE k.key = @key::text AND k.scope = 'site';

-- name: UpsertSiteSetting :one
-- 写入单个站点参数值并返回代理主键 id（审计 entity_id 指向它，设置域设计 D8）。
INSERT INTO site_settings (key, value_type, value, updated_by, updated_at)
VALUES (@key, @value_type, @value::jsonb, @updated_by, now())
ON CONFLICT (key) DO UPDATE
SET value = EXCLUDED.value,
    updated_by = EXCLUDED.updated_by,
    updated_at = now()
RETURNING id;
