-- 0044：把 models.dev 的许可证接进镜像与导入链。
--
-- model_specs.license 原本存在，但镜像没有对应列，预览与写入也只能填空串；
-- 这里只加新列，不改冻结基线。旧数据可由原始 raw_json 回填，丢失的数据重新同步。
ALTER TABLE model_catalog_items ADD COLUMN license text;

UPDATE model_catalog_items
   SET license = NULLIF(btrim(raw_json::jsonb ->> 'license'), '')
 WHERE license IS NULL
   AND raw_json::jsonb ? 'license';
