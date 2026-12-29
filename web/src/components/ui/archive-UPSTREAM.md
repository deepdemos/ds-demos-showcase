# ArchiveShowcase 主站维护说明

## 来源与当前状态

- 来源仓：`RhineLabUI_Deepdemos`，初始导入提交为 `8bd2eb33fed70face7755205f0ae2d56b1fbb5d3`。
- 当前源码由 DS 主站维护，位置是 `web/src/components/ui/archive/`；上游同路径文档只说明来源，不再代表主站实现状态。
- 主站接入修复由源仓 issue #2 跟踪；场景异步编译与卸载竞态由源仓 issue #3 跟踪，本仓尚未为此单独登记松点，边界由源仓 issue #3 跟踪。
- 源码复制范围是上游组件运行所需模块，不含 `src/preview/`、`src/main.tsx`、`src/test/`、`__tests__/`、`.local-test-data/`、`reference/` 或真实档案数据。
- 本 PR 合入时 `web/src/components/ui/archive/` 源码子树共 137 个文件（含 MIT `LICENSE` 与 `render-quality.test.ts`，暂不含 `fonts.css` 与 `styles/global.css`）；待 #724 合入 `fonts.css` 与 `styles/global.css` 后达到完整态。

## 模块拆分

- 公共入口是 `web/src/components/ui/archive/index.ts`，业务组件子树位于 `components/archive-showcase/`。
- `scene.ts` 保留场景门面，当前 773 行；运行时逻辑拆到 `scene-runtime/` 的 18 个模块，覆盖加载、状态、输入、帧更新、总览、详情相机与卡片等职责。
- `ArchiveShowcase.tsx` 当前 642 行，周围已拆出 dataset sync、lifecycle、navigation、presentation、runtime、viewport、输入和 imperative handle 等 hooks/controllers。
- `detail-card-surface.ts` 保留 69 行门面，具体绘制拆到 card、model、primitives、sticker 和 text 模块。
- `data.ts` 保留 48 行门面，数据类型、归一化、排序、store 与 stats 拆到独立模块。
- `fonts.css` 与 `styles/global.css` 将在 #724 引入，沿用上游 MiSans 4.3.1 字符分片声明，字体文件由 #714 放入 `web/public/archive/fonts/`。

## 依赖与构建

- 主站 `web/package.json` 固定 `three@0.183.0`，devDependencies 固定 `@types/three@0.183.0`。
- `web/tsconfig.json` 保持未改动（不启用 `allowImportingTsExtensions`，避免触发 `orval` 给 `web/src/api/gen/` 生成 `.ts` 后缀 diff）；档案模块内部相对导入已统一去掉 `.ts` 后缀。
- 字体沿用上游 MiSans 4.3.1 分片（`fonts.css` 与组件 CSS Modules）；上游 Tailwind theme/utilities 不进入主站，避免重复全局样式。
- 主站 wrapper `web/src/components/ui/archive-showcase.tsx` 通过动态 `import('./archive')` 加载场景，并导出共享的 `preloadArchiveShowcase`：正常可见、在线、非省流下，直达 `/explore` 时与公开列表同一轮并行预加载场景模块与默认模型；首页（含 `web/src/app/AppShell.tsx` 顶栏/移动导航与正文）只在悬停、聚焦、按下或激活探索入口等明确进入意图时经 `web/src/features/explore/preload.ts` 触发预加载，停留、空闲与首屏查询完成不触发。弱网、`Save-Data`、离线与后台页签守卫覆盖首页意图、直达 `/explore` 投机预加载、场景接管与自动重试：受限时跳过预加载且不自动重试/重新下载，但不阻断 ExplorePage 列表/页面正常渲染；正常状态保持加载/复用去重，恢复后用户重试或重新挂载可继续；动态导入失败时清空共享任务以允许后续重试。
- 默认模型原始字节由 `web/src/components/ui/archive/cassette-preload.ts` 共享给预加载与场景加载：同一个页面生命周期内正常状态下复用进行中或已完成的字节（成功字节常驻内存约 1.1 MB 供慢网接管与重试复用）；守卫受限时 `warmCassette`/`claimCassette` 不复用、不启动并中止未被接管的投机请求，场景 `loadGltfWithRetry` 暂停自动加载与自动重试并以可重试错误交给现有 fallback（不缓存失败），恢复后用户重试或重新挂载继续加载。首页投机预加载在无人接管时 20 秒超时中止并清空、后续意图或场景可重新请求，正常守卫通过时直达 `/explore` 与场景接管会清除超时，慢网下载不被中止或二次下载；定制资源地址不消费默认预加载；预加载命中与回退都走 `createArchiveGltfLoader()`（#812 严格 CSP 兼容：bufferView 贴图经 `<img>` 加载，不 `fetch(blob:)`），解析失败丢弃已取回字节并按原有重试逻辑重新加载。
- 场景加载或 WebGL 初始化失败时显示中文 fallback 与作品库入口；每次重试会创建新的 lazy loader，避免复用首次失败结果。

## 主站接入

- `/explore` 页面位于 `web/src/routes/ExplorePage.tsx`，保留主站 `AppShell` 顶部导航，移除旧 `<Page>` 居中白底外壳，以全宽沉浸式暖纸画布挂载档案组件，仅保留语义化 `sr-only` `<h1>` 地标。
- 页面使用 `listDemos` 读取公开 Summary，分页大小 50，页码写入 URL，多页时在画布底部显示分页。
- 默认选中的 Summary 通过匿名 `getDemo` 读取；列表与详情请求均使用 `credentials: 'omit'`。详情 Query key 标记 `public` 与 slug。
- 详情只在列表 Summary 的 slug 上使用公开数据补齐，公开 Summary 的标题、封面、创建时间与分类保持列表版本，避免跨版本混合。
- 只有非墓碑态（复用 `isTombstone`）、具备有效 `demoType` 且标题非空（兼容 `publishedAt === null` 的公开种子作品）的详情可 hydrate。每个 slug 还必须满足 TanStack Query state 为 `success`；refetch 失败、403、非公开或旧 data 仍被保留时，该 slug 从 dataset 剔除并保持摘要占位。
- 已浏览详情直接从现有 TanStack Query cache 复用，不逐条预拉，也不维护第二份手写缓存。
- 组件已从 `web/src/components/ui/index.ts` 导出，并在 `registry.tsx` 登记默认、空态和减弱动效三个 Dev Room 变体。Dev Room fixture 使用 `example.test` 虚构记录。
- `modelVotes` 首轮固定为 `null`，不把作品评分换算成模型票数。

## 数据边界

- Summary 只提供 slug、标题、封面、创建时间与分类；详情才提供简介、作者、模型、评分和下载数。
- 详情未加载时明确显示“作品简介未加载”“作者信息未加载”“模型信息未加载”；Detail 的空模型数组显示“未声明模型”。
- 当前 API 没有 prompt 字段，适配器传 `null`，不复制简介充当提示词。
- 分类按 `genre → technique → subject` 的维度优先级选择主分类，没有分类时使用“未分类”；columns 与 categories 去重且每个记录只落一个主分类。
- 作品来源链接使用当前页面 origin 加 `/demos/{encodeURIComponent(slug)}` 的绝对地址。
- 不含 `.local-test-data/` 或真实档案；`content/archives.json` 是不带业务记录的本地空结构。

## 资源与许可

- 本 PR 合入时 `web/public/archive/` 仅含既有的 `README.md` 与 `assets/archive-cassette.glb`；整条堆叠（#693、#712、#714）全部合入后将补齐 35 个供应商 SVG、MiSans 4.3.1 的 565 个 `.woff2` 分片与对应许可文件。
- 卡匣模型位于 `web/public/archive/assets/archive-cassette.glb`，供应商图标位于 `web/public/archive/assets/model-providers/`。
- `asset-url.ts` 通过 `resolveArchiveAssetUrl(path, base)` 把路径映射到 `${BASE_URL}/archive/`，会归一斜杠、去重 `archive` 前缀并阻止路径跳出资源根。
- 源码与卡匣资产沿用上游 MIT 许可，完整文本见 `web/src/components/ui/archive/LICENSE`，版权声明为 `Copyright (c) 2026 LBEILC`。
- 供应商图标来自 `@lobehub/icons-static-svg` 1.104.0，采用 MIT 许可；来源、版本、原名映射和品牌声明见 `web/public/archive/licenses/lobe-icons.txt`。
