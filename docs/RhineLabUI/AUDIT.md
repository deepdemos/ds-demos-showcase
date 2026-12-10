# 档案组件审计

本文分开记录两部分：

1. RhineLabUI 上游仓库在迁移前完成的历史审计。
2. 2026-12-02 组件迁入 `ds-demos-showcase` 后的迁移、数据和生命周期审计。

上游历史结论只解释代码从哪里来，不代表主站当前还有旧 preview、旧脚本、
独立部署管线或未迁移源码。

## 2026-12-02 主站迁移审计

### 范围

- 来源：`RhineLabUI_Deepdemos@8bd2eb33fed70face7755205f0ae2d56b1fbb5d3`
- 主站分支：`feat/archive-explore`
- 组件源码：`web/src/components/ui/archive/`
- 主站 wrapper：`web/src/components/ui/archive-showcase.tsx`
- 页面与数据：`web/src/routes/ExplorePage.tsx`、
  `web/src/features/explore/`
- 资源：`web/public/archive/`
- Dev Room：`archive-showcase/default`、`archive-showcase/empty`、
  `archive-showcase/reduced-motion`

### 架构结论

| 项目                        | 状态   | 说明                                                 |
| --------------------------- | ------ | ---------------------------------------------------- |
| 源码归属                    | 已迁移 | 从上游复制运行所需模块，此后由主站维护               |
| 旧 preview / PWA / 独立打包 | 未迁入 | 不属于主站 `/explore` 运行链                         |
| 页面外壳                    | 已接入 | 保留主站 `AppShell` 顶部导航，移除旧 `<Page>` 外壳，全宽沉浸式暖纸画布挂载场景 |
| 页面级控件边界              | 已接入 | 只从 `web/src/components/ui` 导入 `ArchiveShowcase`  |
| Three 加载                  | 已隔离 | wrapper 动态导入 `./archive`，空记录不创建 WebGL     |
| 场景模块                    | 已拆分 | `scene.ts` 保留门面，运行逻辑分布在 `scene-runtime/` |
| 工作树文件大小              | 通过   | 本次检查中没有源文件超过 800 行                      |

### 数据与缓存结论

| 项目       | 状态     | 说明                                                |
| ---------- | -------- | --------------------------------------------------- |
| 列表分页   | 已接入   | 每页 50 条公开 Summary，`page` 写入 URL             |
| 详情请求   | 已接入   | 只请求当前选中 slug，使用匿名 `getDemo`             |
| 缓存       | 已接入   | 同 slug 复用 TanStack Query cache，无第二份手写缓存 |
| 失败详情   | 已修复   | refetch 失败、403、非公开（墓碑或未发布）和旧 data 不进入 dataset |
| 分类映射   | 已接入   | `genre → technique → subject → 首项`                |
| 来源 URL   | 已接入   | 当前 origin + `/demos/{slug}`                       |
| prompt     | 明确缺失 | 适配器传 `null`，不复制简介                         |
| modelVotes | 明确缺失 | 页面传 `null`，不将评分换算成票数                   |

相关源仓 issue：

- `#2`：主站接入、缓存和详情懒加载修复。
- `#3`：Three.js 异步编译与卸载生命周期竞态。

### 生命周期结论

| 项目               | 状态     | 说明                                                             |
| ------------------ | -------- | ---------------------------------------------------------------- |
| render target 恢复 | 已修复   | `compileSceneAsync()` 取得 Promise 后立即恢复 target/cube/mipmap |
| 在途编译与释放     | 已修复   | `DeferredDispose` 等 pending compile 归零后释放 GPU/resource     |
| 卸载立即停流       | 已修复   | 停止输入、pointer、rAF、resize、监听，并立即移除 canvas          |
| 第二质量预热       | 已修复   | 每轮检查 disposed，卸载后不再启动下一档                          |
| 永久 context loss  | 残余风险 | Three `compileAsync()` 无取消 API，资源可能留到页面重载          |

永久 context loss 的现场、保证范围和修复信号见
[`已知松点 §81`](../已知松点.md#81-档案场景在永久-webgl-context-loss-下可能延迟释放)。

### 验证结果

已完成：

- TypeScript 3 个 config 通过。
- ESLint 与 Prettier 通过（`no-restricted-imports` 已限制页面与业务代码不得直接导入 `three` 或 `@/components/ui/archive/*`）。
- Vitest 82 个文件、435 个测试通过。
- lifecycle 5/5 通过。
- Vite production build 通过（archive JS 1,336.91 kB / gzip 414.52 kB；archive CSS 52.44 kB / gzip 8.10 kB）。
- `ui-contract`：15 components / 40 registrations / 6 categories。
- docs refs、loose points、standard objects、constants、contracts、single-source 检查通过。
- 工作树没有 >800 行源文件。
- 浏览器冻结前验证了场景渲染、Enter 进入详情、文本面板、Escape 返回、
  导航、卸载移除 canvas 和 390 px 布局。

未完成或未证明：

- archive JS chunk 超过 500 kB 的构建警告仍在，当前没有 CI budget。
- 最终 browser/E2E 复跑因 `codex/codex-auto-review` 配额耗尽受阻；
  这不是观察到的应用失败。
- Safari、Firefox、真实触屏、物理低端 GPU 和真实读屏器未验证。
- 永久 WebGL context loss 下资源实际保留多久未做长期压力验证。
- 生产 CDN、所有 `BASE_URL` 组合与长期缓存策略未验证。

## 上游历史审计摘要

迁移前的 RhineLabUI 曾按六个领域做过审计，并完成了以下对当前代码仍有意义的
整改：

| 历史主题                    | 迁移后价值                                                    |
| --------------------------- | ------------------------------------------------------------- |
| rAF 异常后继续续订          | 主站 rAF 帧仍使用 `try/catch/finally`，单帧错误不会永久停循环 |
| WebGL context lost/restored | 主站场景保留 lost 提示、暂停与 restored invalidation          |
| 减少动态效果实时监听        | 系统 `prefers-reduced-motion` 改变可实时生效                  |
| URL/协议白名单              | 主站继续使用 `url.ts` 与 `asset-url.ts`                       |
| 数据 store 注入             | 场景通过 `ArchiveDataSource` 读取数据，不直读写死快照         |
| 场景体量拆分                | 主站 `scene.ts` 为 773 行，运行逻辑继续拆到 `scene-runtime/`  |
| 重排分帧和可中断状态        | 模型排序、详情开合与相机过渡保留合成/提交边界                 |
| 触屏焦点与命中区            | 主站继续保留弹窗焦点循环、详情返回和 44 px 触控目标           |

上游历史中曾存在的 `src/preview`、独立 PWA、Cloudflare/Vercel 打包、
`window.rhine` 预览入口和 `.local-test-data` 联调资料没有迁成主站产品入口。
保留在组件源码中的 `exposeWindowDebugApi` 默认关闭，只作为可选开发诊断能力。

## 当前剩余工作

| 优先级 | 事项                      | 验收信号                                                     |
| ------ | ------------------------- | ------------------------------------------------------------ |
| P1     | 完成最终 browser/E2E 复跑 | 配额恢复后在主站 Vite 服务运行 `pnpm test:e2e`               |
| P1     | 跨浏览器与无障碍实机      | Safari/WebKit、Firefox/Gecko、真实触屏、读屏器可用           |
| P2     | archive bundle budget     | 为 JS/CSS chunk 设阈值并进入 CI                              |
| P2     | 永久 context loss 策略    | 有实际资源持续占用证据后设计不依赖 Three 内部状态的取消/超时 |
| P2     | 部署组合                  | 至少覆盖一种生产 `BASE_URL`、CDN 缓存头和错误恢复            |

任何新修复仍遵循根 `AGENTS.md` 的 issue-first、独立 review、CI 与分支流转规则。
