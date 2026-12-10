-- 0048：公开概况与访问统计的最小取数骨架（#440）。
--
-- 只落日聚合：一次成功访问由写路径把 `(day, 'pv')` 加一，读路径按天取值。
-- 不建原始事件表，也不在这里做 UV / 会话 / 来源明细——那些口径还没定。
--
-- 为什么用 `(day, metric)` 而不是每天一列：加一个指标是加一行，不是改表结构。
-- 当前只有 `pv`（一次成功的页面/接口访问，标签不得写成 UV/人数）。
CREATE TABLE site_stats_daily (
    day        date        NOT NULL,
    metric     text        NOT NULL,
    value      bigint      NOT NULL DEFAULT 0,
    updated_at timestamptz NOT NULL DEFAULT now(),

    PRIMARY KEY (day, metric),
    CONSTRAINT ck_site_stats_daily_metric
        CHECK (metric ~ '^[a-z][a-z0-9_]{0,31}$'),
    CONSTRAINT ck_site_stats_daily_value
        CHECK (value >= 0)
);

COMMENT ON TABLE site_stats_daily IS
    '站点访问的日聚合。当前 metric 只有 pv：一次成功的页面/接口访问记 1；不是 UV、不是人数。';
COMMENT ON COLUMN site_stats_daily.day IS
    '自然日，按数据库会话时区（部署默认 UTC）切分；读接口不改变这个边界。';
COMMENT ON COLUMN site_stats_daily.metric IS
    '指标名。当前只写入 pv；加指标先定口径，再以新值写入，不改表结构。';

-- 在线来源只查最近 2 分钟；不建索引就会按 viewed_on 扫两天的浏览记录。
CREATE INDEX ix_demo_views_created_at ON demo_views (created_at);
