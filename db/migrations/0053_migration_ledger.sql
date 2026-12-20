-- 0053_migration_ledger.sql —— 旧站迁移账本（#842）
--
-- 持久化迁移批次、来源→目标映射、逐项变更/失败原因与文件引用，支撑：
--   * 预演不写目标业务数据、启动前校验环境身份/恢复点/空间；
--   * 部分失败续跑与幂等重试；
--   * 手动增量（新增/编辑/撤回/真实删除/不完整导出区分）、人工修改冲突报告；
--   * 按批次回滚新建项和更新项，保护原有记录、其他批次与共享文件。
--
-- 本迁移只新增迁移工具自己的账本表，不改现有业务表；真实实体（#843–#846）的
-- 写入适配器后续接入时复用这些映射与变更记录。迁移工具不写 audit_log，也不新增权限键。

-- ===== 目标环境身份（每个环境库/存储各自一行，启动前与 --env / --target-id 比对） =====
CREATE TABLE migration_target_identity (
    singleton   boolean     PRIMARY KEY DEFAULT true,
    env         text        NOT NULL,
    target_id   text        NOT NULL,
    updated_at  timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT ck_migration_target_singleton CHECK (singleton),
    CONSTRAINT ck_migration_target_env CHECK (env ~ '^[a-z][a-z0-9_-]{0,31}$'),
    CONSTRAINT ck_migration_target_id_len CHECK (length(target_id) BETWEEN 1 AND 128)
);

-- ===== 批次 =====
CREATE TABLE migration_batches (
    id                    bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    env                   text        NOT NULL,
    source                text        NOT NULL,
    batch                 text        NOT NULL,
    manifest_sha256       text        NOT NULL,
    allowlist_version     text        NOT NULL DEFAULT '',
    source_captured_at    timestamptz,
    recovery_point_ref    text        NOT NULL DEFAULT '',
    recovery_point_sha256 text        NOT NULL DEFAULT '',
    status                text        NOT NULL DEFAULT 'importing',
    report                jsonb       NOT NULL DEFAULT '{}'::jsonb,
    started_at            timestamptz NOT NULL DEFAULT now(),
    finished_at           timestamptz,
    updated_at            timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT uq_migration_batches UNIQUE (env, source, batch),
    CONSTRAINT ck_migration_batches_manifest_sha CHECK (manifest_sha256 ~ '^[0-9a-f]{64}$'),
    CONSTRAINT ck_migration_batches_recovery_sha CHECK (
        recovery_point_sha256 = '' OR recovery_point_sha256 ~ '^[0-9a-f]{64}$'
    ),
    CONSTRAINT ck_migration_batches_status CHECK (
        status IN ('importing', 'completed', 'partial', 'failed', 'rolled_back', 'rollback_partial')
    ),
    CONSTRAINT ck_migration_batches_batch CHECK (
        length(batch) BETWEEN 1 AND 128 AND batch ~ '^[A-Za-z0-9][A-Za-z0-9._-]*$'
    ),
    CONSTRAINT ck_migration_batches_source CHECK (length(source) BETWEEN 1 AND 64),
    CONSTRAINT ck_migration_batches_env CHECK (length(env) BETWEEN 1 AND 32)
);

-- ===== 来源→目标映射记录（唯一键就是幂等键：环境 + 来源 + 实体类型 + 旧 ID） =====
CREATE TABLE migration_records (
    id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    env              text        NOT NULL,
    source           text        NOT NULL,
    entity_type      text        NOT NULL,
    old_id           text        NOT NULL,
    new_id           text        NOT NULL DEFAULT '',
    version          bigint      NOT NULL DEFAULT 0,
    content_digest   text        NOT NULL DEFAULT '',
    target_digest    text        NOT NULL DEFAULT '',
    batch            text        NOT NULL DEFAULT '',
    created_by_batch text        NOT NULL DEFAULT '',
    state            text        NOT NULL DEFAULT 'active',
    protected        boolean     NOT NULL DEFAULT false,
    metadata         jsonb       NOT NULL DEFAULT '{}'::jsonb,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT uq_migration_records UNIQUE (env, source, entity_type, old_id),
    CONSTRAINT ck_migration_records_state CHECK (
        state IN ('active', 'withdrawn', 'deleted', 'rolled_back')
    ),
    CONSTRAINT ck_migration_records_version CHECK (version >= 0),
    CONSTRAINT ck_migration_records_entity CHECK (length(entity_type) BETWEEN 1 AND 64),
    CONSTRAINT ck_migration_records_old_id CHECK (length(old_id) BETWEEN 1 AND 256),
    CONSTRAINT ck_migration_records_digests CHECK (
        (content_digest = '' OR content_digest ~ '^[0-9a-f]{64}$')
        AND (target_digest = '' OR target_digest ~ '^[0-9a-f]{64}$')
    )
);

CREATE INDEX ix_migration_records_new_id ON migration_records (env, source, entity_type, new_id);
CREATE INDEX ix_migration_records_state ON migration_records (env, source, state);

-- ===== 逐项变更/失败记录与 before-image（回滚依据） =====
CREATE TABLE migration_changes (
    id                     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    batch_id               bigint      NOT NULL REFERENCES migration_batches (id) ON DELETE CASCADE,
    env                    text        NOT NULL,
    source                 text        NOT NULL,
    entity_type            text        NOT NULL,
    old_id                 text        NOT NULL,
    new_id                 text        NOT NULL DEFAULT '',
    action                 text        NOT NULL,
    status                 text        NOT NULL DEFAULT 'pending',
    reason                 text        NOT NULL DEFAULT '',
    error                  text        NOT NULL DEFAULT '',
    target_digest_before   text        NOT NULL DEFAULT '',
    target_digest_after    text        NOT NULL DEFAULT '',
    content_digest_before  text        NOT NULL DEFAULT '',
    content_digest_after   text        NOT NULL DEFAULT '',
    version_before         bigint      NOT NULL DEFAULT 0,
    version_after          bigint      NOT NULL DEFAULT 0,
    batch_before           text        NOT NULL DEFAULT '',
    target_before          jsonb,
    target_after           jsonb,
    created_at             timestamptz NOT NULL DEFAULT now(),
    updated_at             timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT uq_migration_changes UNIQUE (batch_id, entity_type, old_id, action),
    CONSTRAINT ck_migration_changes_action CHECK (
        action IN ('create', 'update', 'withdraw', 'delete', 'rollback', 'conflict')
    ),
    CONSTRAINT ck_migration_changes_status CHECK (
        status IN ('pending', 'applied', 'failed', 'skipped', 'conflict', 'rolled_back')
    ),
    CONSTRAINT ck_migration_changes_digests CHECK (
        (target_digest_before = '' OR target_digest_before ~ '^[0-9a-f]{64}$')
        AND (target_digest_after = '' OR target_digest_after ~ '^[0-9a-f]{64}$')
        AND (content_digest_before = '' OR content_digest_before ~ '^[0-9a-f]{64}$')
        AND (content_digest_after = '' OR content_digest_after ~ '^[0-9a-f]{64}$')
    )
);

CREATE INDEX ix_migration_changes_batch ON migration_changes (batch_id, action, status);
CREATE INDEX ix_migration_changes_record ON migration_changes (env, source, entity_type, old_id);

-- ===== 文件引用（共享文件保护：删文件前按 storage_path + sha256 统计剩余引用） =====
CREATE TABLE migration_file_refs (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    env          text        NOT NULL,
    source       text        NOT NULL,
    entity_type  text        NOT NULL,
    old_id       text        NOT NULL,
    batch        text        NOT NULL,
    sha256       text        NOT NULL,
    storage_path text        NOT NULL,
    size         bigint      NOT NULL,
    role         text        NOT NULL DEFAULT '',
    created_at   timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT uq_migration_file_refs UNIQUE (env, source, entity_type, old_id, storage_path),
    CONSTRAINT ck_migration_file_refs_sha CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    CONSTRAINT ck_migration_file_refs_size CHECK (size >= 0),
    CONSTRAINT ck_migration_file_refs_path CHECK (length(storage_path) BETWEEN 1 AND 500)
);

CREATE INDEX ix_migration_file_refs_path ON migration_file_refs (env, storage_path, sha256);
