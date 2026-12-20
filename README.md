# DeepDemos Showcase

DeepDemos 展示站的完全重构：React 前端 + Go 后端。旧 Vue 3 + FastAPI 实现保留在 `main` 历史中。
许可证：AGPL-3.0-only。协作规则见 [AGENTS.md](AGENTS.md)，开发/评审/合并门禁见 [docs/development-workflow.md](docs/development-workflow.md)。

## 快速开始（前端 / Dev Room）

需要 Node 24.19+ 与 pnpm 11.21+。

```bash
pnpm --dir web install
pnpm --dir web dev
```

- 首页：<http://127.0.0.1:5173/>
- Dev Room（仅开发环境）：<http://127.0.0.1:5173/dev-room>

## 后端

需要 Go 1.27.3+。

完整本地启动（数据库、管理员、邮件与前端配置）见 [开发环境](docs/开发环境.md) §「跑起来」。
不配置数据库时只有 `/healthz` 可用，业务端点返回 503；这不是完整运行形态。

## 检查

```bash
pnpm --dir web format:check
pnpm --dir web lint
pnpm --dir web typecheck
pnpm --dir web test
pnpm --dir web build
pnpm --dir web check:ui

node scripts/check-file-size.mjs

cd backend && go test ./...

```

## 开发门禁

- 每个 PR 必须关联 issue；CI 红或发现 bug 先建 issue，再修复。
- 每个 PR 必须独立 review，结果用 `gh pr review` 回复在 PR（普通 issue comment 不算）；review 必须晚于最新 commit，push 后重新 review；有潜在问题禁止合并。
- 不确定先 ask：需求/边界/选型/数据/安全等不确定问题先问用户，不要自行假设。
- 一个 PR 只做一类修改；修改 >500 行或 >20 文件会被 `pr-guard` 打回。
- 单文件 >500 行报告过耦合风险（警告），>800 行失败；完整流程见 [docs/development-workflow.md](docs/development-workflow.md)。

## 目录

```text
api/                        OpenAPI 契约（唯一事实源；Go 侧生成已接入）
backend/
  cmd/api/                  HTTP 入口
  internal/platform/        config / httpserver（后续加 db、auth、storage、jobs）
web/
  src/app/                  路由清单、Provider、布局
  src/app/routes.ts         页面清单（路由/标题/区/门槛/宽度的唯一事实源）
  src/components/ui/        控件库（页面唯一控件来源）
  src/dev-room/             Dev Room（站内 /dev-room，生产不注册）
  src/features/             业务功能（空）
  src/lib/                  基础库（QueryClient 等）
  src/routes/               页面
  src/styles/               全局样式
  scripts/check-ui-contract.mjs  ui-contract 检查
docs/信息架构与页面设计.md    前端页面清单、导航与页面结构规则
docs/development-workflow.md  开发 / 评审 / 合并门禁
scripts/check-file-size.mjs   单文件行数门禁
scripts/check-pr.mjs          PR issue / 类型 / 规模门禁
.github/pull_request_template.md PR 模板
.github/workflows/ci.yml      backend / frontend / ui-contract / file-size / pr-guard
```

## 控件与 Dev Room 约定

- 页面只能从 `src/components/ui` 取控件，禁止直接 import Ring UI；简单自定义样式用 Tailwind CSS 4，复杂样式可用 CSS Modules。
- 控件注册名格式为 `<控件>/<样式>`（如 `button/primary`）：同一种控件可以登记多种样式；注册名稳定、唯一、kebab-case，已在用的注册名不改名。
- 每个注册项在 `components/ui/registry.tsx` 中带 `component`（对应控件库导出）、中文 `name`、`category` 和 Dev Room 示例；分类由 `controlCategories` 统一维护。
- Dev Room 支持分类筛选、分页（`?category=input&page=2`）以及浅色/暗色切换；页面文案使用中文。
- 每个注册项渲染 `data-control-id="<注册名>"`，用户与 agent 用它精确指代控件；控件库导出的每个控件至少登记一种样式。
- Dev Room 外的控件必须接线；`pnpm --dir web check:ui` 在 CI 中强制组件/注册项/分类/注册名/接线规则。

## 技术栈（已定）

| 层 | 选型 |
| --- | --- |
| 前端 | React 18.3 + TypeScript 6.0 + Vite 8 + React Router 7 + TanStack Query 5 |
| UI | Ring UI 7（`@jetbrains/ring-ui-built`）+ Tailwind CSS 4.3 + CSS Modules |
| 后端 | Go 1.27.3 + chi 5.5 + slog |
| 数据 | PostgreSQL 18（自托管）+ sqlc + pgx |
| 接口 | OpenAPI 3.0.3（3.1 待工具支持），oapi-codegen 已接入 / orval 待接入 |
| 部署 | Nginx 静态 + Go API 同域反代；本地存储承担在线读写与分发，OSS 仅用于异地备份 |

存储与备份边界：#838 已确认由本地 `STORAGE_ROOT` 承担在线读写与分发（上传走后端 multipart 中转，预览、下载等在线路径只读本地存储，不做 OSS 预签名直传、不依赖 OSS 读取）；OSS 仅用于异地备份，取回与恢复须按 [docs/部署.md](docs/部署.md) §11「存储、备份与恢复」单独授权。迁移只读取旧站本地数据，缺文件进入异常清单，不从 OSS 补齐。

已接通数据库 migration、登录会话、投稿上传、审核发布、模型目录、通知与业务页面。完整端点以 `api/openapi.yaml` 和 `api/surface.json` 为准。

本地起后端：

```bash
cd backend
go run ./cmd/api                 # 不配数据库也能起；/healthz 返回 200，业务端点返回 503
DATABASE_URL='postgres://postgres:postgres@127.0.0.1:5432/deepdemos?sslmode=disable' \
VERIFICATION_SECRET='请换成本地自己的随机值' MAIL_LOG_CODES=1 \
  go run ./cmd/api               # 配库后 /healthz 会真的 Ping；验证码仅用于本地开发
```
