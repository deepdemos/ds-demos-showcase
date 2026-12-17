-- 渠道主数据（`channels`，迁移 0010）。
--
-- 与 `demo_channels` 的两条查询分开：那是「某件作品已发布到哪些渠道」，这里回答
-- 「渠道本身有哪些、哪些可选」。管理端下拉选项与渠道展示名都读这一份，不写死
-- `deep` / `astra`。

-- name: ListChannels :many
-- 全部渠道，含已停用（deprecated）。已停用的仍要返回：挂在旧渠道上的作品需要
-- 显示它的名字，界面再按 status 把它从「可选」里排除。顺序由主数据的 sort 决定。
SELECT code, name, sort, status
FROM channels
ORDER BY sort, code;
