# kernel 边界：七个候选的结论

本文回答 #156：盘一遍 kernel 层除验证码之外的候选能力。判定标准来自
[后端分层约定](后端分层约定.md) 的三条判据——**真实调用方、机制与业务域无关、
留在域里会被 L3 挡住**，三条全中才该下沉。结论是：一个已经在 kernel，两个不该进
kernel，四个现在不下沉；这不是一次搬迁计划，没有真实调用方就不提前造抽象。

## 结论表

| 候选 | 结论 | 判据 1 真实调用方 | 判据 2 机制与域无关 | 判据 3 留在域里会被 L3 挡住 | 一句话 |
| --- | --- | --- | --- | --- | --- |
| 邮件验证码 | 已在 kernel，保留 | ✅ | ✅ | ✅ | 三个 purpose 已被身份域真实使用 |
| 一次性令牌 | 现在不下沉 | ❌ | ✅ | ✅ | 邀请/改邮箱没有实现；重置密码是六位码 |
| 频率限制 | 现在不下沉 | ✅ | ❌ | — | 登录多层锁定与提案日配额是两套策略，只有计数这一点可共用 |
| 文件/图片处理 | 现在不下沉 | ❌ | ✅ | — | 只有格式白名单与预览 MIME，没有处理管线 |
| 内容可见性谓词 | 现在不下沉 | ❌ | ❌ | — | 状态是 Demo 与标准对象的业务语义，只有 Demo 使用 |
| 审计留痕 | 不该进 kernel | ✅ | ❌ | — | 治理语义；该由治理域经窄接口提供 |
| 全文检索/模糊匹配 | 不该进 kernel，归 platform | ✅ | ❌ | — | 索引与查询是基础设施；现为各域 SQL 子串匹配 |

## 1. 邮件验证码：已在 kernel，保留

**现状**：`backend/internal/kernel/verification/verification.go:29` 的 `Purpose` 是自由字符串，
三个取值 `login_challenge` / `reset_password` / `verify_email` 由调用方传入（同文件
`:33`、`:38`、`:46`）。包内不 import `domain` 或 `net/http`：`go list` 的依赖只有标准库、
pgx 与生成的 `store`。调用方都在身份域：`register.go:42`、`emailcode.go:55`、`login.go:93`、
`reset.go:54` 与 `:92`、`verifyemail.go:63` 与 `:113`；`service.go:30` 由 `cmd` 注入。
发送频率 `perMinute` / `perHour`（`verification.go:54-55`）是验证码机制自身的一部分。

**三条判据**：1. ✅ 身份域五条流程真实调用，不是「将来可能」；2. ✅ 生成、哈希、有效期、
一次性、发送频率都不认识登录或注册；3. ✅ 若住在 `domain/identity`，其它域会被 L3 挡住。

**结论**：保留在 `kernel/verification`。新增场景只加 purpose，不加内核分支。

**触发条件**：第二个域需要验证码时直接复用本包；只有存储或投递语义真的不同（例如链接令牌、
不同有效期），才评估拆子包。

## 2. 一次性令牌（邀请 / 重置密码 / 改邮箱确认）：现在不下沉

**现状**：重置密码不是链接令牌，而是 `verification.PurposeResetPassword` 的六位码：
`backend/internal/domain/identity/reset.go:54` 生成、`:92` 消费，位数由
`backend/internal/kernel/verification/verification.go:51` 的 `CodeDigits = 6` 决定。
邀请在 `backend` / `api` / `db` 里没有任何实现（`grep -rni invite` 为 0）；`email_change` 只出现在
`db/schema/10-identity.sql:133` 的审计事件枚举、`db/migrations/0002_verification_codes.sql:7`
的注释和验证码测试里。当前没有 `kernel/token`，也没有链接令牌的存储表。

**三条判据**：1. ❌ 邀请与改邮箱没有调用方，重置密码用的是六位码；2. ✅ 链接令牌的随机字节、
哈希、有效期、一次性是通用机制；3. ✅ 若先在身份域实现，其它域会被 L3 挡住——但第 1 条不成立时，
这一条没有意义。

**结论**：现在不下沉，不新建 `kernel/token`。提前造接口只会得到没有真实语义要验证的空壳。

**触发条件**：邀请、链接式重置或改邮箱确认出现第一个真实调用方时再评估；先比较它与
`verification` 的存储、有效期、一次性语义是否真的不同，再决定复用还是单开子包。

## 3. 频率限制：现在不下沉

**现状**：登录限流内联在身份域。`backend/internal/domain/identity/login.go:39-45` 定义三层阈值
（同账号 + 同 IP 10 次、同 IP 50 次延迟、同 IP 每小时 200 次），`:272` 的 `checkRateLimits`
在 `:287-308` 判定、`:311-322` 的 `record` 写尝试记录；登录调用点在 `Login`（`:75`）。
发验证码另有 IP 小时配额：`emailcode.go:80` 的 `emailCodeIPHourlyLimit = 20`，由 `:86` 判定。
提案侧还有第二处真实限流：`backend/internal/httpapi/proposals_public.go:136-150` 限制同一账号
24 小时内最多 `proposalDailyCap` 条提案，调用 `CountProposalsByCreatorSince`，超限返回
`429 api.RateLimited`。`verification.go:54-55` 的频率是验证码机制自身的发送频率，不是通用计数器。

**三条判据**：1. ✅ 登录（多层失败窗口）与提案（业务表 24 小时计数）两处真实调用；2. ❌ 两处
「机制」并不相同——登录是多窗口 + 15 分钟锁定 + 2 秒延迟，提案是去重后的业务表计数；共同点只有
「按 key 数窗口内的条数」，抽成 kernel 只能抽一个很薄的计数器，策略仍留在两处，换域调用内部逻辑
要重写；3. — 两处分别在身份域与 `httpapi`，没有跨域 Go import 被 L3 挡住，重复的是各自 SQL。

**结论**：现在不下沉，不新建 `kernel/ratelimit`。搬进 kernel 会让它认识登录失败语义，违反 L6；
把验证码内部频率或提案日配额当成通用限流，则是把三个不同策略混成一个。

**触发条件**：通知、投稿或评论出现第三个真实调用方，且愿意共用一张独立的事件/计数表时，
先抽**计数原语**（放 `platform`），阈值、窗口与惩罚策略留在各自域；是否再往上收一层，
等第二个调用方给出同一套机制的证据。

## 4. 文件 / 图片处理：现在不下沉

**现状**：只有 Demo 投稿的扩展名白名单——`backend/internal/domain/demo/shapes.go:33-42` 的
`singleFileKinds`；以及预览响应的 MIME 映射——`backend/internal/httpapi/preview.go:409-448` 的
`contentTypeOf`。没有缩略图、EXIF 抹除或图片解码：`grep -rni 'thumbnail|exif|image.Decode'`
在非测试 Go 代码里为 0。头像是只读字段：`backend/internal/httpapi/users.go:93-95` 把 `AvatarUrl`
原样回给前端，没有上传或处理；schema 的 `cover_thumb_url` / `cover_inline`
（`db/schema/30-demo.sql:12-13`）也没有代码生成。

**三条判据**：1. ❌ 文件处理管线不存在，唯一调用方是 Demo 投稿，头像上传尚未落地；
2. ✅ 格式嗅探、解码、缩略图、EXIF 处理换一个域也成立；3. — 没有第二个真实调用方。

**结论**：现在不下沉。即使将来下沉，也大概率属于 `platform`（存储 / 媒体基础设施），
不是 kernel：kernel 收的是有业务含义的跨域机制，图片管线是基础设施。

**触发条件**：头像上传或封面处理落地、出现第二个调用方时，评估把格式校验、缩略图与 EXIF 抹除
放进 `platform/storage` 或新的媒体适配层；解码内存上限、压缩炸弹等安全约束应在那一层统一。

## 5. 内容可见性谓词（archived / removed / erased）：现在不下沉

**现状**：状态在 Demo 域。`db/schema/30-demo.sql:35` 的 `lifecycle_state` 只允许
`draft / published / archived / removed`；删除与擦除是时间戳列（同文件 `:22-23` 的
`deleted_at` / `erased_at`），不是枚举状态。状态机在
`backend/internal/domain/demo/lifecycle.go`：`Archive`（`:84`）、`Unarchive`（`:91`）、
`transition`（`:103`）、`SoftDelete`（`:144`）、`RestoreDeleted`（`:196`）。公开判定集中在 SQL 视图：
`db/migrations/0022_demo_public_demos.sql:17` 创建，`db/migrations/0046_public_demos_during_review.sql:5`
重新定义，同时检查 published、未删、未擦除与 listed 渠道。`domain/entity` 与 `domain/model`
里没有这类可见性判定（`grep -rni` 为 0）。

**三条判据**：1. ❌ 只有 Demo 一套状态；2. ❌ 哪些状态对外可见、擦除后保留什么是标准对象与
业务语义，kernel 不该认识；3. — 没有第二个域验证 L3。

**结论**：现在不下沉。搬进 kernel 会让它认识 moderation / lifecycle 语义，违反 L6；
公开判定的权威定义已是 SQL 视图 `demo_public_demos`（存量查询按 `0022` 注释逐步收敛），继续沿用。

**触发条件**：第二个域出现同一套状态机时，先判断共享的是 **SQL 视图**还是领域策略；
即便共享，也优先放数据库或各域只读查询，而不是 kernel。

## 6. 审计留痕：不该进 kernel

**现状**：非测试代码有 17 处写 `audit_log`：16 处直接调用 `store.InsertAuditLog`——Demo 域 6 处
（`channels.go:155`、`:248`，`featured.go:177`，`lifecycle.go:282`，`publish.go:221`，
`review.go:137`），`httpapi` 10 处（`appeals_admin.go:260`、`benchmarks_import.go:117`、
`model_confirmation.go:146`、`model_delist.go:308`、`model_import_apply.go:212`、
`model_merge.go:347` 与 `:548`、`model_write.go:266`、`proposal_model_approve.go:322`、
`proposals.go:553`）；另有身份域 `domain/identity/grant.go:206` 调用
`store.InsertRoleSetAudit`（SQL 见 `backend/db/queries/identity.sql:250-259`）；`domain/model`
没有直接调用。参数带治理语义：`backend/internal/store/review.sql.go:146-155` 的
`InsertAuditLogParams` 含 `action` / `entity_type` / `reason`，表在
`db/schema/20-governance.sql:104`。当前没有 `domain/governance`。

**三条判据**：1. ✅ 17 处写入是实打实的重复；2. ❌ `entity_type` / `action` / `reason`
是治理域业务词汇，kernel 认识它们就开始对治理有意见；3. — 正确解法不是 L3 例外，而是
「使用方声明窄接口、治理域实现、`cmd` 注入」。

**结论**：不该进 kernel。把 `InsertAuditLog` 搬进 kernel 只会让 kernel 变成治理域的第二个实现。
治理域尚未成立，这属于「等治理域落地再收口」的债，不是 kernel 候选。

**触发条件**：`domain/governance` 成立时收口：消费方声明所需的审计窄接口，治理域实现，
`cmd` 装配；其它域不 import 治理域实现。

## 7. 全文检索 / 模糊匹配：不该进 kernel，属于 platform

**现状**：作品库用 `ILIKE` 做子串匹配——`backend/db/queries/demos.sql:18` 的注释解释了为什么
不用全文检索，`:57`、`:74-75`、`:139-140` 是实际匹配。模型侧也有同类查询：
`backend/db/queries/models.sql:332-335`、`:352-355`，`backend/db/queries/model_search.sql:44-47`。
也就是说，至少 Demo 与模型两个域各自写了一份 SQL 子串匹配。当前没有独立检索引擎、
没有 `platform/search`，也没有跨域共用的 Go 检索包。

**三条判据**：1. ✅ 作品库与模型搜索都在用；2. ❌ 索引、分词、查询计划是基础设施能力，
哪个字段参与匹配、怎么排序仍是各域策略，kernel 不是搜索层；3. — 现在没有「某个域里的
Go 检索能力」被 L3 挡住，重复的是 SQL 判据，不是跨域 import。

**结论**：不该进 kernel；将来抽共享能力时落在 `platform`（例如 `platform/search` 适配层），
各域传入自己的字段与排序策略。当前没有共享实现，也不急着造接口。

**触发条件**：数据量迫使引入 pg_trgm、独立索引或外部搜索时，在 `platform` 做适配；
只有出现「跨域的业务匹配规则」才重新考虑 kernel。

## 复核方式

以下命令在仓库根目录或 `backend/` 下实际执行：

- `grep -rn "InsertAuditLog(ctx" backend --include='*.go' | grep -v _test.go` → 16 处调用点
  （Demo 域 6、`httpapi` 10）；另有 `domain/identity/grant.go:206` 的 `InsertRoleSetAudit`
  → 1 处，合计 17 处 `audit_log` 写入；生成的 `store/review.sql.go` 只有定义与包装。
- `grep -rni "invite" backend db api --include='*.go' --include='*.sql' --include='*.yaml'` → 0 处；
  `email_change` 仅在 schema 枚举、迁移注释与验证码测试。
- `grep -rn "verification\." backend/internal/domain/identity --include='*.go' | grep -v _test.go`
  → `register` / `login` / `reset` / `verifyemail` / `emailcode` 与装配处。
- `grep -rni "thumbnail\|exif\|image.Decode" backend --include='*.go' | grep -v _test.go` → 0 处。
- `grep -rni "archived\|removed\|erased" backend/internal/domain/entity backend/internal/domain/model --include='*.go'` → 0 处。
- `go test ./internal/kernel/verification ./internal/domain/identity ./internal/domain/demo`
  （在 `backend/` 下）→ 三个包全部 `ok`；集成用例在未设 `TEST_DATABASE_URL` 时按代码跳过。
- `node scripts/check-layering.mjs` → 通过（135 个 Go 文件，0 条违规）。
- `npm test` → 全绿；`node scripts/check-docs-refs.mjs` → 0 broken；
  `node scripts/check-file-size.mjs` → 0 violation。
