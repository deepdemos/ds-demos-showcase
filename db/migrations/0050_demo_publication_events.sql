-- 作品实际进入公开列表的版本历史。模型声明仍由 revision 决定。
CREATE TABLE demo_publication_events (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    demo_id       bigint NOT NULL REFERENCES demos(id) ON DELETE CASCADE,
    revision_id   bigint NOT NULL UNIQUE REFERENCES demo_revisions(id) ON DELETE CASCADE,
    published_at  timestamptz,
    activity_kind text NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT ck_demo_publication_events_kind
        CHECK (activity_kind IN ('baseline', 'first', 'update', 'metadata')),
    CONSTRAINT ck_demo_publication_events_baseline_time
        CHECK ((activity_kind = 'baseline') = (published_at IS NULL))
);

CREATE INDEX ix_publication_previous ON demo_publication_events (demo_id, id DESC);
CREATE INDEX ix_publication_window ON demo_publication_events (published_at, demo_id)
    WHERE activity_kind IN ('first', 'update');

CREATE FUNCTION record_demo_publication() RETURNS trigger AS $$
DECLARE
    target_id bigint;
    revision bigint;
    kind text;
BEGIN
    IF TG_TABLE_NAME = 'demos' THEN
        target_id := NEW.id;
    ELSE
        target_id := NEW.demo_id;
    END IF;

    -- 不同渠道可能并发首次列出同一作品。锁后再取最终公开状态，
    -- 以免等待期间新版已切换或作品已下架。
    PERFORM 1 FROM demos WHERE id = target_id FOR NO KEY UPDATE;
    SELECT d.published_revision_id INTO revision
    FROM demos d JOIN demo_public_demos p ON p.demo_id = d.id
    WHERE d.id = target_id;

    IF revision IS NULL OR EXISTS (
        SELECT 1 FROM demo_publication_events WHERE revision_id = revision
    ) THEN
        RETURN NULL;
    END IF;

    -- 跳过待审、驳回和从未列出的中间稿。回滚、改标题及同内容重新打包
    -- 仍记录公开版本的切换，供上期末归属查询使用，但不刷新活跃时间。
    SELECT CASE
        WHEN cur.source = 'rollback' THEN 'metadata'
        WHEN cur.manifest_hash IS DISTINCT FROM prev.manifest_hash
          OR cur.external_url IS DISTINCT FROM prev.external_url THEN 'update'
        ELSE 'metadata'
    END INTO kind
    FROM demo_publication_events e
    JOIN demo_revisions prev ON prev.id = e.revision_id
    JOIN demo_revisions cur ON cur.id = revision
    WHERE e.demo_id = target_id
    ORDER BY e.id DESC LIMIT 1;

    INSERT INTO demo_publication_events (demo_id, revision_id, published_at, activity_kind)
    VALUES (target_id, revision, clock_timestamp(), COALESCE(kind, 'first'))
    ON CONFLICT (revision_id) DO NOTHING;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

-- 发布和渠道写入可能分两步进行。延迟到事务结束，避免记录临时可见状态。
CREATE CONSTRAINT TRIGGER demo_publication_on_revision
AFTER UPDATE OF published_revision_id, lifecycle_state, deleted_at ON demos
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (NEW.published_revision_id IS NOT NULL)
EXECUTE FUNCTION record_demo_publication();

CREATE CONSTRAINT TRIGGER demo_publication_on_channel
AFTER INSERT OR UPDATE OF visibility ON demo_channels
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION record_demo_publication();

-- 迁移事务先建两个触发器，持有两张表的写入互斥锁后再建立基线。
-- 渠道时间无法还原逐版上线时刻。包括暂时下架的存量，避免恢复时刷成首发。
INSERT INTO demo_publication_events (demo_id, revision_id, activity_kind)
SELECT id, published_revision_id, 'baseline'
FROM demos
WHERE published_revision_id IS NOT NULL AND lifecycle_state <> 'draft'
  AND erased_at IS NULL;
