# 档案组件开发规范

本文件只规定 RhineLabUI 档案组件在主站中的特有约束。仓库根
[`AGENTS.md`](../../AGENTS.md) 仍是全部工作的最高优先级规则；分支、PR、CI、
依赖、代码分层、权限、提交与验证的总流程均以根文件为准，本文不复制一套并行规则。

## 职责范围

RhineLabUI **只负责探索界面的前端开发**，不越界承担主站其他领域：

- 负责主站 `/explore` 页面前端，包括沉浸式暖纸内容容器、公开列表/详情的前端查询
  接缝、档案 2D/3D 界面、选择/分页/触屏/键盘交互、动效、无障碍、客户端
  响应式布局，以及对应前端测试和 Dev Room 示例。
- 保留并复用主站既有 `AppShell` 顶部导航，但不拥有或修改主站全局导航、其他页面、
  站点级视觉或共享产品规则。
- 不负责后端、OpenAPI 契约、数据库、鉴权/权限/审核/生命周期、公开数据语义、
  CI、部署、CDN 或基础设施。
- 前端需求若依赖 API/契约或数据语义变化，只能在 `/explore` 前端记录依赖并交回
  对应 owner；不得自行修改契约、后端或生成物。
- 组件进入主站控件库/Dev Room 仅限完成 `/explore` 接入所必需的范围，不得借机
  扩张为全站设计系统。

## 身份与维护边界

- 组件最初从 `RhineLabUI_Deepdemos` 仓库的
  `8bd2eb33fed70face7755205f0ae2d56b1fbb5d3` 导入。
- 导入完成后，源码由 `ds-demos-showcase` 主站维护；上游仓库只保留来源、
  署名和历史参考价值，不再单独决定主站实现。
- 当前迁移分支为 `feat/archive-explore`，从 `dev@3151d5b` 切出。实际分支和
  工作树状态以 `git status`、`git rev-parse` 为准，文档不代替实时 Git 状态。
- 本目录七份文档的分工：
  - [HANDOFF.md](HANDOFF.md)：接手入口、源码路由、当前边界和验证记录。
  - [DATA-INTEGRATION.md](DATA-INTEGRATION.md)：`/explore` 数据流、字段映射和组件 Props。
  - [DESIGN.md](DESIGN.md)：仍生效的视觉、三维、交互与动效规范。
  - [AUDIT.md](AUDIT.md)：上游历史审计与本次主站迁移审计。
  - [CHANGELOG.md](CHANGELOG.md)：按时间倒序的迁移和复验记录。
  - [PR15-ATTRIBUTION.md](PR15-ATTRIBUTION.md)：PR #15 优化来源与署名。

## 源码与组件边界

- 运行源码位于 [`web/src/components/ui/archive/`](../../web/src/components/ui/archive/)。
- 主站公共 wrapper 位于
  [`web/src/components/ui/archive-showcase.tsx`](../../web/src/components/ui/archive-showcase.tsx)。
  页面只能从 `web/src/components/ui` 的自有控件库导入 `ArchiveShowcase`。
- `/explore` 的路由、适配器和查询状态分别位于
  [`ExplorePage.tsx`](../../web/src/routes/ExplorePage.tsx)、
  [`archive-adapter.ts`](../../web/src/features/explore/archive-adapter.ts) 和
  [`use-explore-data.ts`](../../web/src/features/explore/use-explore-data.ts)。
- 静态资源位于 [`web/public/archive/`](../../web/public/archive/)。
- 页面保留主站 `AppShell` 顶部导航，移除旧 `<Page>` 居中白底外壳，内容区以全宽沉浸式暖纸画布挂载档案场景。
- Three.js 和模型只能经主站 wrapper（`web/src/components/ui/archive-showcase.tsx`）加载：`ArchiveShowcase` 实际挂载时通过动态 `import('./archive')` 进入场景加载链。直达 `/explore` 时正常可见、在线、非省流下立即并行预加载模块与默认模型；首页（含顶栏/移动导航与正文探索入口）仅在悬停、聚焦、按下或激活探索入口等明确进入意图时经 `web/src/features/explore/preload.ts` 触发预加载，停留、空闲与首屏查询完成不触发。弱网、`Save-Data`、离线或后台页签守卫覆盖首页意图、直达 `/explore` 投机预加载、场景接管与自动重试：受限时跳过预加载、不复用/不启动模型请求且不自动重试（不缓存失败，也不阻断 ExplorePage 列表/页面正常渲染），正常可见、在线、非省流时保持加载与复用去重，恢复后由用户重试或重新挂载继续。首页投机模型请求在无人接管时 20 秒超时中止并清空，直达探索页与场景接管会清除超时且慢网不重复下载。字体沿用上游内置 MiSans 4.3.1 分片（`web/public/archive/fonts/` + `web/src/components/ui/archive/fonts.css`）。

## 控件与 Dev Room

- 公共入口为 [`archive/index.ts`](../../web/src/components/ui/archive/index.ts)，
  主站导出与公开 Props 以 [`archive-showcase.tsx`](../../web/src/components/ui/archive-showcase.tsx)
  为准。
- Dev Room 必须保留以下注册项：
  - `archive-showcase/default`
  - `archive-showcase/empty`
  - `archive-showcase/reduced-motion`
- Dev Room 示例使用明确的虚构记录；不得复制真实用户数据、生产封面或提示词。
- 修改公开 Props、回调和可访问性行为时，同步修改 wrapper、Dev Room 示例及测试。

## 数据、资源与许可

- `/explore` 的当前数据源是主站公开 API，不读取上游 `content/archives.json`
  或 `.local-test-data/`。
- 列表读取公开 Summary，每页 50 条；`page` 写入 URL；只为当前选中 slug
  发起匿名详情请求。失败、非公开或无权限详情不得从旧缓存重新进入 dataset。
- 当前 API 没有首轮提示词和可信模型票数：`prompt` 传 `null`，
  `modelVotes` 传 `null`。不得用简介、评分或下载量伪造这两类信息。
- 场景资源必须从 `web/public/archive/` 解析；不要提交构建产物、真实业务快照
  或只对某台开发机有效的绝对路径。
- 源码沿用 `Copyright (c) 2026 LBEILC` 的 MIT 许可；供应商图标按各自 NOTICE/许可文件保留。新增或替换资源时必须同步来源与许可说明。

## 场景生命周期红线

- 官方 `renderer.compileAsync()` 只能经
  [`compile-prewarm.ts`](../../web/src/components/ui/archive/scene-runtime/compile-prewarm.ts)
  的 `compileSceneAsync()` 封装调用：取得 Promise 后立即恢复 render target。
- 卸载时立即停止输入、指针监听、rAF 更新、resize 监听和第二次质量预热，
  并移除 canvas；GPU/material/renderer 释放由
  [`DeferredDispose`](../../web/src/components/ui/archive/scene-runtime/lifecycle.ts)
  等待在途编译结束后执行。
- 永久 WebGL context loss 可能让 Three 的内部轮询一直不结束，资源会保留到
  页面重载。该边界记录在
  [`已知松点 §81`](../已知松点.md#81-档案场景在永久-webgl-context-loss-下可能延迟释放)；
  不得用吞错后强拆对象来掩盖。

## 常用检查

前端命令在 `web/` 下运行：

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm check:ui
```

文档可在仓库根目录检查：

```sh
node scripts/check-docs-refs.mjs
node scripts/check-loose-points.mjs
git diff --check
```

浏览器复验使用主站 Vite 服务，按需运行：

```sh
pnpm test:e2e
```

提交、推送、合并和 CI 门槛严格遵循根 [`AGENTS.md`](../../AGENTS.md)。
