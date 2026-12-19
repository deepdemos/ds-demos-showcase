-- 0052：#831 投稿支持按模型标注推理服务商（Provider）、思考模式及推理强度。
--
-- 生成配置挂在「版本 × 模型」上：demo_revision_models 已以 (revision_id, model_id)
-- 为主键，与 checkpoint_id 同一粒度。它回答的是「这一版里这个模型是怎么被调用的」，
-- 属于这一版的事实——改稿产生新版本、回滚复制旧版本，公开页只读对外版本。
--
-- 全部新列可空、无默认值、不回填：NULL = 作者没填（未声明），不是「官方」「默认档位」
-- 或「未知」。存量行因此原样保持「未填写」，旧作品照常展示；作者显式选「未知」写
-- 'unknown'，与没填区分开。
--
-- provider_id（0028 / 80-late-fk 已有，FK providers ON DELETE SET NULL）复用为目录服务商
-- 引用；作者自定义服务商名称与类型落在 provider_name / provider_kind（不写 providers
-- 主数据），两套形态互斥：有 provider_id 时后两列为 NULL，有自定义名称/类型时
-- provider_id 为 NULL。serving_note 保留原义，本笔不复用它承载结构化配置。
--
-- thinking_mode = 'off' 时不准残留 reasoning_effort / thinking_budget_tokens——关闭思考
-- 后还显示一个档位，等于把作者没说过的话展示成事实（库里也拦一道）。
--
-- 宽度闸与取值域登记在 docs/运行手册-可变常量.md §7.10；领域层先挡成 400，
-- 库层 CHECK 是最后一道。
--
-- 存量数据零影响：新列全为 NULL，不改写任何既有行。

ALTER TABLE demo_revision_models
    ADD COLUMN provider_name          text,
    ADD COLUMN provider_kind          text,
    ADD COLUMN inference_provider     text,
    ADD COLUMN thinking_mode          text,
    ADD COLUMN reasoning_effort       text,
    ADD COLUMN thinking_budget_tokens integer,
    ADD COLUMN tools_used             text[],
    ADD COLUMN quantization           text;

ALTER TABLE demo_revision_models
    ADD CONSTRAINT ck_demo_revision_models_provider_name
        CHECK (
            provider_name IS NULL
            OR (provider_id IS NULL
                AND length(provider_name) BETWEEN 1 AND 100
                AND provider_name = btrim(provider_name))
        ),
    ADD CONSTRAINT ck_demo_revision_models_provider_kind
        CHECK (provider_kind IS NULL OR provider_kind IN ('official', 'aggregator', 'self_hosted', 'other')),
    ADD CONSTRAINT ck_demo_revision_models_provider_ref
        CHECK (
            (provider_id IS NULL OR (provider_name IS NULL AND provider_kind IS NULL))
            AND ((provider_name IS NULL) = (provider_kind IS NULL))
        ),
    ADD CONSTRAINT ck_demo_revision_models_inference_provider
        CHECK (inference_provider IS NULL OR length(inference_provider) BETWEEN 1 AND 100),
    ADD CONSTRAINT ck_demo_revision_models_thinking_mode
        CHECK (thinking_mode IS NULL OR thinking_mode IN ('on', 'off', 'auto', 'unknown')),
    ADD CONSTRAINT ck_demo_revision_models_reasoning_effort
        CHECK (reasoning_effort IS NULL OR length(reasoning_effort) BETWEEN 1 AND 64),
    ADD CONSTRAINT ck_demo_revision_models_thinking_budget
        CHECK (thinking_budget_tokens IS NULL OR thinking_budget_tokens BETWEEN 1 AND 10000000),
    ADD CONSTRAINT ck_demo_revision_models_thinking_off
        CHECK (
            thinking_mode IS NULL
            OR thinking_mode <> 'off'
            OR (reasoning_effort IS NULL AND thinking_budget_tokens IS NULL)
        ),
    ADD CONSTRAINT ck_demo_revision_models_tools_used
        CHECK (tools_used IS NULL OR cardinality(tools_used) BETWEEN 1 AND 20),
    ADD CONSTRAINT ck_demo_revision_models_quantization
        CHECK (quantization IS NULL OR length(quantization) BETWEEN 1 AND 64);
