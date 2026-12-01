-- 精选池（#428 / #504）。
--
-- 可见性与上列表判据统一走视图 `demo_public_demos`（0046）与 `demo_listed_channels`（0019），
-- 不在这里再写一份 visibility/lifecycle_state 副本（`check-single-source`）。

-- name: AcquireFeaturedLock :exec
-- 串行化并发的整池替换，避免两个管理员同时 PUT 时交错写出混合顺序与错乱的审计前态。
SELECT pg_advisory_xact_lock(hashtext('demo_channels:featured'));

-- name: ListFeaturedDemos :many
-- 按 featured_order 从小到大列出当前公开可用的精选作品（公开首页与管理端读同一数据源）。
-- 过滤 featured_order IS NOT NULL，避免脏行返回 featuredOrder = 0（违反契约 minimum: 1）。
SELECT d.id, d.slug, d.title, d.cover_url, d.created_at,
       c.channel, c.featured_order, c.curated_by
FROM demo_channels c
JOIN demo_public_demos pd ON pd.demo_id = c.demo_id
JOIN demo_listed_channels lc ON lc.demo_id = c.demo_id AND lc.channel = c.channel
JOIN demos d ON d.id = c.demo_id
WHERE c.featured
  AND c.featured_order IS NOT NULL
ORDER BY c.featured_order ASC, d.slug ASC;

-- name: GetListedChannelForFeatured :one
-- 挑选一件作品用于承载精选状态的公开 listed 渠道行。
-- 若已在一个 listed 渠道上精选，优先沿用该行，避免多渠道下出现两条精选行。
SELECT c.id, c.demo_id, c.channel, d.title
FROM demo_channels c
JOIN demo_public_demos pd ON pd.demo_id = c.demo_id
JOIN demo_listed_channels lc ON lc.demo_id = c.demo_id AND lc.channel = c.channel
JOIN demos d ON d.id = c.demo_id
WHERE d.slug = sqlc.arg(slug)
ORDER BY c.featured DESC, c.channel ASC
LIMIT 1;

-- name: DemoExistsActiveBySlug :one
-- 用于区分 404（不存在/已删/已擦除）与 422（存在但未上架或未公开，CUR-004）。
SELECT EXISTS (
    SELECT 1 FROM demos
    WHERE slug = sqlc.arg(slug)
      AND deleted_at IS NULL
      AND erased_at IS NULL
)::bool AS exists;

-- name: ListFeaturedChannelIDs :many
-- 列出当前所有标记为 featured 的渠道行 id（含后来下架/改非公开的残留行），供整池替换时清理。
SELECT id
FROM demo_channels
WHERE featured
ORDER BY id ASC;

-- name: ClearChannelFeatured :exec
-- 移出精选时清空顺序并将 curated_by 记为操作者的 users.id（#504）。
UPDATE demo_channels
SET featured = false,
    featured_order = NULL,
    curated_by = sqlc.arg(curated_by),
    updated_at = GREATEST(now(), created_at)
WHERE id = sqlc.arg(id);

-- name: SetChannelFeatured :exec
-- 写入精选序号与策展人 users.id（外键 fk_demo_channels_curated_by87 指向 users(id)）。
UPDATE demo_channels
SET featured = true,
    featured_order = sqlc.arg(featured_order),
    curated_by = sqlc.arg(curated_by),
    updated_at = GREATEST(now(), created_at)
WHERE id = sqlc.arg(id);
