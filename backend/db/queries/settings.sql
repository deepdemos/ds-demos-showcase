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
        THEN (r.value #>> '{}')::numeric <= (
            SELECT (COALESCE(s.value, sk.default_value) #>> '{}')::numeric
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
