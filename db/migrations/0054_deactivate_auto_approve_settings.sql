-- 0054 停用未接入的自动审核站点参数（#798）
--
-- `demo.auto_approve` 与 `demo.anonymous_auto_approve` 登记在 setting_keys（SET-001），
-- 但当前新栈的投稿链路从未读取它们：`POST /api/v1/demos` 强制登录（没有匿名投稿
-- 入口、`guest_name` 写入方或信任发布通道），`CreateDemo` 写死 moderation_state='pending'
-- 与 lifecycle_state='draft'，审核通过只改审核态和对外版本指针，必须再经 publish 才公开
-- （审核通过 ≠ 已发布）。两键可查看、可保存、可落审计，却不改变任何投稿结果。
--
-- #798 负责人已确认（见 https://github.com/deepdemos/ds-demos-showcase/issues/798#issuecomment-7889110944 ）：
-- 暂不支持自动审核，保持现有审核 + 发布两步流程。按设置域 D12，沿用
-- 迁移 `0051_inactive_unwired_settings.sql` 的同一处置，把两键 is_active 置为 false：
-- 注册行与已有 site_settings 值行保留（不删除、不改写；历史审计快照仍有锚点），
-- `GET /api/v1/admin/settings` 只返回活跃键（后台 /admin/settings 不再展示两键），
-- `PUT /api/v1/admin/settings` 对停用键返回 422。即使库里留有 true 值也不影响投稿。
-- 等自动审核真正接入（含匿名投稿口径确定）时再加一条 migration 重新启用，
-- 并补默认值/覆盖值的行为测试与文档同步。
UPDATE setting_keys
SET is_active = false
WHERE scope = 'site'
  AND key IN ('demo.auto_approve', 'demo.anonymous_auto_approve');
