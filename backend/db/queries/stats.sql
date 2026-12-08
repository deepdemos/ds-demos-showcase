-- 公开概况与访问统计（#440）。
--
-- 口径（与 PR / 文档必须一致，改这里先改那里）：
-- - 作品总数 / 类型分布 / 作者数 / 近期新增：全部来自 `demo_public_demos`，
--   与作品库、分类计数共用同一个公开性定义，不另写一遍状态判据。
-- - 作者数 = 有公开作品的账号数（`author_id` 去重）；访客作品不计。
-- - 近期新增 = 公开作品里 `created_at` 在近 7 天内的条数。
-- - 分类规模 = `classifications.status='active'`，按维度分组。
-- - 社区内容数没有来源，接口固定返回 null，不在这里编一个数。
-- - 访问只记 `pv`：一次成功的页面/接口访问记 1；不记 UV、不记人数。

-- name: GetPublicDemoStats :one
SELECT
    (SELECT count(*) FROM demo_public_demos)::bigint AS demo_total,
    (SELECT count(DISTINCT d.author_id)
       FROM demo_public_demos pd
       JOIN demos d ON d.id = pd.demo_id
      WHERE d.author_id IS NOT NULL)::bigint AS author_total,
    (SELECT count(*)
       FROM demo_public_demos pd
       JOIN demos d ON d.id = pd.demo_id
      WHERE d.created_at >= now() - interval '7 days')::bigint AS recent_demo_total;

-- name: ListPublicDemoTypeCounts :many
-- 按作品对外版本的 `demo_type` 统计；没有公开作品的 active 类型也要出现（0 条），
-- 这样前端不必自己补一行，也不会因为某个类型暂时为空就把它从图例里删掉。
SELECT t.code::text AS code,
       t.name::text AS name,
       COALESCE(c.cnt, 0)::bigint AS demo_count
FROM demo_types t
LEFT JOIN (
    SELECT r.demo_type, count(*)::bigint AS cnt
    FROM demo_public_demos pd
    JOIN demos d ON d.id = pd.demo_id
    JOIN demo_revisions r ON r.id = d.published_revision_id
    GROUP BY r.demo_type
) c ON c.demo_type = t.code
WHERE t.status = 'active' OR COALESCE(c.cnt, 0) > 0
ORDER BY t.sort, t.code;

-- name: ListActiveClassificationCounts :many
-- 分类规模只算 active：被合并掉的项不再出现在筛选器里，也不该撑大「分类数」。
SELECT dimension,
       count(*)::bigint AS classification_count
FROM classifications
WHERE status = 'active'
GROUP BY dimension
ORDER BY dimension;

-- name: RecordSiteVisit :exec
-- 写路径只做一次原子自增；同一天并发访问不会丢计数。
INSERT INTO site_stats_daily (day, metric, value)
VALUES (current_date, 'pv', 1)
ON CONFLICT (day, metric) DO UPDATE
SET value = site_stats_daily.value + 1,
    updated_at = now();

-- name: EnsureSiteStatsToday :exec
-- 读时惰性补出当天行（仓库没有 cron）。值先落 0，真正的计数由写路径加。
INSERT INTO site_stats_daily (day, metric, value)
VALUES (current_date, 'pv', 0)
ON CONFLICT (day, metric) DO NOTHING;

-- name: GetSiteVisitTotals :one
-- 历史缺行按 0 计；累计是 `pv` 指标的全部历史行之和（每天至多一行）。
SELECT
    COALESCE((SELECT value FROM site_stats_daily
               WHERE day = current_date AND metric = 'pv'), 0)::bigint AS today_count,
    COALESCE((SELECT value FROM site_stats_daily
               WHERE day = current_date - 1 AND metric = 'pv'), 0)::bigint AS yesterday_count,
    COALESCE((SELECT sum(value) FROM site_stats_daily
               WHERE metric = 'pv'), 0)::bigint AS total_count,
    to_char(current_date, 'YYYY-MM-DD') AS today_day,
    to_char(current_date - 1, 'YYYY-MM-DD') AS yesterday_day;

-- name: ListSiteVisitLast7Days :many
-- 用 generate_series 补齐没有访问的日期，前端拿到的永远正好 7 项（升序）。
SELECT to_char(d::date, 'YYYY-MM-DD') AS day,
       COALESCE(s.value, 0)::bigint AS visit_count
FROM generate_series(current_date - 6, current_date, interval '1 day') AS d
LEFT JOIN site_stats_daily s ON s.day = d::date AND s.metric = 'pv'
ORDER BY d;

-- name: ListRecentViewSources :many
-- 在线来源：最近 2 分钟有**作品浏览记录**的不同来源数。
-- 这是唯一现成的、非账号的来源信号；不是全站页面在线人数，标签也不能这么写。
SELECT viewer_key
FROM demo_views
WHERE created_at >= now() - interval '2 minutes'
GROUP BY viewer_key
ORDER BY viewer_key;
