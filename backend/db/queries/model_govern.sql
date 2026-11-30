-- 模型治理写路径（#599）：下架 / 重新上架。
--
-- 为什么新开一个文件：`models.sql` 是模型域最大的合并冲突点（41 条查询 / 900 行，
-- 见 PROTOCOL §8 第 5 条），本票的两条状态跃迁单独成文件，合并时不必逐行对齐。
-- 锁行那条在 `model_confirm.sql`（`LockModelForGovern`）：确认 / 下架 / 重新上架
-- 三个治理动作共用同一把锁——它们的形状就是「读当前状态 → 判定跃迁合不合法 → 条件写回」，
-- 每个动作各写一条 `SELECT … FOR UPDATE` 只会让三条判定慢慢漂开。

-- name: DelistModel :one
-- 下架：置 deprecated，并**显式清空归宿**。
--
-- 为什么两件事必须一条语句完成：「已下架」的判据是「已退役 **且** 没有归宿」
-- （模型域 §4.7.8）。只改 status 会留下「退役 + 还指着老归宿」的中间态，读路径会把它
-- 读成「已合并」，而操作者刚才做的明明是下架。
--
-- 条件 `status <> 'deprecated'` 写在 WHERE 里（与确认那条同一写法）：命中 0 行说明
-- 这条刚被别人改过（或本来就是退役状态），调用方回 409 并回滚整个事务。
UPDATE models
SET status = 'deprecated',
    merged_into_id = NULL,
    updated_at = now()
WHERE id = @id
  AND status <> 'deprecated'
RETURNING id;

-- name: RestoreModel :one
-- 重新上架：只接受「已下架」（deprecated **且** 没有归宿），落地状态是 active。
--
-- `merged_into_id IS NULL` 是这里最关键的一半：已合并的模型要恢复得走撤销合并（#598），
-- 那会把归宿指针一起处理；这里若放行，会把归宿悄悄抹掉，历史链接就此失去去向。
--
-- 为什么恢复后是 active 而不是「恢复成下架前的状态」：上架就是一次背书，候选那一步
-- （等人确认）已经被这次决定跳过了——与「手动新建直接 active」同一个口径。
UPDATE models
SET status = 'active',
    updated_at = now()
WHERE id = @id
  AND status = 'deprecated'
  AND merged_into_id IS NULL
RETURNING id;

-- name: LockModelForGovern :one
-- 治理动作的第一步：锁住这条模型，并读出它现在是什么状态。
--
-- 为什么下架 / 重新上架共用这一条（确认那条没有用它，见注释）：三个动作都是
-- 「读当前状态 → 判定这次跃迁合不合法 → 条件写回」的形状，锁的语义完全一样，
-- 判定各自在 Go 里。给每个动作各写一条 `SELECT … FOR UPDATE` 只会让三条判定漂成三种。
--
-- 为什么要 FOR UPDATE：并发的两次下架只有一次能看到「还不是 deprecated」，另一次拿到
-- 的已经是退役的行，据此回 409——而不是两条都「下架成功」、各写一条审计。
--
-- 确认（#597 的落地）没用这条：它把判定写进了 UPDATE 的 WHERE（`status = 'candidate'`），
-- 一步到位、没有「读—判—写」的窗口。这里要锁是因为下架 / 上架要先读 `merged_into_id`
-- 才能说清「已合并」与「已下架」的区别，而那个判定不能只靠 UPDATE 的 0 行结果。
SELECT id, slug, name, status, COALESCE(merged_into_id, 0)::bigint AS merged_into_id
FROM models
WHERE id = @id
FOR UPDATE;
