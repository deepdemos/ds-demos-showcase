-- 提案的通知接收者（#595）。
--
-- 为什么单独一个文件：`proposals.sql` 是提案域最热的冲突点（#593 的批准执行器也要改它）。
-- sqlc 按目录扫描，新开一个文件就不必逐行对齐别人的改动。
--
-- 为什么按「提案 id」查而不是按 user id：通知的接收者是**这条提案的提交人**，
-- 不是「当前登录的谁」。接收者与操作者是不是同一个人，由调用方拿 created_by 判。

-- name: GetProposalNotifyTarget :one
-- 通知接收者：提案提交人对应的账号（`proposals.created_by → users.sub → accounts`）。
-- 提交人注销时 account_id 为 NULL，调用方跳过——与 GetDemoNotifyTarget 同一口径。
--
-- 左连两张表而不是内连：`created_by` 可以是空的（管理员 / 导入写的提案没有提交人），
-- 「提案存在但没有提交人」与「提案不存在」是两种不同的事，调用方读到同一行、不同的空值。
SELECT ac.id AS account_id
FROM proposals p
LEFT JOIN users u ON u.id = p.created_by
LEFT JOIN accounts ac ON ac.sub = u.sub
WHERE p.id = @id
  AND p.erased_at IS NULL;
