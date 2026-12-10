# 变更与复验记录

本文按时间倒序记录 RhineLabUI 档案组件。2026-12-02 起，记录主体是
`ds-demos-showcase` 主站；更早内容明确标为上游历史。

## 2026-12-05 — 对齐原版视觉、三维渲染、MiSans 字体与满屏布局

- 还原桌面/横屏详情页为原版 3D 模切实体暖棉纸卡（`drawDetailUnderlayCard` + GPU 微蚀互换 + 内置荧光黄划选滚动 + 原生 `#detail-access` 无障碍区），移除后期引入的四点单应投影 DOM 阅读层与跨层叠 hack。
- 还原原版 3D 渲染与质感参数：`UnrealBloomPass` 阈值 `0.88` 且详情态保持开启、景深死区 `0.00025`、贴纸材质 `roughness: 0.72 / clearcoat: 0.14 / clearcoatRoughness: 0.36`、`original` 预设 `pixelRatio: 1.5` 与 1x 贴图尺寸、卡面抬头 `WARM.ink` 与 `500 44px` 模型名。
- 还原原版居中暖纸终端加载屏（`DEEPDEMOS / AI DEMO ARCHIVE` + 180 px 细线），取消左上角五阶段加载页与 1250 ms 强制停留，列表加载/懒加载阶段与就绪入场保持统一原版样式。
- 恢复原版内置 MiSans 4.3.1 字体分片、`web/src/components/ui/archive/fonts.css` 与 `document.fonts.load` 预热。
- 修复 `/explore` 叠加顶栏后 `h-dvh` 造成的整页垂直溢出：`AppShell` 在 `chrome: 'full'` 下以 `h-dvh overflow-hidden` + `main.min-h-0.flex-1` 精确约束画布高度，左下角详情错误提示与分页并入同一纵向栈防重叠，右下角次级入口在粗指针设备下向左避让 `#mobile-dock`。

## 2026-12-02 — 主站迁移与 `/explore` 接入

### 决策

- 组件源码迁入主站并归 `ds-demos-showcase` 维护，不保留运行时组件包依赖。
- `/explore` 保留主站 `AppShell` 顶部导航，移除旧 `<Page>` 居中白底外壳，以全宽沉浸式暖纸画布展示档案三维场景。
- 职责边界澄清：RhineLabUI 只负责探索界面的前端开发，不扩展至后端、契约、
  数据治理、全站导航或其他页面；完整定义见 [AGENTS.md](AGENTS.md#职责范围)。
- 初始导入来源为
  `RhineLabUI_Deepdemos@8bd2eb33fed70face7755205f0ae2d56b1fbb5d3`。

### 源码与资源

- 场景、React 宿主、数据工具和资源迁入：
  - `web/src/components/ui/archive/`
  - `web/src/components/ui/archive-showcase.tsx`
  - `web/public/archive/`
- 静态资源包含卡匣 GLB、35 个供应商 SVG 和许可文件（已改用系统无衬线字体栈并移除内置 MiSans WOFF2 分片）。
- 卡匣 SHA-256：
  `3709431D763F8BE1B7975DBA1614B690C6AF41D2D121F2C4E6CE326D2973C830`。
- Three.js 固定为 `0.183.0`，只由 wrapper 动态加载。

### `/explore` 接入

- 按 `DESIGN.md` 重构探索页加载屏为纯无底极简纯文字排版（「探索档案」、72px 琥珀呼吸细线与静止阶段小标题，无多余图标），保持小标题原地静止并仅对大标题「探索档案」沿用 `mist-etch-dissolve.ts` 文字微蚀转场（720 ms 入场凝结、820 ms 离场消散）；以单个持久化加载层无缝衔接列表请求、`./archive` 懒加载、`archive-cassette.glb` 装载与 `warmUpOverview()` 预热，保证至少展示 1250 ms（且就绪后至少停留 220 ms）后再同步触发大标题微蚀离场与 3.20 秒入场波浪。
- 接入公开 Summary 列表，每页 50 条，`page` 写入 URL。
- 只为当前选中 slug 请求匿名公开详情；同一 slug 复用 TanStack Query cache。
- 修复失败、403、墓碑/无内容（`isTombstone` 或 `demoType` 为空，同时兼容 `publishedAt === null` 的公开种子作品）或 refetch data 过期时旧详情仍被
  dataset 采用的问题。
- Summary 保留标题、封面、日期与主分类；Detail 补齐作者、模型、简介、评分和
  下载数。
- 主分类按 `genre → technique → subject → 首项` 选择。
- 当前 API 无 prompt，适配器传 `prompt: null`；无可信模型票数，
  `modelVotes` 固定为 `null`。
- 场景加载、WebGL 和运行时异常都有中文 fallback、重试和作品库入口。

### 场景生命周期

- 新增 `compileSceneAsync()`：取得 Three.js `compileAsync()` Promise 后立即
  恢复 render target、cube face 与 mipmap level。
- 新增 `DeferredDispose`：卸载时立即停止输入、pointer、rAF 与 canvas，
  但材料、composer 和 renderer 释放等待在途编译结束。
- 卸载后不再启动第二次质量档预热。
- 修复 Three.js 在卸载后继续轮询已释放 material 的竞态。
- 残余边界：永久 WebGL context loss 可能使内部轮询不结束，资源保留到页面重载；
  记录在 `docs/已知松点.md §81`。

### 测试与 Dev Room

- Dev Room 注册：
  - `archive-showcase/default`
  - `archive-showcase/empty`
  - `archive-showcase/reduced-motion`
- 详情摘要、失败缓存剔除、匿名请求、适配器映射和场景生命周期均增加/保留测试。
- TypeScript 3 个 config 通过。
- ESLint 与 Prettier 通过。
- Vitest 82 个文件、435 个测试通过。
- lifecycle 定向测试 5/5 通过。
- Vite production build 通过。
- `ui-contract`：15 components / 40 registrations / 6 categories。
- docs refs、loose points、standard objects、constants、contracts、single-source 检查通过。
- 工作树没有超过 800 行的源文件。

### 浏览器与残余验证

- 冻结前已检查场景渲染、Enter 进入详情、文本面板、Escape 返回、导航、
  卸载后 canvas 移除和 390 px 布局。
- 构建仍有 archive chunk 超过 500 kB 的警告。
- 最终 browser/E2E 复跑因 `codex/codex-auto-review` 配额耗尽被阻断；
  没有在该轮观察到应用失败。
- Safari、Firefox、真实触屏、低端 GPU 和真实读屏器仍未验证。

## 上游历史（迁移前基线）

以下记录说明迁入代码的历史来源和有效整改，不代表主站仍保留上游独立运行方式。

### 2026-12-01

- 上游以同一张 3D 模切纸卡承载照片与正文，内框做原地微粒融换，
  外框、纸背和投影保持不动。
- 上游新增详情开合、中途反向与减少动态效果的浏览器检查。

### 2026-11-30

- 上游完成场景模块拆分、注入式数据 store、URL 白名单、停止循环兜底、
  WebGL context lost/restored 与减少动态效果实时监听。
- 上游将重排交换拆成多帧提交，保留可中断一致性。
- 上游清理独立 PWA/Cloudflare 文档和旧发布管线；这些内容没有迁入主站。

### 2026-11-29

- 上游移除收藏界面，仅保留未来迁移所需的 bookmark scope 数据类型。
- 上游删除未使用的 assembly 模型和相关脚本，统一使用卡匣模型。

### 2026-11-28

- 上游完成无底轻提示、紧凑模型票数排版、模型排序重排和共享炭黑指示器。

### 2026-11-27 及更早

- 上游移除旧 2D HUD、系统设置、360° 查看器和 SSAO。
- 上游实现停帧复用、阴影复用、封面预览合批、外部数据接口和资产基线核验。
