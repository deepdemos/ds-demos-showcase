-- 收藏域（#438 / COL-001 – COL-014）。
--
-- 上限不写死：collection.max_per_account / collection.max_items 从设置域读，
-- 由调用方传进来（本文件只收 max_* 参数）。默认夹惰性创建，不写触发器。

-- name: EnsureDefaultCollection :exec
-- 默认夹每人一个：惰性创建，任何唯一冲突都跳过。
-- 不能只写 ON CONFLICT (account_id) WHERE is_default：用户可能先建了同名自定义夹，
-- 撞的是 uq_collections_name；那条冲突若冒出去，收藏页会永久 503。
INSERT INTO collections (account_id, name, is_default)
VALUES (@account_id, '默认收藏', true)
ON CONFLICT DO NOTHING;

-- name: ListCollectionsByAccount :many
-- 我的夹列表：默认夹排最前，其余按最近更新。
SELECT c.id, c.name, c.description, c.is_default, c.visibility,
       c.created_at, c.updated_at,
       (SELECT count(*) FROM collection_items ci WHERE ci.collection_id = c.id)::bigint AS item_count
FROM collections c
WHERE c.account_id = @account_id
ORDER BY c.is_default DESC, c.updated_at DESC, c.id DESC;

-- name: GetCollectionByID :one
SELECT id, account_id, name, description, is_default, visibility, created_at, updated_at
FROM collections
WHERE id = @id;

-- name: CountCustomCollections :one
SELECT count(*)::bigint AS total
FROM collections
WHERE account_id = @account_id AND NOT is_default;

-- name: CreateCollection :one
-- 上限在 SQL 里判：应用层先数再插会在并发下多建一个。
-- 唯一名冲突由 uq_collections_name 抛 23505，handler 映射 422。
INSERT INTO collections (account_id, name, description, visibility)
SELECT @account_id, @name, @description,
       CASE WHEN (
           SELECT COALESCE(p.value, k.default_value) = 'true'::jsonb
           FROM setting_keys k
           LEFT JOIN user_preferences p ON p.key = k.key AND p.account_id = @account_id
           WHERE k.key = 'collection.public_default' AND k.scope = 'user'
       ) THEN 'public' ELSE 'private' END
WHERE (SELECT count(*) FROM collections AS c2
       WHERE c2.account_id = @account_id AND NOT c2.is_default) < @max_collections
RETURNING id, name, description, is_default, visibility, created_at, updated_at;

-- name: UpdateCollection :one
-- 默认夹不可改：WHERE 里带 NOT is_default，命中 0 行由 handler 回 422。
-- 三个字段都可选：NULL = 不动。
UPDATE collections
SET name        = COALESCE(sqlc.narg(name)::text, name),
    description = COALESCE(sqlc.narg(description)::text, description),
    visibility  = COALESCE(sqlc.narg(visibility)::text, visibility),
    updated_at  = now()
WHERE id = @id
  AND account_id = @account_id
  AND NOT is_default
RETURNING id, name, description, is_default, visibility, created_at, updated_at;

-- name: DeleteCollection :execrows
DELETE FROM collections
WHERE id = @id AND account_id = @account_id AND NOT is_default;

-- name: GetPublicDemoIDBySlug :one
-- 只允许收藏当前公开作品：草稿 / 下架 / 已删的 slug 一律「加不进去」。
SELECT d.id
FROM demos d
JOIN demo_public_demos p ON p.demo_id = d.id
WHERE d.slug = @slug;

-- name: AddCollectionItem :execrows
-- 单夹上限同 SQL 判；重复加同一件作品是 ON CONFLICT DO NOTHING（COL-006）。
INSERT INTO collection_items (collection_id, demo_id)
SELECT @collection_id, @demo_id
WHERE (SELECT count(*) FROM collection_items AS ci2
       WHERE ci2.collection_id = @collection_id) < @max_items
ON CONFLICT DO NOTHING;

-- name: RemoveCollectionItem :execrows
-- 幂等：本来就不在夹里也是 0 行，handler 照 204 返回。
DELETE FROM collection_items AS ci
USING collections c
WHERE ci.collection_id = c.id
  AND c.id = @collection_id
  AND c.account_id = @account_id
  AND ci.demo_id IN (SELECT id FROM demos WHERE slug = @slug);

-- name: GetCollectionItemCount :one
SELECT count(*)::bigint AS total FROM collection_items WHERE collection_id = @collection_id;

-- name: ListCollectionItems :many
-- accessible 用 demo_public_demos 判：不在视图里的条目仍保留（COL-014 墓碑），
-- 但前端要显示「该作品已不可访问」并不给跳转。
SELECT d.slug,
       d.title,
       d.cover_url,
       ci.added_at,
       EXISTS (SELECT 1 FROM demo_public_demos p WHERE p.demo_id = d.id) AS accessible
FROM collection_items ci
JOIN demos d ON d.id = ci.demo_id
WHERE ci.collection_id = @collection_id
ORDER BY ci.added_at DESC, d.id DESC;

-- name: ListCollectionPreviewCovers :many
-- 一批夹的预览封面（收藏夹卡片的「一夹多页」，契约 Collection.previewCovers）。
--
-- 收 `ids` 是数组：列表页一页夹一次取全，绝不在 Go 里对每个夹各查一遍（N+1）。
-- 排序与截断的口径：
--   按 `added_at DESC, id DESC` 取每夹前 3 张——与 ListCollectionItems 的条目顺序
--   完全一致，「最前面几件」用的是同一个「加入时间倒序」；
--   只收有封面（cover_url IS NOT NULL）且仍可访问的作品——可访问的判据就是
--   ListCollectionItems 里 accessible 那一条：JOIN demo_public_demos 视图，
--   不在这里复述「approved + published + 未删 + listed 渠道」四条件（单一出处）。
-- row_number() 窗口先把每夹的候选按顺序编号，外层只留前 3——
-- 不写窗口函数的话，一页 20 夹 × 每夹 500 条会把全部条目都拉回 Go 再截。
SELECT ranked.collection_id,
       ranked.cover_url
FROM (
    SELECT ci.collection_id,
           d.cover_url,
           row_number() OVER (PARTITION BY ci.collection_id
                              ORDER BY ci.added_at DESC, d.id DESC)::bigint AS rn
    FROM collection_items ci
    JOIN demos d ON d.id = ci.demo_id
    JOIN demo_public_demos p ON p.demo_id = d.id
    WHERE ci.collection_id = ANY (@ids::bigint[])
      AND d.cover_url IS NOT NULL
) ranked
WHERE ranked.rn <= 3
ORDER BY ranked.collection_id, ranked.rn;

-- name: CollectionStatusForSlug :many
-- 详情页按钮状态：这件作品在默认夹吗？在哪些自定义夹？
SELECT c.id, c.is_default
FROM collection_items ci
JOIN collections c ON c.id = ci.collection_id
JOIN demos d ON d.id = ci.demo_id
WHERE c.account_id = @account_id
  AND d.slug = @slug
ORDER BY c.is_default DESC, c.id;

-- name: ListPublicCollectionsByAuthor :many
-- 作者页的公开收藏夹：默认夹永远私有（COL-002），所以 NOT is_default 与
-- c.visibility = 'public' 两道都要有，不能只靠默认夹的 CHECK 兜。
SELECT c.id,
       c.name,
       c.description,
       c.visibility,
       c.created_at,
       c.updated_at,
       (SELECT count(*) FROM collection_items ci WHERE ci.collection_id = c.id)::bigint AS item_count
FROM collections c
JOIN accounts a ON a.id = c.account_id
JOIN profiles p ON p.account_id = a.id
WHERE lower(p.username) = lower(sqlc.arg(username)::text)
  AND a.status = 'active'
  AND c.visibility = 'public'
  AND NOT c.is_default
ORDER BY c.updated_at DESC, c.id DESC
LIMIT sqlc.arg(row_limit) OFFSET sqlc.arg(row_offset);

-- name: CountPublicCollectionsByAuthor :one
-- 与 ListPublicCollectionsByAuthor 的 WHERE 逐字一致：total 与列表条数对不上时页数会算错。
SELECT count(*)::bigint AS total
FROM collections c
JOIN accounts a ON a.id = c.account_id
JOIN profiles p ON p.account_id = a.id
WHERE lower(p.username) = lower(sqlc.arg(username)::text)
  AND a.status = 'active'
  AND c.visibility = 'public'
  AND NOT c.is_default;
