-- 0044：编辑 / 回滚进入复审时，已审核的对外版本继续公开。
--
-- current_revision_id 回到 pending 不等于 published_revision_id 已失效。
-- 首次投稿待审没有 published_revision_id，不能因指针相同就提前公开。
CREATE OR REPLACE VIEW demo_public_demos AS
SELECT d.id AS demo_id
  FROM demos d
 WHERE d.published_revision_id IS NOT NULL
   AND (d.moderation_state = 'approved' OR d.current_revision_id <> d.published_revision_id)
   AND d.lifecycle_state = 'published'
   AND d.deleted_at IS NULL
   AND d.erased_at IS NULL
   AND EXISTS (
       SELECT 1 FROM demo_listed_channels c WHERE c.demo_id = d.id
   );

-- demo_models 仍是作者 / 提案流程的当前 revision 读视图，不能改其语义。
-- 新增公开专用读视图，让模型页与公开作品详情一致读 published_revision_id。
CREATE VIEW demo_public_models AS
SELECT d.id AS demo_id, rm.model_id, rm.provider_id, rm.serving_note, rm.source
  FROM demos d
  JOIN demo_revision_models rm ON rm.revision_id = d.published_revision_id;

COMMENT ON VIEW demo_public_models IS '公开读路径的模型归属：按 published_revision_id 派生，与公开作品详情一致。';
COMMENT ON VIEW demo_public_demos IS
    '公开可见作品的 id 集合（已审核对外版本 + published + 未删 + 有 listed 渠道）；当前稿件复审不改变旧版公开性。';
