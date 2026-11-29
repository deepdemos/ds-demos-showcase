-- name: ConfirmModelCandidate :one
-- 状态条件与写入在同一条语句里，并发确认只有一次可以写审计。
UPDATE models
SET status = 'active', updated_at = GREATEST(now(), updated_at)
WHERE slug = @slug AND status = 'candidate' AND resolution = 'exact'
RETURNING id;

-- name: ListModelCandidateSuggestions :many
-- 实时查本地镜像；用子串而非 LIKE，模型名称中的 % 和 _ 不会变成通配。
WITH needle AS (
    SELECT btrim(regexp_replace(lower(sqlc.arg(model_name)::text), '[[:space:]_-]+', ' ', 'g')) AS name
)
SELECT i.source,
       i.provider_id,
       i.external_id,
       i.name,
       i.provider_name,
       COALESCE(strpos(i.canonical_id, '/') > 1
           AND i.provider_id = split_part(i.canonical_id, '/', 1), false)::bool AS official,
       COALESCE(owner.slug, '')::text AS owner_slug
FROM model_catalog_items i
CROSS JOIN needle
LEFT JOIN model_offerings offering
    ON offering.authority = i.source AND offering.provider_id = i.provider_id
    AND offering.external_id = i.external_id
LEFT JOIN models owner ON owner.id = offering.model_id
WHERE i.source = sqlc.arg(catalog_source)
  AND needle.name <> ''
  AND (strpos(regexp_replace(lower(i.name), '[[:space:]_-]+', ' ', 'g'), needle.name) > 0
       OR strpos(regexp_replace(lower(i.external_id), '[[:space:]_-]+', ' ', 'g'), needle.name) > 0
       OR strpos(regexp_replace(lower(i.canonical_id), '[[:space:]_-]+', ' ', 'g'), needle.name) > 0)
ORDER BY official DESC, i.name, i.provider_name, i.id
LIMIT sqlc.arg(row_limit)::int;
