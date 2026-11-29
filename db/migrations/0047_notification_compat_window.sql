-- 0044：恢复通知对象泛化的滚动发布 / 回滚兼容窗口。
--
-- 0041 去掉新对象列默认值、0042 删除旧作品列，会让仍在运行的旧实例
-- 写通知报 23502 或读写报 42703。兼容窗口内同时保留两套存储：
-- 新实例读写对象三列，作品通知双写旧列；旧实例仍可读写旧列。
-- 等旧实例与回滚路径全部退出后，才能另起 contract 迁移删除旧列与默认值。
ALTER TABLE notifications
    ADD COLUMN demo_slug text,
    ADD COLUMN demo_title text;

UPDATE notifications
   SET demo_slug = object_key, demo_title = object_title
 WHERE object_type = 'demo' AND object_key <> '';

ALTER TABLE notifications
    ALTER COLUMN object_type SET DEFAULT 'demo',
    ALTER COLUMN object_key SET DEFAULT '',
    ALTER COLUMN object_title SET DEFAULT '';

ALTER TABLE notifications
    ADD CONSTRAINT ck_notifications_payload_object
        CHECK (jsonb_typeof(payload) = 'object'),
    ADD CONSTRAINT ck_notifications_slug
        CHECK (demo_slug IS NULL OR char_length(demo_slug) BETWEEN 1 AND 128),
    ADD CONSTRAINT ck_notifications_title
        CHECK (demo_title IS NULL OR char_length(demo_title) <= 200);

CREATE FUNCTION sync_notification_legacy_columns()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    legacy_slug text := NEW.demo_slug;
    legacy_title text := NEW.demo_title;
BEGIN
    -- 新实例的已读 / 保留期更新不改对象；仍运行旧实例时旧列原样透传。
    IF TG_OP = 'UPDATE' AND NEW.object_key = OLD.object_key
        AND NEW.object_title = OLD.object_title AND NEW.object_type = OLD.object_type THEN
        NEW.demo_slug := legacy_slug;
        NEW.demo_title := legacy_title;
        RETURN NEW;
    END IF;
    IF TG_OP = 'INSERT' AND NEW.object_key = '' THEN
        NEW.object_key := COALESCE(legacy_slug, '');
    END IF;
    IF TG_OP = 'INSERT' AND NEW.object_title = '' THEN
        NEW.object_title := COALESCE(legacy_title, '');
    END IF;

    IF NEW.object_type = 'demo' THEN
        NEW.demo_slug := NEW.object_key;
        NEW.demo_title := NEW.object_title;
    ELSE
        NEW.demo_slug := NULL;
        NEW.demo_title := NULL;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER notifications_legacy_compat
BEFORE INSERT OR UPDATE ON notifications
FOR EACH ROW
EXECUTE FUNCTION sync_notification_legacy_columns();

COMMENT ON COLUMN notifications.demo_slug IS
    '滚动发布 / 回滚兼容字段：作品通知由对象键同步，待旧实例全部退出后删除。';
COMMENT ON COLUMN notifications.demo_title IS
    '滚动发布 / 回滚兼容字段：作品通知由对象标题同步，待旧实例全部退出后删除。';
