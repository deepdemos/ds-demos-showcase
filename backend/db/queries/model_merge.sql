-- 合并 / 撤销合并（#598 / 模型域 §4.4）。
--
-- 为什么单独一个文件：`models.sql` 是模型域最大的合并冲突点（41 条查询 / 900 行），
-- 本票的查询单独成文件，与别的票合并时不必逐行对齐（PROTOCOL §8 第 5 条）。
--
-- 这一组查询只做「改指针与搬认领」，不碰作品声明：合并**不搬** `demo_revision_models`
-- （展示与解析靠读侧沿指针走到尽头），那正是撤销合并可逆的前提。

-- name: LockModelsForMerge :many
-- 合并事务的第一步：把「源 + 归宿」两行一起锁住。
--
-- 为什么一条语句锁两行：分别锁时 A→B 与 B→A 并发会各自持有对方要的行（死锁）。
-- PostgreSQL 在带 ORDER BY 的 FOR UPDATE 里按 ORDER BY 的顺序取锁，两笔合并的加锁
-- 顺序因此一致，第二笔只会排队。撤销合并也用这一条（只传一个 id）。
SELECT m.id,
       m.slug,
       m.name,
       m.status,
       COALESCE(m.merged_into_id, 0)::bigint AS merged_into_id,
       COALESCE((SELECT t.slug FROM models t WHERE t.id = m.merged_into_id), '')::text AS merged_into_slug
FROM models m
WHERE m.id = ANY(sqlc.arg(model_ids)::bigint[])
ORDER BY m.id
FOR UPDATE;

-- name: ModelMergeChainAhead :many
-- 从起点沿 `merged_into_id` 往前走，把整条链读出来（写侧防环 / 层数上限）。
--
-- 为什么写侧要自己走一遍：读侧的环识别靠视图 `model_merge_targets` 的 `depth < 20`
-- 兜住，那要求数据已经就范；写侧要在**把环造出来之前**认出来，所以带上走过的路
-- （path 列）：下一步要去的节点已经在路上就停住，由调用方判「链上有环」。
--
-- `max_depth` 传运行手册第 10 条的登记值（20）：走满就停，由调用方判「超限」。
-- 三种停法（正常到头 / 环 / 悬空）用「最后一行的 next_id 落没落到已走过的集合里、
-- 对应的行存不存在」区分，SQL 只负责把链忠实读出来。
WITH RECURSIVE walk AS (
    SELECT m.id,
           COALESCE(m.merged_into_id, 0)::bigint AS next_id,
           1 AS depth,
           ARRAY[m.id] AS path
    FROM models m
    WHERE m.id = sqlc.arg(start_id)
    UNION ALL
    SELECT t.id,
           COALESCE(t.merged_into_id, 0)::bigint,
           w.depth + 1,
           w.path || t.id
    FROM walk w
    JOIN models t ON t.id = w.next_id
    WHERE w.depth < sqlc.arg(max_depth)::int
      AND NOT (t.id = ANY (w.path))
)
SELECT id, next_id, depth
FROM walk
ORDER BY depth;

-- name: ModelMergeDeepestDescendant :one
-- 源模型「下游」有多深：有多少条链以它作归宿——层数上限的另一半。
--
-- 只看归宿那一边会漏掉真正的风险：把一个已经有 N 层下游的模型接到别人后面，那条链的
-- 总深度是 N+1。读侧的窗口是 20 层，越过的模型会被截断在第 20 层那个成员上，从此
-- 「合并到底」不再成立。所以合并之前要把 N 也算进来。
--
-- 环同样用 path 兜住（脏数据下游成环时不会无限递归），结果只用来比较大小。
WITH RECURSIVE down AS (
    SELECT m.id, 0 AS depth, ARRAY[m.id] AS path
    FROM models m
    WHERE m.id = sqlc.arg(root_id)
    UNION ALL
    SELECT m.id, d.depth + 1, d.path || m.id
    FROM down d
    JOIN models m ON m.merged_into_id = d.id
    WHERE d.depth < sqlc.arg(max_depth)::int
      AND NOT (m.id = ANY (d.path))
)
SELECT COALESCE(MAX(depth), 0)::int AS deepest
FROM down;

-- name: SetModelMerged :one
-- 源模型置「已退役 + 有归宿」。
--
-- 条件写在 WHERE 里（与确认的 SetModelStatus 同一写法）：命中 0 行说明这行刚被别的
-- 请求改过，调用方回 409 并回滚整个事务。「已退役 + 有归宿」这一对值不能只写进去
-- 一半——#599 的「已下架」正是靠 `merged_into_id` 为空来区分，半个状态会让同一条模型
-- 同时看起来像「已合并」与「已下架」。
UPDATE models
SET status = 'deprecated',
    merged_into_id = sqlc.arg(target_id),
    updated_at = now()
WHERE id = sqlc.arg(id) AND status <> 'deprecated' AND merged_into_id IS NULL
RETURNING id;

-- name: RestoreModelFromMerge :one
-- 撤销合并：源模型回到「原来的状态 + 没有归宿」。
--
-- `status` 从合并时写下的那条审计读（撤销合并按审计快照恢复），不在这里猜。
-- 同样用条件写：行已经不是「deprecated + 指向这个归宿」时命中 0 行，调用方回 409。
UPDATE models
SET status = sqlc.arg(status),
    merged_into_id = NULL,
    updated_at = now()
WHERE id = sqlc.arg(id) AND status = 'deprecated' AND merged_into_id = sqlc.arg(target_id)
RETURNING id;

-- name: DeleteDuplicateModelOfferings :execrows
-- 合并搬认领前的去重：目标已有同一三元组时**删源行、保目标行**（不报错、不留脏行）。
--
-- **今天这条分支命中不了**：`model_offerings` 的唯一键是
-- `(authority, provider_id, external_id)`，一个三元组在全库只能有一行，所以同一个三元组
-- 不可能同时挂在源与归宿上（0028 迁移的注释解释了这个键为什么带 provider 维度）。
-- 保留它是因为这条规则是设计写下的（模型域 §4.4），而且唯一键将来若按模型维度放宽
-- （端点上报那条线在讨论），没有它这次合并就会以 23505 收场、留下半截状态。
DELETE FROM model_offerings s
USING model_offerings t
WHERE s.model_id = sqlc.arg(source_id)
  AND t.model_id = sqlc.arg(target_id)
  AND s.authority = t.authority
  AND s.provider_id = t.provider_id
  AND s.external_id = t.external_id;

-- name: MoveModelOfferings :many
-- 把源模型的认领行改指归宿，返回被搬走的行 id。
--
-- 为什么要返回 id：撤销合并要「按审计快照搬回来」。源模型自己记不住「哪些认领是这次
-- 合并搬走的」——只看 `model_id = 归宿` 会把别的合并搬来的行也一起抢回去。id 记进
-- 合并审计的 after，撤销时按它精确回搬。
UPDATE model_offerings
SET model_id = sqlc.arg(target_id)
WHERE model_id = sqlc.arg(source_id)
RETURNING id;

-- name: MoveModelOfferingIDs :execrows
-- 撤销合并：把当初搬走的那批认领行搬回来。
--
-- 两个条件缺一不可：id 在合并审计记下的那批里，且**现在还挂在归宿上**。期间被别人
-- 手工改指到第三条模型的行不抢回来——撤销合并恢复的是「这一次合并做过的事」，
-- 不是把归宿名下的认领清空。
UPDATE model_offerings
SET model_id = sqlc.arg(to_id)
WHERE id = ANY(sqlc.arg(offering_ids)::bigint[])
  AND model_id = sqlc.arg(from_id);

-- name: LatestModelMergeAudit :one
-- 撤销合并要读的那条快照：合并时写下的 before / after。
--
-- 为什么以审计为唯一事实源：`models` 上没有「合并前是什么状态」的列（也不该为此加列），
-- 而审计本来就是「谁在什么时候把它改成了什么」的账。没有这条审计 = 手工改库写下的
-- 合并，原状态无从判断——撤销必须拒绝，不能猜一个 active。
SELECT before, after
FROM audit_log
WHERE entity_type = 'model'
  AND entity_id = sqlc.arg(entity_id)
  AND action = 'merge'
ORDER BY id DESC
LIMIT 1;
