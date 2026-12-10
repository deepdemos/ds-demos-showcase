-- 0050：站内反馈通道（#522）。
--
-- 一表一语义：反馈不是提案（治理域 D4）、也不是申诉（#463）。提案是「建议新增/修改」，
-- 申诉是「对一次已发生的处置提出异议」，反馈是「普通用户想说的话」——没有目标对象、
-- 没有执行器，产物只有一条通知回执。
--
-- 队列走既有的 review_kinds / audit_entity_types / notification_kinds 注册表：
-- 加一个队列 = 插行，不改任何主表结构（治理域 §5.2 / NTF-003）。

CREATE TABLE feedbacks (
    id         bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    account_id bigint      NOT NULL,
    body       text        NOT NULL,
    status     text        NOT NULL DEFAULT 'open'
                           CHECK (status IN ('open', 'resolved', 'dismissed')),
    handled_by bigint,
    handled_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT fk_feedbacks_account
        FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE,
    -- handled_by 指操作人（users.id，与 demo_appeals.reviewed_by 同一口径）：
    -- accounts 才是会话主体，users 是 RP 侧投影；两处都存过，这里跟申诉保持一致。
    CONSTRAINT fk_feedbacks_handler
        FOREIGN KEY (handled_by) REFERENCES users (id) ON DELETE SET NULL,
    -- 字数上下限与契约一致（10–2000 个字符）。应用层先挡一次，这里兜底。
    CONSTRAINT ck_feedbacks_body
        CHECK (char_length(body) BETWEEN 10 AND 2000),
    -- open 不能有裁决字段；已裁决必须带 handled_at。
    CONSTRAINT ck_feedbacks_handled CHECK (
        (status = 'open' AND handled_at IS NULL)
     OR (status IN ('resolved', 'dismissed') AND handled_at IS NOT NULL)
    )
);

-- 列表按「先来先处理」：状态 + 提交时间正序，id 兜同秒排序。
CREATE INDEX ix_feedbacks_status_time
    ON feedbacks (status, created_at ASC, id ASC);

CREATE INDEX ix_feedbacks_account_time
    ON feedbacks (account_id, created_at DESC);

COMMENT ON TABLE feedbacks IS
    '站内反馈（#522）：登录用户一条正文；resolve / dismiss 走统一审核入口，回执走站内通知。';

-- 审计实体类型：后台审计行点回被处理的那条反馈。
-- 必须先于 review_kinds：后者的 entity_type 有外键指向本表（80-late-fk.sql）。
INSERT INTO audit_entity_types (key, description, table_name, route_template) VALUES
    ('feedback', '反馈', 'feedbacks', '/admin/feedback/{id}')
ON CONFLICT (key) DO NOTHING;

-- 审核队列：裁决值域是 resolve / dismiss（与 §EN-2 的 ReviewDecision 一致）。
INSERT INTO review_kinds (key, entity_type, table_name, state_column, decisions) VALUES
    ('feedback', 'feedback', 'feedbacks', 'status', ARRAY['resolve', 'dismiss'])
ON CONFLICT (key) DO NOTHING;

-- 通知类型：两行，不动 notifications 结构。对象类型是 feedback（对象键 = 反馈 id 的十进制串）。
INSERT INTO notification_kinds (key, label, object_type) VALUES
    ('feedback.resolved', '反馈已处理', 'feedback'),
    ('feedback.dismissed', '反馈未被采纳', 'feedback')
ON CONFLICT (key) DO NOTHING;

-- 权限键 `feedback.review`（标准对象 §EN-4 / 治理域 §4.3）。
-- 只绑 admin：反馈正文可能涉及对其他用户或站点的投诉，先不给 moderator 一条越权读的路径。
INSERT INTO permissions (key, description) VALUES
    ('feedback.review', '处理站内反馈（resolve / dismiss，并给提交人发回执）')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_key, permission_key) VALUES
    ('admin', 'feedback.review')
ON CONFLICT DO NOTHING;
