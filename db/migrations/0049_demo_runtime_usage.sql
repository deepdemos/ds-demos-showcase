CREATE TABLE demo_usage (
    demo_id      bigint      NOT NULL REFERENCES demos (id) ON DELETE CASCADE,
    capability   text        NOT NULL REFERENCES demo_capabilities (key),
    window_kind  text        NOT NULL CHECK (window_kind IN ('minute', 'day')),
    window_start timestamptz NOT NULL,
    count        bigint      NOT NULL DEFAULT 0 CHECK (count >= 0),
    PRIMARY KEY (demo_id, capability, window_kind, window_start)
);

UPDATE demo_capabilities
   SET quota_default = '{"per_minute": 60, "max_bytes": 1048576}'::jsonb
 WHERE key = 'storage.write';
