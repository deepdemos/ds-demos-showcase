-- 0054_trial_authors.sql —— 试迁作者身份（#844）
--
-- 试迁作者需要出现在公开作者页（accounts / profiles 可读），但不可登录、不可找回密码、
-- 不继承权限、不触发邮件。本表只登记试迁身份的来源旧 ID、批次与身份护栏，不保存任何
-- 私人资料（邮箱、密码哈希、验证码、会话、IP 都不落库）。正式迁移的来源→目标映射以
-- #842 的持久化账本 migration_records 为准，本表不替代迁移账本。
--
-- 回滚不物理删除 accounts / users（数据生命周期 §5.4）：账号置为 suspended 并标记
-- state='rolled_back'；再次导入同一来源旧 ID 时走合法状态边 suspended → active 恢复。

CREATE TABLE trial_authors (
    id              bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    env             text        NOT NULL,
    source          text        NOT NULL,
    old_id          text        NOT NULL,
    batch           text        NOT NULL DEFAULT '',
    account_id      bigint      NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    user_id         bigint      NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    username        text        NOT NULL,
    display_name    text        NOT NULL DEFAULT '',
    state           text        NOT NULL DEFAULT 'active',
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    rolled_back_at  timestamptz,

    CONSTRAINT uq_trial_authors_source_old UNIQUE (env, source, old_id),
    CONSTRAINT uq_trial_authors_account UNIQUE (account_id),
    CONSTRAINT uq_trial_authors_user UNIQUE (user_id),
    CONSTRAINT ck_trial_authors_env CHECK (length(env) BETWEEN 1 AND 32),
    CONSTRAINT ck_trial_authors_source CHECK (length(source) BETWEEN 1 AND 64),
    CONSTRAINT ck_trial_authors_old_id CHECK (length(old_id) BETWEEN 1 AND 256),
    CONSTRAINT ck_trial_authors_batch CHECK (length(batch) <= 128),
    CONSTRAINT ck_trial_authors_username CHECK (username ~ '^[A-Za-z0-9_-]{3,20}$'),
    CONSTRAINT ck_trial_authors_display CHECK (char_length(display_name) <= 50),
    CONSTRAINT ck_trial_authors_state CHECK (state IN ('active', 'rolled_back')),
    CONSTRAINT ck_trial_authors_state_time CHECK ((state = 'rolled_back') = (rolled_back_at IS NOT NULL)),
    CONSTRAINT ck_trial_authors_time CHECK (updated_at >= created_at)
);

CREATE UNIQUE INDEX uq_trial_authors_username_lower ON trial_authors (lower(username));
CREATE INDEX ix_trial_authors_scope ON trial_authors (env, source, batch);
CREATE INDEX ix_trial_authors_state ON trial_authors (env, source, state);
