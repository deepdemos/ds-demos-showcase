# RhineLabUI 档案组件交接

本文面向接手 `ds-demos-showcase` 档案探索页的协作者。它给出当前源码位置、
运行架构、数据边界、必须保持的不变量和已执行验证；分支、PR、CI、依赖与合并
总流程以仓库根 [`AGENTS.md`](../../AGENTS.md) 为准。

## 当前状态

| 项目             | 当前值                                                                                    |
| ---------------- | ----------------------------------------------------------------------------------------- |
| 职责范围         | 只负责 `/explore` 探索界面的前端开发；完整边界见 [AGENTS.md](AGENTS.md#职责范围)          |
| 主站             | `deepdemos/ds-demos-showcase`                                                             |
| 迁移来源         | `RhineLabUI_Deepdemos@8bd2eb33fed70face7755205f0ae2d56b1fbb5d3`                           |
| 维护方式         | 源码已迁入主站，此后由主站维护                                                            |
| 迁移分支         | `feat/archive-explore`，从 `dev@3151d5bf5eb48c85f8afedd82e9de3d2b568f7d7` 切出            |
| 页面决策         | `/explore` 保留主站 `AppShell` 顶部导航，移除旧 `<Page>` 外壳，内容区以全宽沉浸式暖纸画布展示档案场景 |
| 前端栈           | React 18.3、Vite 8、Vitest 5、TanStack Query 5、Ring UI 7、Tailwind CSS 4、Three.js 0.183 |
| 卡匣资产 SHA-256 | `3709431D763F8BE1B7975DBA1614B690C6AF41D2D121F2C4E6CE326D2973C830`                        |

分支和提交会变化，以 `git status --short --branch`、`git rev-parse HEAD` 与
`git merge-base HEAD dev` 的实时结果为准。

职责边界的唯一完整定义见 [AGENTS.md](AGENTS.md#职责范围)。

## 接手顺序

1. 先读根 [`AGENTS.md`](../../AGENTS.md)，再读本文件。
2. 数据或缓存行为改动读 [DATA-INTEGRATION.md](DATA-INTEGRATION.md)。
3. 视觉、对象、镜头、触屏或动效改动读 [DESIGN.md](DESIGN.md)。
4. 历史审计与当前残余风险读 [AUDIT.md](AUDIT.md)。
5. 迁移来源和许可依赖读
   [`archive-UPSTREAM.md`](../../web/src/components/ui/archive-UPSTREAM.md) 与
   [PR15-ATTRIBUTION.md](PR15-ATTRIBUTION.md)。

## 文件地图

| 职责                                                  | 主站路径                                                                                                                                                                                                                                                                         |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/explore` 全宽沉浸式暖纸画布、分页与场景错误态 | [`web/src/routes/ExplorePage.tsx`](../../web/src/routes/ExplorePage.tsx)                                                                                                                                                                                                         |
| 公开列表/详情查询、选择与缓存筛选                     | [`web/src/features/explore/use-explore-data.ts`](../../web/src/features/explore/use-explore-data.ts)                                                                                                                                                                             |
| Summary/Detail 到档案记录映射                         | [`web/src/features/explore/archive-adapter.ts`](../../web/src/features/explore/archive-adapter.ts)                                                                                                                                                                               |
| 主站公共 wrapper、lazy load、错误边界                 | [`web/src/components/ui/archive-showcase.tsx`](../../web/src/components/ui/archive-showcase.tsx)                                                                                                                                                                                 |
| 档案组件公共入口与类型                                | [`web/src/components/ui/archive/index.ts`](../../web/src/components/ui/archive/index.ts)                                                                                                                                                                                         |
| React 宿主组件与 hooks                                | [`web/src/components/ui/archive/components/archive-showcase/`](../../web/src/components/ui/archive/components/archive-showcase/)                                                                                                                                                 |
| Three.js 场景门面                                     | [`web/src/components/ui/archive/scene.ts`](../../web/src/components/ui/archive/scene.ts)                                                                                                                                                                                         |
| 场景生命周期和分域运行时                              | [`web/src/components/ui/archive/scene-runtime/`](../../web/src/components/ui/archive/scene-runtime/)                                                                                                                                                                             |
| 数据归一化、store、排序和统计                         | [`data.ts`](../../web/src/components/ui/archive/data.ts)、[`data-normalize.ts`](../../web/src/components/ui/archive/data-normalize.ts)、[`data-store.ts`](../../web/src/components/ui/archive/data-store.ts)、[`data-sort.ts`](../../web/src/components/ui/archive/data-sort.ts) |
| 静态模型、图标和许可                                  | [`web/public/archive/`](../../web/public/archive/)                                                                                                                                                                                                                               |
| 主站 UI 导出与 Dev Room                               | [`web/src/components/ui/index.ts`](../../web/src/components/ui/index.ts)、[`registry.tsx`](../../web/src/components/ui/registry.tsx)                                                                                                                                             |

更新后，`web/src/components/ui/archive/` 有 140 个文件、1,507,639 字节；
`web/public/archive/` 有 607 个文件、20,087,877 字节（含卡匣 GLB、35 个供应商 SVG、内置 MiSans 4.3.1 字体分片及许可文件）。数量只用于定位体量，
不是构建预算。

## 运行时架构

```text
/explore
  ExplorePage
    ├─ useExploreData(page)
    │    ├─ listDemos({ page, pageSize: 50, sort: latest })
    │    ├─ getDemo(selectedSlug)
    │    └─ buildExploreArchiveDataset(summaries, accessibleDetails)
    └─ ArchiveShowcase wrapper
         ├─ loading / empty / Suspense / ErrorBoundary / retry
         └─ dynamic import('./archive')
              ├─ React overlays, input and accessibility
              ├─ ArchiveScene
              │    ├─ scene-runtime loader / update / render
              │    ├─ three-resources and Compose renderer
              │    └─ detail card, pointer, camera and rearrange
              └─ web/public/archive assets
```

`three` 与默认模型只能经 wrapper 加载：直达 `/explore` 时正常可见、在线、非省流下立即并行预加载场景模块与默认模型；首页（含顶栏/移动导航与正文探索入口）只在访客悬停、聚焦、按下或激活探索入口等明确进入意图时经 `web/src/features/explore/preload.ts` 触发一次预加载（去重，失败可由后续意图或场景重试），停留、空闲与首屏查询完成不触发。弱网、省流、离线与后台页签守卫覆盖首页意图、直达 `/explore` 投机预加载、场景接管与自动重试：受限时跳过预加载、不复用/不启动模型请求且不自动重试（不缓存失败，也不阻断列表/页面正常渲染），恢复后用户重试或重新挂载可继续；首页投机模型请求在无人接管时 20 秒超时中止并清空，正常状态下直达探索页与场景接管会清除超时且慢网不重复下载。场景仍只在 `ArchiveShowcase` 实际挂载并动态导入 `./archive` 后创建 WebGL。列表加载与动态导入期间，wrapper 展示与原版 `ArchiveStartupOverlay` 同源的居中暖纸终端加载屏（`DEEPDEMOS / AI DEMO ARCHIVE`、`CONNECTING TO DEEPDEMOS` 与 180 px 细线），默认 `skipStartupGate = true`，模型装载与预热完成后立即进入 3.20 秒总览入场波浪；空记录时只渲染主站 `EmptyState`，不创建 WebGL 场景。

## `/explore` 数据行为

- 每次请求 50 条公开 Summary，按最新排序；请求使用
  `{ credentials: 'omit' }`。
- `page` 是 URL 查询参数，非法值回退到第 1 页；页码变化会重建场景 key。
- 默认选中本页第一条 Summary，之后只为当前选中的 slug 请求详情。
- 详情 query key 为
  `['explore', 'public', 'demo-detail', slug]`，`staleTime` 为 5 分钟，
  已取得的公开详情直接复用 TanStack Query 缓存。
- 只有非墓碑态（复用 `isTombstone`）、具备有效 `demoType` 且标题非空的详情才可 hydrate（兼容 `publishedAt === null` 的公开种子作品）；
  query state 必须是 `success`。当前详情 refetch 失败时，该 slug 的旧详情
  不再进入 dataset。
- Summary 决定 slug、标题、封面、创建日期和主分类；Detail 只补齐作者、模型、
  简介、评分与下载数。
- 主分类按 `genre → technique → subject → 原数组首项` 选择；空标签使用
  “未分类”。`columns` 与 `categories` 来自去重后的主分类。
- 作品来源固定为当前 origin 下的 `/demos/{slug}`。
- 当前 API 没有首轮提示词与可信模型票数，适配器分别传 `prompt: null` 和
  `modelVotes={null}`；作品评分不能换算成模型票数。

## 场景生命周期

1. `compileSceneAsync()` 包装 Three.js 官方 `compileAsync()`。它先保存
   render target、cube face 和 mipmap level，取得 Promise 后立刻恢复，
   避免异步编译期间把 renderer 留在离屏目标。
2. `DeferredDispose` 统计在途编译。组件卸载时先停止输入、取消 pointer、
   移除 canvas、停止 rAF 和 resize 观察，再将材质、composer、renderer 与
   上下文释放排队到编译结束。
3. `runSequentialWhileActive()` 在每一档质量预热后重新检查 disposed；卸载后
   不再启动第二次预热。
4. 无封面、场景加载失败、WebGL 不可用和组件异常都有主站中文 fallback；
   重试会创建新的 lazy loader 和错误边界 key，避免复用首次失败结果。
5. 永久 WebGL context loss 没有可用于 `compileAsync()` 的取消 API。若内部
   轮询永不结束，安全释放会推迟到页面重载；该残余边界见
   [`已知松点 §81`](../已知松点.md#81-档案场景在永久-webgl-context-loss-下可能延迟释放)。

## 不可破坏的组件约束

- 页面只能从 `web/src/components/ui` 导入 `ArchiveShowcase`，不能直接导入
  Ring UI 或 `web/src/components/ui/archive`。
- 三个 Dev Room 注册项必须存在：
  `archive-showcase/default`、`archive-showcase/empty`、
  `archive-showcase/reduced-motion`。
- 公开展示之外的详情不能通过 query cache 或重新选择页面记录回灌。
- 缺失的提示词、模型、作者和评分必须使用明确的 `null` 或中文占位，不得编造。
- 粘到 glTF UV 上的 `CanvasTexture` 保持 `flipY = false`；所有非常量底数的
  分数次 `pow()` 需要正值保护。
- 指针模块通过 getter 读取运行期可变引用，不缓存构造时快照。
- 场景卸载后不能再更新输入、帧、resize、指针或继续质量预热。

## 任务 → 源码 → 检查

命令默认在 `web/` 下运行。

| 任务                               | 主要源码                                                                | 最小检查                                                                                   |
| ---------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `/explore` 页面、错误态与分页      | `ExplorePage.tsx`、`ExplorePage.test.tsx`                               | `pnpm test -- ExplorePage.test.tsx`                                                        |
| 公开列表/详情查询和缓存            | `use-explore-data.ts`、`ExplorePage.test.tsx`                           | `pnpm test -- ExplorePage.test.tsx archive-adapter.test.ts`                                |
| Summary/Detail 映射                | `archive-adapter.ts`                                                    | `pnpm test -- archive-adapter.test.ts`                                                     |
| wrapper、lazy、错误边界与 Dev Room | `archive-showcase.tsx`、`archive-showcase.demo.tsx`、`registry.tsx`     | `pnpm test -- archive-showcase.test.tsx archive-showcase-retry.test.tsx` + `pnpm check:ui` |
| 场景卸载/异步编译                  | `scene-runtime/lifecycle.ts`、`compile-prewarm.ts`、`lifecycle.test.ts` | `pnpm test -- scene-runtime/lifecycle.test.ts`                                             |
| 数据归一化与排序                   | `data-normalize.ts`、`data-store.ts`、`data-sort.ts`                    | `pnpm test -- data-split.test.ts data-stats.test.ts`                                       |
| 卡面与详情绘制                     | `scene-card-painting.ts`、`detail-card-surface*.ts`                     | `pnpm test -- scene-card-painting.test.ts detail-card-surface.test.ts`                     |
| 构建与样式                         | `vite.config.ts`、档案 CSS Modules                                      | `pnpm typecheck` + `pnpm lint` + `pnpm build`                                              |
| 浏览器主流程                       | `/explore` 与 Vite 服务                                                 | `pnpm test:e2e`                                                                            |

## 已完成的验证（2026-12-02）

- TypeScript：3 个 `tsconfig` 均通过。
- ESLint 与 Prettier：全部通过（已限制业务/页面代码不得直接导入 `three` 或 `archive` 内部实现）。
- Vitest：82 个测试文件、435 个测试通过。
- 场景 lifecycle 定向测试：5/5 通过，覆盖成功、拒绝、同步抛错、无 pending、
  重复 dispose 和跳过第二次预热。
- Vite 生产构建：通过（archive JS 1,336.91 kB / gzip 414.52 kB；archive CSS 52.44 kB / gzip 8.10 kB）。
- UI 契约：15 个组件、40 个注册项、6 个分类。
- 文档引用、已知松点、标准对象、常量、契约、单一出处检查：通过。
- 工作树源文件：没有超过 800 行的文件。
- 构建警告：archive JS chunk 超过 500 kB，属于当前已知体积边界。

冻结前浏览器检查覆盖：场景渲染、Enter 进入详情、文本面板、Escape 返回、
页面导航、卸载后 canvas 移除、390 px 布局。最终 browser/E2E 复跑因
`codex/codex-auto-review` 配额耗尽受阻，不是应用失败；因此不能把该轮复跑
写成已通过。

## 尚未覆盖

- Safari、Firefox、真实触屏、低端 GPU 和真实读屏器。
- 永久 WebGL context loss 下的资源释放时延。
- CI bundle budget；当前只有构建体积警告和人工观测。
- 生产 CDN、缓存头和所有 `BASE_URL` 部署组合。
- 最终 browser/E2E 复跑尚未完成。
