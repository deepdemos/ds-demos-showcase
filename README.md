# DeepDemos Showcase

DeepDemos 展示站的完全重构：React 前端 + Go 后端。旧 Vue 3 + FastAPI 实现保留在 `main` 历史中。
许可证：AGPL-3.0-only。当前进度与可复现统计见 [docs/项目进度.md](docs/项目进度.md)；协作规则见 [AGENTS.md](AGENTS.md)，开发/评审/合并门禁见 [docs/development-workflow.md](docs/development-workflow.md)。

## 快速开始（前端 / Dev Room）

需要 Node 24.19+ 与 pnpm 11.21+。

```bash
pnpm --dir web install
pnpm --dir web dev
```

- 首页：<http://127.0.0.1:5173/>
- Dev Room（仅开发环境）：<http://127.0.0.1:5173/dev-room>

## 后端

需要 Go 1.27.3+、PostgreSQL 18（业务端点依赖数据库）。

完整本地启动（数据库、迁移、管理员、邮件与前端配置）见 [开发环境](docs/开发环境.md)「跑起来」。
也可以在仓库根目录按 `deploy/docker/env.example` 准备 `.env` 后 `docker compose up -d --build`；TLS、裸机与运维口径见 [部署](docs/部署.md)。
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
node --test scripts/*.test.mjs
node scripts/check-docs-refs.mjs
node scripts/check-loose-points.mjs

cd backend && go test ./...
```

根目录契约与真库门禁需先在仓库根目录 `npm ci`，常用项：`node scripts/check-contracts.mjs`、`check-schema.mjs`、`check-api-doc.mjs`、`check-api-compat.mjs`、`verify-schema.mjs`（完整清单见 [docs/development-workflow.md](docs/development-workflow.md) §3）。集成测试需要 `TEST_DATABASE_URL`，未设置时会按设计跳过。

## 开发门禁

- 每个 PR 必须关联 issue；CI 红或发现 bug 先建 issue，再修复。
- 每个 PR 必须经过独立 review（由非 PR 作者提交；作者自评、已撤销或身份无法确认的不算），结果用 `gh pr review` 回复在 PR 上（普通 issue comment 不算）；review 评论必须晚于最新 commit，push 后必须重新 review；有潜在问题禁止合并。未解除的 `CHANGES_REQUESTED` 阻断合并，只有同一评审人时间严格更晚、结论完整且校验通过的 `APPROVED` 能解除本人的请求修改。结论落地、盲审与合并条件见 [docs/development-workflow.md](docs/development-workflow.md)。
- 不确定先 ask：需求/边界/选型/数据/安全等不确定问题先问用户，不要自行假设。
- 一个 PR 只做一类修改；**手写部分**改动文件数 ≤20 才会过 `pr-guard`：生成物目录（`backend/internal/api/`、`backend/internal/store/`、`web/src/api/gen/`）与 `web/public/archive/fonts/` 下仅 `.woff2` 的第三方字体分片不计入；改动全部位于 `docs/` 下时豁免文件数上限（混入任何非 `docs/` 文件即恢复校验）。**`pr-guard` 不限行数**。
- 单文件行数由 `file-size` 管：只扫 git 跟踪的源码（`.go` `.ts` `.tsx` `.js` `.jsx` `.mjs` `.cjs` `.css`），排除 `.d.ts` 与三个生成目录；`backend/internal/httpapi/previewassets/model-viewer.min.js` 按内容 sha256 校验、不按行数。>500 行警告、>800 行失败。

## 目录

```text
api/                        OpenAPI 3.0.3 契约（唯一事实源）、兼容基线与生成配置
backend/
  cmd/api/                  HTTP API 入口
  cmd/migrate/              冻结基线 + 增量迁移与开发种子
  cmd/admin-grant/          运维授权命令
  internal/httpapi/         路由/中间件与处理器（含契约外 preview / download）
  internal/domain/          业务域：demo / identity / model / entity
  internal/kernel/          跨域纯机制（verification）
  internal/platform/        config / database / storage / mailer / catalog / slug
  internal/api/             契约生成的 Go 类型与服务端路由（禁止手改）
  internal/store/           sqlc 生成的查询代码（禁止手改）
  db/queries/               sqlc 查询源文件
db/
  schema/                   冻结的表结构基线（等价 0000 号迁移，不改）
  migrations/               基线后的只增迁移
  seeds/                    开发 / e2e 种子数据
web/
  src/app/                  路由清单（routes.ts）、路由与布局
  src/api/                  API 统一出口；gen/ 为 orval 生成物（禁止手改）
  src/components/ui/        控件库（index.ts / registry.tsx / Dev Room 示例）
  src/components/           共享组件与布局
  src/dev-room/             Dev Room 与页面清单（仅 DEV 注册 /dev-room）
  src/features/             业务功能：admin / appeals / auth / collections / demo / explore / history / models
  src/lib/                  基础库（QueryClient、return-to、variant-fallback 等）
  src/routes/               页面组件
  src/styles/               全局样式与字体
  e2e/                      真浏览器 e2e（smoke / closed-loop / lifecycle / benchmark / explore CSP / 变种站点）
  scripts/check-ui-contract.mjs  ui-contract 检查
  orval.config.ts           前端 API 客户端生成配置
scripts/                    仓库门禁脚本（check-file-size / check-pr / check-review / verify-schema 等）
deploy/                     nginx / systemd / Docker / 变种配置
docs/                       设计、流程、部署与进度文档
frontends.json              前端角色配置（default / enabled / sources）
.github/workflows/ci.yml    CI：backend / frontend / ui-contract / e2e / file-size / contract / pr-guard
```

## 控件与 Dev Room 约定

- 页面只能从 `src/components/ui` 取控件，禁止直接 import Ring UI；简单自定义样式用 Tailwind CSS 4，复杂样式可用 CSS Modules。
- 控件注册名格式为 `<控件>/<样式>`（如 `button/primary`）：同一种控件可以登记多种样式；注册名稳定、唯一、kebab-case，已在用的注册名不改名。
- 每个注册项在 `components/ui/registry.tsx` 中带 `component`（对应控件库导出）、中文 `name`、`category` 和 Dev Room 示例；分类由 `controlCategories` 统一维护。
- Dev Room 支持分类筛选、分页（`?category=input&page=2`）以及浅色/暗色切换；页面文案使用中文。
- 每个注册项渲染 `data-control-id="<注册名>"`，用户与 agent 用它精确指代控件；控件库导出的每个控件至少登记一种样式。
- Dev Room 外的控件必须接线；`pnpm --dir web check:ui` 在 CI 中强制组件/注册项/分类/注册名/接线规则。当前为 16 个控件 / 48 个注册项 / 6 个分类；纯展示型控件 `Skeleton` / `EmptyState` / `Icon` 在 `presentationalControls` 中显式登记。

## 技术栈（已定）

| 层 | 选型 |
| --- | --- |
| 前端 | React 18.3 + TypeScript 6.0 + Vite 8 + React Router 7 + TanStack Query 5 + Three.js（探索页档案场景） |
| UI | Ring UI 7（`@jetbrains/ring-ui-built`）+ Tailwind CSS 4.3 + CSS Modules |
| 后端 | Go 1.27.3 + chi 5.5 + slog |
| 数据 | PostgreSQL 18（自托管）+ sqlc + pgx |
| 接口 | OpenAPI 3.0.3（3.1 待工具支持）；oapi-codegen v2.5.0 与 orval 8.46.0 均已接入，两侧生成产物入库并由 CI 重新生成比对 |
| 部署 | Nginx 静态 + Go API 同域反代；Docker Compose（可选 Caddy TLS）或裸机 systemd；本地存储承担在线读写与分发，OSS 仅用于异地备份（不做预签名直传，在线主链路不读 OSS；取回/恢复须单独授权，见 [docs/部署.md](docs/部署.md) §11「存储、备份与恢复」） |

存储与备份边界：#838 已确认由本地 `STORAGE_ROOT` 承担在线读写与分发（上传走后端 multipart 中转，预览、下载等在线路径只读本地存储，不做 OSS 预签名直传、不依赖 OSS 读取）；OSS 仅用于异地备份，取回与恢复须按 [docs/部署.md](docs/部署.md) §11「存储、备份与恢复」单独授权。迁移只读取旧站本地数据，缺文件进入异常清单，不从 OSS 补齐。

已接通数据库 migration、登录会话、投稿上传、审核发布、模型目录、通知、收藏、浏览历史、榜单、第三方基准与业务页面。契约共 110 个操作（`api/surface.json`：175 模型 / 69 枚举 / 110 端点）；契约外另有 preview / download / 前端变种切换处理器。完整端点以 `api/openapi.yaml` 与 `api/surface.json` 为准；无数据库时只有 `/healthz` 可用，业务端点返回 503。

本地起后端：

```bash
cd backend
go run ./cmd/api                 # 不配数据库也能起；/healthz 返回 200，业务端点返回 503
DATABASE_URL='postgres://postgres:postgres@127.0.0.1:5432/deepdemos?sslmode=disable' \
VERIFICATION_SECRET='请换成本地自己的随机值' MAIL_LOG_CODES=1 \
  go run ./cmd/api               # 配库后 /healthz 会真的 Ping；验证码仅用于本地开发
```
