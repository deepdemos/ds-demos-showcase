# api/ —— 接口契约

本目录是**接口的唯一事实源**。改接口的顺序固定：

```
改 api/openapi.yaml  →  重新生成  →  再改实现
```

手改生成目录（`backend/internal/api/types.gen.go`、`backend/internal/api/server.gen.go`、`web/src/api/gen/`）会被 CI 打回：
CI 会重新生成一遍并比对，产物与契约不一致就是红的。

## 为什么是 OpenAPI 3.0.3，不是 3.1

选型时写的是 3.1，但**没有验证工具链**。实测 `oapi-codegen` v2.5.0 至今不支持 3.1
（上游 issue [#373](https://github.com/oapi-codegen/oapi-codegen/issues/373)）：

- 3.1 的正确写法 `type: [string, 'null']` 会直接生成失败；
- 退回 3.0 的 `nullable: true` 虽然能过，但会让文件既不是合法 3.1 也不是合法 3.0。

取干净的：**降级到 3.0.3**。3.1 相对 3.0 的主要增益是 webhooks 与 JSON Schema 2020-12
对齐，本项目当前一点没用到，降级不损失表达力。等 `oapi-codegen` 支持 3.1 再升。

## 覆盖面与口径

契约以 `api/openapi.yaml` 为唯一事实源，当前 **111 个操作**（统计基线 `cae34057`，2026-12-21）。`api/surface.json` 是从生成后的 Go 类型表面重签的兼容基线，当前记录 **178 个模型 / 70 个枚举 / 111 个端点**（`node scripts/check-api-compat.mjs` 会打印这三个数）；`api/openapi.yaml` 描述里的「共 111 个端点」由 `node scripts/check-api-doc.mjs` 与基线逐数核对。

按路径前缀分组（`api/surface.json`；口径日期 2026-12-21，基线 `cae34057`）：

| 分组（路径前缀） | 操作数 | 代表端点 / 用途 |
| --- | ---: | --- |
| `/api/v1/admin/*` | 44 | 收件箱、审核/提案/申诉裁决、渠道、模型导入/同步/治理、精选、站点参数、审计、账号管理 |
| `/api/v1/demos*` | 18 | 列表、详情、投稿/更新/删除、生命周期、版本与回滚、评分、动态、相关、申诉、包检查 |
| `/api/v1/me*` | 9 | 当前用户、我的作品、收藏夹状态、偏好、浏览历史、提案详情 |
| `/api/v1/auth/*` | 8 | 注册、验证邮箱与重发、登录/登出、验证码、找回密码两步 |
| `/api/v1/collections*` | 7 | 收藏夹列表/创建/详情/修改/删除与条目增删 |
| `/api/v1/notifications*` | 4 | 列表、未读数、单条已读、全部已读 |
| `/api/v1/benchmarks*` | 3 | 基准列表、详情、总览 |
| `/api/v1/models*` | 3 | 模型列表、上游条目搜索、模型详情 |
| `/api/v1/users/*` | 3 | 公开作者资料、作品、收藏夹 |
| `/api/v1/demo-runtime/*` | 2 | 作品运行能力令牌签发、公开身份 |
| `/api/v1/proposals*` | 2 | 提案提交、撤回 |
| `/api/v1/stats/*` | 2 | 公开站点概况、访问统计 |
| 其余单端点 | 6 | `/healthz`、`/api/v1/classifications`、`/api/v1/demo-types`、`/api/v1/featured`、`/api/v1/rankings`、`/api/v1/recommendations` 各 1 |
| **合计** | **111** | |

**契约操作数与实测可用范围要分开看**：

- **契约操作数**是 OpenAPI 里的 111 个操作，不等同于页面数，也不代表无依赖即可用。Go 侧由 `api.HandlerFromMux` 把契约生成的 `api.ServerInterface` 装进路由，缺方法编译不过；`api/negative-cases.json` 为全部 111 个契约操作登记了至少一条反向用例，并在 `outsideContract` 额外登记 3 个契约外处理器（`GET /preview/{slug}/*`、`GET /download/{slug}`、`GET /_frontend/{id}`），共 **114 个端点 / 243 条反例**，测试名由 `node scripts/check-negative-cases.mjs` 核对。
- **实测可用范围**受运行条件约束：业务端点要求配置 `DATABASE_URL` 等运行配置；未配置数据库时只有 `/healthz` 可用，业务端点返回 503（见 `backend/cmd/api/main.go` 与 `docs/开发环境.md`）。集成测试在 CI 的 `backend` job 用 PostgreSQL 18 跑全量；本地未设 `TEST_DATABASE_URL` 时会按设计 skip。
- **前端只消费生成的子集**：orval 把契约生成到 `web/src/api/gen/`（按 tag 拆操作文件，`model/` 为模型类型），手写桶 `web/src/api/index.ts` 统一导出；页面实际接线范围以 `web/src/`、`web/src/app/routes.ts` 与 `web/e2e/` 为准，不要把 111 个操作当成都有独立页面入口。
- **生成物位置**：Go 为 `backend/internal/api/types.gen.go` + `backend/internal/api/server.gen.go`；前端为 `web/src/api/gen/`（`index.ts` + 各 tag 操作文件 + `model/` 类型文件）。`backend/internal/store/` 由 `sqlc` 从 `backend/db/queries/*.sql` 生成，同样禁止手改。

## 改契约的规矩

改了 `openapi.yaml` 要过兼容门禁 `node scripts/check-api-compat.mjs`，并核对契约描述：`node scripts/check-api-doc.mjs`。
`check-api-compat` 把生成出来的 Go 类型表面和 [`surface.json`](./surface.json) 比，删字段、删枚举值、
可空变必填、删端点都会红。**判定表、边界（它抓不到什么）、什么时候重签基线，
全在 [`COMPATIBILITY.md`](./COMPATIBILITY.md)。**

## 生成

两侧产物都**入库**，CI 的 `contract` job 会重新生成并 `git diff --exit-code` 比对，不一致就红；`sqlc` 生成的 `backend/internal/store/` 同样重新生成比对。

```bash
npm run gen:api        # 两侧一起
npm run gen:api:go     # 只生成 Go（需要 oapi-codegen 在 PATH 上）
npm run gen:api:web    # 只生成前端
```

| 侧 | 工具 | 产物 | 版本钉在哪 |
| --- | --- | --- | --- |
| Go | `oapi-codegen` | `backend/internal/api/types.gen.go` + `backend/internal/api/server.gen.go`（配置 `api/oapi-codegen-types.yaml` / `api/oapi-codegen-server.yaml`） | CI `contract` job 的 `go install github.com/oapi-codegen/oapi-codegen/v2/cmd/oapi-codegen@v2.5.0` 与生成文件头部 |
| 前端 | `orval` | `web/src/api/gen/` 目录（`index.ts` + 按 tag 的操作文件 + `model/` 模型类型） | 根 `package.json` 的 `gen:api:web`（`npx --yes orval@8.46.0`）；配置文件 `web/orval.config.ts` |

`orval` 没有放进 `devDependencies`，是为了不把 83 个传递依赖带进 `web/` 的依赖与 `pnpm-lock.yaml`；
版本钉在根 `package.json` 的脚本里同样确定，代价是每次生成要联网拉一次。生成完成后
`scripts/sort-gen-index.mjs` 会整理 `web/src/api/gen/index.ts` 的导出顺序。

## 404 与墓碑

`GET /api/v1/demos/{slug}` 的 404 语义**不是**「查不到」那么简单：

- 曾经公开过、后来被作者归档或被管理员移除 → **200 + 墓碑态**（`title` / `description` 为 null）；
- 从未公开过（草稿 / 待审 / 驳回）或已擦除 → **404**。

这条口径来自 `docs/治理域设计.md` 与标准对象 §ST-2，不要在实现里自己改成「统一 404」。
