-- 0051：停用两个尚未接入业务消费的站点参数（#800）。
--
-- `demo.cover_max_megapixels`（DEMO-005）：封面上传与图片处理链路尚未落地——投稿与
-- 编辑只接收作品文件（单文件 / zip）或外链，没有封面字段，也没有图片解码 / 像素校验；
-- `demos` / `demo_revisions` 的封面列只有读路径与种子数据，没有应用写入方。
--
-- `modelsdev.search_official_only`（模型导入页默认只看官方来源）：导入页当前用
-- `GET /api/v1/models/upstream` 搜索本地镜像，SQL 不过滤官方来源，页面也没有官方
-- 过滤开关；`GetSiteSettingBoolean` 只被 `modelsdev.sync_enabled` 读取。
--
-- 两键自 2026-11-01 全仓盘点进入 setting_keys，却一直没有业务消费方；保留为可编辑
-- 站点参数会让管理员误以为改动能生效。按设置域设计 D12 用 `is_active = false` 停用：
-- 键与已有 site_settings 值行都保留（历史覆盖值与审计快照仍对得上），
-- `GET /api/v1/admin/settings` 只返回启用中的键，`PUT` 对停用键返回 422。
-- 等对应业务能力真正落地后，再各加一条 migration 重新启用并补行为测试。
UPDATE setting_keys
SET is_active = false
WHERE scope = 'site'
  AND key IN ('demo.cover_max_megapixels', 'modelsdev.search_official_only');
