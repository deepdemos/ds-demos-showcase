-- 分类目录、作品分类的读写。
--
-- 数据从哪来：`db/migrations/0018_classification_seed.sql`（旧站三个内容分类键
-- 归并成 92 条）。本文件只负责读与写，不负责词表内容。
--
-- # 维度顺序的唯一出处
--
-- 三个维度的顺序（形态 → 技术 → 题材）记在 `classification_dimensions.sort` 里，
-- 所以这里的每条查询都 join 它拿顺序，而不是写 `CASE WHEN dimension='genre' THEN 0`。
-- 按字母排会得到 genre → subject → technique，那是错的。

-- name: ListDimensions :many
-- 维度元数据。列表页要按它分组显示，所以带 label / sort / mode。
-- 只出 active：deprecated 的维度留着行是为了让老数据还能 join 出名字。
SELECT dimension, label, description, mode, tier, sort
FROM classification_dimensions
WHERE status = 'active'
ORDER BY sort, dimension;

-- name: ListClassifications :many
-- 全部可用的分类项，带**已发布作品**的引用数。
--
-- 计数口径必须与 ListPublishedDemos 的可见性判据一致（见 demos.sql 文件头），
-- 否则筛选器上写着「游戏 230 件」而点进去列表只有 12 条——同一件事的两个答案。
-- 用 EXISTS 而不是 join：一件作品在同维度挂两项时不该被数两次。
SELECT c.id, c.dimension, c.slug, c.label, c.description, c.parent_id, c.aliases, c.sort,
       dm.sort AS dimension_sort,
       (
           SELECT count(*)
           FROM demo_classifications dc
           JOIN demos d ON d.id = dc.demo_id
           WHERE dc.classification_id = c.id
             AND d.published_revision_id IS NOT NULL
             AND d.lifecycle_state = 'published'
             AND d.deleted_at IS NULL
             AND d.erased_at IS NULL
             AND EXISTS (SELECT 1 FROM demo_listed_channels ch
                         WHERE ch.demo_id = d.id)
       )::int AS demo_count
FROM classifications c
JOIN classification_dimensions dm ON dm.dimension = c.dimension
WHERE c.status = 'active'
ORDER BY dm.sort, c.sort, c.slug;

-- name: GetClassificationsBySlugs :many
-- 投稿与更新时把一批 slug 解析成 id。
--
-- **不按 status 过滤**：已 deprecated 的项仍可被历史版本继续引用（删一个分类
-- 不该让老作品报错）。新建引用时调用方只该传 active 的，那是调用方的责任，
-- 这里负责「认得出」。
SELECT id, dimension, slug, status
FROM classifications
WHERE slug = ANY(sqlc.arg(slugs)::text[]);

-- name: InsertDemoClassification :exec
INSERT INTO demo_classifications (demo_id, dimension, classification_id)
VALUES ($1, $2, $3)
ON CONFLICT (demo_id, dimension, classification_id) DO NOTHING;

-- name: DeleteDemoClassifications :exec
-- 整体替换语义：先清空这件作品的全部分类，再按新的一批插入。
-- 与 modelSlugs 一致（multipart 里「没传」与「传空」无法区分）。
DELETE FROM demo_classifications WHERE demo_id = $1;

-- name: ListDemoClassifications :many
SELECT c.dimension, c.slug, c.label
FROM demo_classifications dc
JOIN classifications c ON c.id = dc.classification_id
JOIN classification_dimensions dm ON dm.dimension = c.dimension
WHERE dc.demo_id = $1
ORDER BY dm.sort, c.sort, c.slug;

-- name: GetClassificationDimensionMode :one
-- 提案入口用它判断维度是否开放。`fixed` 维度不接受自助提案；
-- 未登记维度在 SQL 层就是 ErrNoRows，调用方按 400 处理。
SELECT mode
FROM classification_dimensions
WHERE dimension = $1;

-- name: ListAdminClassifications :many
-- 管理端全量词表。与 ListClassifications 的差别只有两处：
-- 1) 不按 status 过滤——退役、合并后的行都要看得见；
-- 2) demo_count 数**全部**引用（含未发布 / 下架），因为合并要搬的就是这些行。
SELECT c.id, c.dimension, c.slug, c.label, c.description,
       c.parent_id, c.merged_into_id, c.aliases, c.sort, c.status,
       dm.sort AS dimension_sort,
       (SELECT count(*) FROM demo_classifications dc
        WHERE dc.classification_id = c.id)::int AS demo_count,
       (SELECT count(*) FROM classifications child
        WHERE child.parent_id = c.id
          AND child.status = 'active')::int AS child_count
FROM classifications c
JOIN classification_dimensions dm ON dm.dimension = c.dimension
ORDER BY dm.sort, c.sort, c.dimension, c.slug;

-- name: GetAdminClassification :one
-- 与 ListAdminClassifications 同一列集：动作成功后按 id 回读，响应形状与列表项一致。
SELECT c.id, c.dimension, c.slug, c.label, c.description,
       c.parent_id, c.merged_into_id, c.aliases, c.sort, c.status,
       dm.sort AS dimension_sort,
       (SELECT count(*) FROM demo_classifications dc
        WHERE dc.classification_id = c.id)::int AS demo_count,
       (SELECT count(*) FROM classifications child
        WHERE child.parent_id = c.id
          AND child.status = 'active')::int AS child_count
FROM classifications c
JOIN classification_dimensions dm ON dm.dimension = c.dimension
WHERE c.id = $1;

-- name: GetClassificationForUpdate :one
-- 单个动作（改名 / 退役）锁一行，读的列只够做判定。
SELECT id, dimension, slug, label, status, parent_id, merged_into_id
FROM classifications
WHERE id = $1
FOR UPDATE;

-- name: LockClassificationsForUpdate :many
-- 合并要同时锁住源与目标。按 id 排序加锁，两个反向合并请求不会互相等待成死锁。
SELECT id, dimension, slug, label, status, parent_id, merged_into_id
FROM classifications
WHERE id = ANY($1::bigint[])
ORDER BY id
FOR UPDATE;

-- name: CountClassificationChildren :one
-- 只数 **active** 子项。
--
-- 已退役的子项不会因为父项退役或合并而变得不可用，也不需要再改挂到别处；
-- 把它一起数进来，退役子项就会永久锁死父项（既不能退役也不能合并，且没有任何
-- 操作能解开）。提示文案让人去「先把子项改挂到别处」，指的正是这些还活着、
-- 投稿时还能被选中的子项。
SELECT count(*)::int AS child_count
FROM classifications
WHERE parent_id = $1
  AND status = 'active';

-- name: DeleteDuplicateDemoClassificationRefs :exec
-- 合并去重：同一件作品同时挂着源项与目标项时，先删源行，
-- 否则下一步 UPDATE 会撞 demo_classifications 的主键。
DELETE FROM demo_classifications AS source
USING demo_classifications AS target
WHERE source.classification_id = $1
  AND target.classification_id = $2
  AND target.demo_id = source.demo_id
  AND target.dimension = source.dimension;

-- name: MoveDemoClassificationRefs :exec
-- 合并迁关联：源项的历史引用整体改指目标项，作品本身不动。
UPDATE demo_classifications
SET classification_id = $2
WHERE classification_id = $1;

-- name: MergeClassification :execrows
-- 软删：源行保留，`merged_into_id` 就是「它去了哪」的唯一线索。
-- 带 `AND status = 'active'`：调用方按受影响行数确认「这一次真的改了 1 行」，
-- 0 行说明状态在判定与写入之间变了，不该继续写审计。
UPDATE classifications
SET status = 'deprecated',
    merged_into_id = $2,
    updated_at = now()
WHERE id = $1
  AND status = 'active';

-- name: RedirectMergedInto :exec
-- 多跳合并收敛成单跳：A 已经指向 B，现在 B 又被合并到 C —— A 直接改指 C。
--
-- 必须与 MergeClassification 同一事务、且在它之后：先写 B→C，再来改「指向 B 的行」。
-- 不重定向的话，历史引用得爬两跳才到归宿，中间任何一环被清理都会断在半路；
-- 而且 `merged_into_id` 的语义会分裂成「可能是终点，也可能只是下一站」。
UPDATE classifications
SET merged_into_id = sqlc.arg(target_id),
    updated_at = now()
WHERE merged_into_id = sqlc.arg(source_id);

-- name: RetireClassification :execrows
-- 退役只改状态，不动引用：详情页仍要显示历史值（TAG-008）。
-- 与 MergeClassification 同口径：受影响行数必须是 1，调用方才写审计。
UPDATE classifications
SET status = 'deprecated',
    updated_at = now()
WHERE id = $1
  AND status = 'active';

-- name: RenameClassification :exec
-- 只改展示名；slug 是不可变键，改名不能让链接失效。
UPDATE classifications
SET label = $2,
    updated_at = now()
WHERE id = $1;

-- name: ListClassificationsForDemos :many
-- 列表页一次取回一整页作品的分类（一条查询，不是一件一次）。
--
-- 返回的是扁平行，Go 侧按 demo_id 分组。用 json_agg 一次拼成 JSON 也能做，
-- 但那会把「分类的形状」写进 SQL，而形状是契约的事。
SELECT dc.demo_id, c.dimension, c.slug, c.label
FROM demo_classifications dc
JOIN classifications c ON c.id = dc.classification_id
JOIN classification_dimensions dm ON dm.dimension = c.dimension
WHERE dc.demo_id = ANY(sqlc.arg(demo_ids)::bigint[])
ORDER BY dc.demo_id, dm.sort, c.sort, c.slug;
