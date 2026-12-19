-- 0053_legacy_entity_mapping.sql —— 旧站模型 / 分类标签 / 题目映射与待核清单（#843）
--
-- 本迁移只新增 #843 自己的映射账本与待核清单表，不改现有业务表，也不改
-- #842 的 migration_records / migration_changes / migration_batches 契约。
-- 注意：本迁移编写时 #842 的 0053_migration_ledger.sql 尚未合入 dev；若 #842
-- 先合入占用了 0053，本文件需按迁移顺序规则顺延为 0054 并重签 checksums.json。
-- 两张表都只保存稳定复用所需的来源标识与待核原因；不写 audit_log、不新增权限键。
-- ===== 来源 ID -> 目标实体稳定映射（唯一键即幂等键） =====
CREATE TABLE legacy_entity_mappings (
    id                bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    env               text        NOT NULL,
    source            text        NOT NULL,
    entity_type       text        NOT NULL,
    old_id            text        NOT NULL,
    new_id            text        NOT NULL DEFAULT '',
    match_kind        text        NOT NULL DEFAULT 'pending',
    status            text        NOT NULL DEFAULT 'mapped',
    reason            text        NOT NULL DEFAULT '',
    verified          boolean     NOT NULL DEFAULT true,
    content_digest    text        NOT NULL DEFAULT '',
    metadata          jsonb       NOT NULL DEFAULT '{}'::jsonb,
    batch             text        NOT NULL DEFAULT '',
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT uq_legacy_entity_mappings UNIQUE (env, source, entity_type, old_id),
    CONSTRAINT ck_legacy_entity_mappings_type CHECK (
        entity_type IN ('model', 'model_alias', 'model_tag', 'classification', 'task')
    ),
    CONSTRAINT ck_legacy_entity_mappings_match CHECK (
        match_kind IN ('site', 'catalog', 'alias', 'new', 'pending', 'skipped')
    ),
    CONSTRAINT ck_legacy_entity_mappings_status CHECK (
        status IN ('mapped', 'pending', 'skipped')
    ),
    CONSTRAINT ck_legacy_entity_mappings_env CHECK (length(env) BETWEEN 1 AND 32),
    CONSTRAINT ck_legacy_entity_mappings_source CHECK (length(source) BETWEEN 1 AND 64),
    CONSTRAINT ck_legacy_entity_mappings_old_id CHECK (length(old_id) BETWEEN 1 AND 256),
    CONSTRAINT ck_legacy_entity_mappings_new_id CHECK (length(new_id) BETWEEN 0 AND 256),
    CONSTRAINT ck_legacy_entity_mappings_digest CHECK (
        content_digest = '' OR content_digest ~ '^[0-9a-f]{64}$'
    )
);

CREATE INDEX ix_legacy_entity_mappings_target
    ON legacy_entity_mappings (env, source, entity_type, new_id);

-- ===== 待核清单：缺失 / 歧义 / 未核验值 =====
CREATE TABLE legacy_pending_claims (
    id               bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    env              text        NOT NULL,
    source           text        NOT NULL,
    batch            text        NOT NULL DEFAULT '',
    dedupe_key       text        NOT NULL,
    claim_kind       text        NOT NULL,
    old_entity_type  text        NOT NULL DEFAULT '',
    old_entity_id    text        NOT NULL DEFAULT '',
    old_demo_id      text        NOT NULL DEFAULT '',
    raw_value        text        NOT NULL DEFAULT '',
    reason           text        NOT NULL,
    status           text        NOT NULL DEFAULT 'pending',
    details          jsonb       NOT NULL DEFAULT '{}'::jsonb,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT uq_legacy_pending_claims UNIQUE (env, source, dedupe_key),
    CONSTRAINT ck_legacy_pending_claims_dedupe CHECK (dedupe_key ~ '^[0-9a-f]{64}$'),
    CONSTRAINT ck_legacy_pending_claims_kind CHECK (length(claim_kind) BETWEEN 1 AND 64),
    CONSTRAINT ck_legacy_pending_claims_reason CHECK (length(reason) BETWEEN 1 AND 200),
    CONSTRAINT ck_legacy_pending_claims_status CHECK (
        status IN ('pending', 'resolved', 'dismissed')
    )
);

CREATE INDEX ix_legacy_pending_claims_status
    ON legacy_pending_claims (env, source, status);
