# DeepDemos 展示站 ·「磨砂 PP 档案室」设计优化方案

**审阅对象** `ds-demos-showcase` @ `feat/ui-complete` 的**已删除 draft 快照**（原记 `0be07780`，该对象已不在仓库里）
> **落地状态**：本文档的推荐方案已由 2026-12-10 的换装批次落地（#776 令牌与字体、#777 Icon 与操作类控件、#778 表单控件、#779 取档骨架与外壳、#780 文件夹与作品卡、#782 首页、#786 作品库三视图、#787 详情与认证、#788 模型与基准、#789 个人空间、#790 管理端、#791 本文档）。文中「现状 / 未达成」的措辞应读作「**基线时**的状态」；**§4.4 方案 D（探索页分类抽屉柜）未采纳**——`/explore` 保持三维档案场景（[信息架构与页面设计.md](./信息架构与页面设计.md) §5.6），分类抽屉的思路可另开票评估。
**对照基准** `ds-demos-showcase-front` @ `main`（`82216d9`）的 `style-showcase/` 原型（34 条路由 / 14 份 CSS / 11 份 JS）+ `磨砂PP档案设计风格.md`
**审阅方式** 本地全栈实跑取证（PostgreSQL 18 + Go API `:8080` + Vite `:6080`），`playwright-core` 精确视口截图 42 张（真实站点 21 页 × 1440×900 / 390×844）+ 原型 36 张，4 张概念参考图目视比对，7 个只读 Agent 分区通读源码
**文档版本** v1 · 本轮只出文档，未改动任何代码（后续实现见上面的批次表）

---

## 0. 这份文档怎么读

### 0.1 它是什么，不是什么

仓库里已经有一份 `docs/前端全站界面审查与优化方案.md`（712 行 / 74 KB）。我读完了，并抽样核对了其中 12 条 P0/P1——**在基线快照上全部成立**。那份台账是精确、可勾选、已与 issue 编号对齐的**缺陷清单**，这部分工作已经做完了。

所以本文档不重复它，而是补它没有的六个维度：

| 维度 | 既有台账 | 本文档 |
|---|---|---|
| 逐条缺陷（可勾选） | 完整 | 不重复，只在交叉处引用 |
| 与设计规范的**逐条**契合度 | 未覆盖 | 第 2 章 |
| 材质隐喻的**自洽性**（不只是"像不像"） | 未覆盖 | 第 3 章 |
| **动效质量**与过场 | 未覆盖 | 第 4.1 节 / 第 7.5 批 |
| **信息架构**层面的取舍 | 未覆盖 | 第 5 章 |
| **创造性替代方案**（换一种范式） | 未覆盖 | 第 4 章 |
| **验收标准**与优先级排序 | 未覆盖 | 第 7 / 8 章 |
| **加花清单与动效规范** | 未覆盖 | 第 10 章 / **附录 D 动效词典** |

### 0.2 审查范围，以及一条需要你确认的假设

我开工前发过一个问卷（审查主体是哪套代码 / 是否启动本地全栈取证），**没有收到回答**，所以按以下假设推进，请你在读到结论时校准：

- **主体** = 真实站点 `web/`（`feat/ui-complete`）。原型 `style-showcase/` 作为**对照基准**，不是被审对象——它的价值是"设计意图的可执行版本"，用来判断 `web/` 丢了什么。
- **取证** = 实际启动了本地全栈并截图，不是纯静态代码审查。数据库里 43 件作品、3 个账号、模型目录 9842 条，都是真实数据。
- **未覆盖** = 登录态页面（`/me/*`、`/admin/*`）**没有截图**。原因是我没有账号凭据，且不应改动你的数据库。这部分结论来自源码通读 + 既有台账的实测记录，**证据强度低于其他章节**，我在第 6 章逐条标注了。

如果你的本意是"只审原型"或"只审 `web/` 的某一域"，第 2、3 章的结论仍然成立（它们都是 `web/` 侧），第 4 章的创新方案需要按你的实际目标重排优先级。

### 0.3 一句话结论

**这套前端不是"只完成了基础骨架"——它已经是一个有明确设计语言、覆盖 35 个页面、材质实现相当精细的真实产品。** 问题是三件事：

1. **材质失真**：最关键的一组颜色令牌偏离了规范与原型，导致"磨砂 PP + 暖米纸"的双材质对比被压平成"冷白 + 灰线"。这是**一次改动、全站 19 页同步生效**的最高性价比修复。
2. **语言断裂**：作品域（首页/作品库/探索/详情/排行榜）已迁移到档案室语言，模型/基准/个人/管理/作者/关于/设置/通知/403/404 还停在上一代。更麻烦的是**同一页面内**已经出现两套语言（排行榜），以及**配方存在但页面不用**的空转（`models-benchmarks.module.css` 里有完整的 `.sheetEar` 耳签配方，`ModelsPage.tsx` 一次都没用）。
3. **动效缺失**：全站 `view-transition` / `startViewTransition` **零命中**。原型里最动人的一段——卡片被点击后文件夹从架上抽出、翻开成详情——在真实站点里完全没有。文件夹隐喻目前只停在"静态造型"，没有"抽出"这个动作。

---

## 1. 结论速览

### 1.1 五维评分

| 维度 | 评分 | 依据 | 最主要扣分项 |
|---|---|---|---|
| **是否符合设计需求** | 6.5 / 10 | 规范 §4/§5/§6 的核心要求大部分落地，但关键令牌偏离 | `--paper: #ffffff`（规范要求暖米 `#FAF8F4`，原型 `#fffdf9`）；收藏/已收藏**完全没有书签图标**（违反 §6） |
| **风格是否一致** | 5 / 10 | 作品域统一，非作品域断裂；且存在页面内双语言 | 排行榜同页两套语言；模型/基准 7 页无纸页容器；附页配方 4 份副本已漂移 |
| **有没有更好的展示方式** | 4 / 10 | 现有范式是"每页一个容器 + 网格"，没有针对规模与场景的差异化视图 | 43 件和 4000 件作品用同一个视图；探索页分类目录接口 404 导致分类无法成为导航 |
| **布局是否可以进一步调整** | 6 / 10 | 骨架合理，但首屏预算分配有明确错误 | 作品库 16:9 大窗轮播挤占首屏（窄屏更严重）；首页前盖信息行错位；详情宽度 `wide` 与 IA §5.1 的 `default` 冲突 |
| **各部分是否实现各自功能** | 6 / 10 | 主链路可用，但假交互与后端契约缺口并存 | 列表接口缺 6 个字段导致卡片信息行被迫用日期充数；「宽屏展开」名不副实；提案「通过（执行器未接入）」是 `<span>` 不是禁用按钮 |

### 1.2 三条主线问题

**主线一：材质失真——最贵的不是磨砂，是纸**

`磨砂PP档案设计风格.md` 的核心命题是**两种材质并置**：半透明磨砂 PP（文件夹）+ 不透明暖米纸（内页）。视觉张力来自两者的**明度差与暖度差**。当前实现把纸做成纯白 `#ffffff`，PP 做成偏冷的浅色，线色从 `rgba(146,118,76,.42)` 变成 `rgba(146,128,98,.34)`（色相转灰、透明度 −19%），投影削掉约 45%。结果是：**磨砂还在，纸没了**。前袋透出的内页和前袋本身几乎同色，"透过磨砂看到纸"这件事不成立。

这不是审美偏好问题。它是**规范被违反**（§4 明确"白色只给受光边"），且修起来是 `tokens.css` 里 5 行的事。

**主线二：语言断裂——不是"没做完"，是"做了一半就换方向了"**

我在 `web/src` 里发现一个很有说服力的证据：`models-benchmarks.module.css` 第 34–77 行有完整的 `.sheetTabbed` / `.sheetEar` / `.sheetBody` 耳签附页配方，注释写着"耳签与作品卡耳签同值（folder.css 29-53）"——**配方写好了，页面一次都没用**。`ModelsPage.tsx` 用的是 `.panel` + `.modelRow`，`BenchmarksPage.tsx` 用的是裸 `.table`，`ModelPage.tsx` 的 `Section` 用裸 Tailwind `h2`。

同样的配方在 `detail-pages` / `public-pages` / `workspace-pages` / `models-benchmarks` **四份 CSS 模块里各抄了一份**，耳签字号已经分叉（`--fs-micro` vs `--fs-caption`）。这意味着任何一次材质调整要改四遍，且第四遍一定会漏。

**主线三：动效缺失——文件夹隐喻只做了一半**

"文件夹"这个隐喻的完整动作是：**架上 → 抽出 → 翻开 → 归档**。当前实现只做了"架上"的静态造型（`FolderShell` 组件做得相当精细：SVG 一体轮廓、轮廓三笔、耳签宽度自适应）。原型 `style-showcase/js/09-app.js:485-491/566/597-601` + `styles/01-base.css:245-320` 已经实现了 View Transitions 的卡片→详情过场。`web/src` 里 `view-transition` 关键字**零命中**。

用户点击卡片，页面硬切。隐喻断了。

### 1.3 如果只做三件事

1. **校准 5 个颜色/模糊令牌**（第 7.1 批，半天）——全站 19 页同步回暖，材质对比恢复。
2. **把 4 份附页配方收敛成 1 个原语，并让模型/基准 7 页真正用上**（第 7.2 批，2 天）——风格断裂的最大一块被补上，且后续换装成本降一个数量级。
3. **移植原型的 View Transitions 抽出过场**（第 7.5 批，2 天）——隐喻闭环，是"看起来像个完整产品"与"看起来像套了皮的列表页"的分界。

---

## 2. 是否符合设计需求：逐条对照规范

### 2.1 规范 §4 材质：令牌偏离表

我把 `web/src/styles/tokens.css` 与原型 `style-showcase/styles/00-tokens.css` 逐值比对。**这张表是本文档最重要的一张表**——所有材质问题的根都在这里。

| 令牌 | `web/` 当前值 | 原型基准值 | 偏差性质 | 位置 |
|---|---|---|---|---|
| `--paper` | `#ffffff` | `#fffdf9` | **纯白 vs 暖米**。规范 §4 要求内页纸白 `#FAF8F4`，且明确"白色只给受光边" | `tokens.css:127` / `00-tokens.css:140` |
| `--canvas-paper` | `#faf9f6` | `#faf8f4` | 暖度不足 | `tokens.css:10` |
| `--surface` | `#ffffff` | — | 面板底也是纯白，与纸无区分 | `tokens.css:13` |
| `--pp-line` | `rgba(146,128,98,0.34)` | `rgba(146,118,76,0.42)` | **色相转灰**（128,98 → 118,76）+ **透明度 −19%**。耳签与纸的接缝线因此几乎看不见 | `tokens.css:47` / `00-tokens.css:53` |
| `--frost-blur` | `3px` | `2.5px` | 磨砂过重，透出的内页细节被抹平。原型注释写着"磨砂只柔化细节，结构要留得住" | `tokens.css:48` / `00-tokens.css:54` |
| `--shadow-paper` | `0 1px 3px rgba(62,52,36,.08), 0 10px 20px -12px rgba(62,52,36,.22)` | `0 2px 5px rgba(84,66,40,.12), 0 12px 22px -12px rgba(84,66,40,.38)` | **削约 45%**。纸"浮起来"的贴地感没了 | `tokens.css:130` / `00-tokens.css:143` |
| `--shadow-paper-lift` | `0 2px 6px rgba(62,52,36,.09), 0 18px 32px -14px rgba(62,52,36,.28)` | `0 3px 6px rgba(84,66,40,.10), 0 22px 36px -16px rgba(84,66,40,.42)` | 悬停抬起幅度不足，"抽出一张纸"的动势被削弱 | `tokens.css:131` / `00-tokens.css:144` |
| `--pp-hi` / `--pp-face` / `--pp-lo` | `#fefdf9` / `#f5f1e7` / `#ece5d5` | — | 偏浅偏冷。PP 面的高光-中面-暗面三阶跨度太小 | `tokens.css:41-43` |

**为什么 `--paper: #ffffff` 是 P0**：它同时是 `.sheetBody`、`.boardCard`、`.stat`、`.reviewCard`、`.statCard`、`.collectionFan`、作品卡内页的底色。当纸是纯白，而 `--surface` 也是纯白、`--cream-1` 是 `#faf7f0` 时，**"纸 / 面板 / 画布"三层就塌成了两层**。收藏夹卡的"透过磨砂前袋看到内页"（`workspace-me.module.css:229-245` 的 `.collectionFolder :global(.fmat)`）失去明度差，只剩透明度差——看起来像"半透明卡片"，不像"磨砂 PP 袋里装着纸"。

### 2.2 规范 §5 组件：耳签、前袋、收藏夹

| 规范要求 | 状态 | 证据 |
|---|---|---|
| 耳签带 `NO.` 编号 | **未达成** | `demo-card.tsx:19` `primaryTag = classifications[0]?.label ?? '作品'`——只有分类名，没有编号。探索页 4/6 张卡的耳签直接写「作品」（分类为空时的字面量兜底） |
| 卡片信息行是「作者 · 类型 · 评分」 | **未达成** | `demo-card.tsx:20` `metaText = [dateText, ...secondaryTags].join(' · ')`——**日期排在第一位**，没有作者、没有评分、没有类型 |
| 前袋三笔轮廓 | 达成 | `folder-shape.tsx:254/262/270` 描边 5 / 3 / 1.5 三层 `non-scaling-stroke` |
| 耳签宽度自适应内容 | 达成 | `FolderShell` 算 `--tab-w` / `--tab-h`，`workspace-me.module.css:277-284` 消费 |
| 收藏夹「一夹多页」露最多三张 | 达成 | `CollectionsPage.tsx:140` `Math.min(3, itemCount)`，`FAN_SLOTS` 与原型 `FAN_SET` 映射一致 |
| 收藏夹耳签「夹 · 01 · 5 件」 | 达成 | `CollectionsPage.tsx:142-145` `tabCode` 与原型表达式一致 |
| 空夹露出内凹夹口 | 达成 | `.collectionMouth`（`workspace-me.module.css:289-306`） |
| **收藏夹内页要有内容** | **未达成** | fan 是纯 CSS 渐变色块，色相由 `collection.id` 决定（`CollectionsPage.tsx:158-160`）。`Collection` 接口无 `items` / `cover`（`api/gen/model/collection.ts:35-52`）。读者看不出夹里装的是什么 |
| **收藏/已收藏有书签图标** | **未达成** | 全站 `<svg>` 共 25 处 / 17 文件，**没有一处是书签**。规范 §6 明确要求 |

### 2.3 规范 §6 图标：没有共享图标组件

- **无共享 Icon 组件**。25 处内联 `<svg>` 分散在 17 个文件。
- **描边宽度 11 种混用**：1 / 1.2 / 1.3 / 1.4 / 1.5 / 1.6 / 1.7 / 1.75 / 1.8 / 1.9 / 2.2。同一屏内 `empty-state.tsx` 用 1.3、`error-state.tsx` 用 1.2–1.8、`demo-card.tsx` 用 1.5 与 1.8、`AppShell.tsx` 用 1.9。
- 原型的图标源是集中的：`style-showcase/js/00-util.js` 的 `DD.icon` / `ICONS` 查表。**这个模块没有移植**。

### 2.4 IA 文档（`docs/信息架构与页面设计.md`）冲突

| IA 要求 | 实际 | 位置 |
|---|---|---|
| §5.1 详情页宽度 `default`（896px） | `wide`（1152px） | `app/routes.ts:110` |
| §5.5 表格窄屏横向滚动 | 模型详情页两张表**没有** `overflow-x-auto`（其余 5 个基准页都有） | `ModelPage.tsx:178`、`ModelPage.tsx:232` |
| §7 系统页在设计语言内 | 403 / 500 脱离设计语言；500 含 `dark:` 变体 | `NotFoundPage.tsx` / 错误页 |
| §7.2「前端不读 role 猜权限」 | `AdminModelsPage.tsx:150` 直接读 `me.role`，而 `AdminReviewPage` 用 `me.permissions` | 权限过滤双口径 |
| 404 的 `NO.404` 应为耳签形状 | 用衬线体且非耳签形状 | `NotFoundPage.tsx` |

### 2.5 规范之外：字号下限

规范要求最小字号 12px。**5 处实写 11px**：

- `styles/home-stack.css:226` `font-size: 11px`
- `features/demo/DemosFeaturedShowcase.tsx:162` `text-[11px]`
- `routes/DemosPage.module.css:286` `font-size: 11px`
- `routes/HomePage.tsx:403` `text-[11px]`
- `routes/workspace-me.module.css:354` `.collectionDefaultTag` `font-size: 11px`

另有 3 处 `padding: 0 11px` / `border-radius: 11px` 是几何值不是字号，不违规。

---

## 3. 风格是否一致：全站语言分界图

### 3.1 分界现状

我把 35 个页面按"用了哪一套语言"分类。这张图说明问题不是"有些页面没做"，而是**迁移在作品域停下了**：

| 语言层级 | 页面 | 说明 |
|---|---|---|
| **档案室完整语言**（`FolderShell` + 耳签 + 纸页 + 磨砂） | 首页、作品库、探索、详情、排行榜、收藏夹 | 6 页。材质精细，但内部有裂缝（见 3.2） |
| **附页语言**（`.sheetTabbed` + `.sheetEar` + `.sheetBody`，无文件夹） | 作者档案、基准详情、版本历史、收藏夹详情（管理区）、编辑作品、投稿、提案详情 | 7 页。耳签附页成立，是全站第二好的语言层 |
| **列表语言**（`.rowList` + `.badge` + `.mono`，无纸页无耳签） | 我的作品、历史、通知、提案列表、管理收件箱、审核、申诉 | 6 页。干净但"档案室感"弱 |
| **表格语言**（裸 `.table` / `.panel`，无纸页容器） | 模型目录、模型详情、基准目录、基准来源 | 4 页。**配方存在但未使用** |
| **上一代**（白纸 + Tailwind） | 设置、关于、403、404、500、Dev Room | 6 页 |
| **特殊** | 基准总览（矩阵）、基准排行榜（卡片） | 2 页。功能对，语言各有问题 |

### 3.2 同一页面内的两套语言

**排行榜（`/rankings`）是最明显的例子**：

- 前 3 名是「领奖台」——`FolderShell` + 磨砂 + 抬升 + 底边不齐。规范对排行榜的要求是**素列表**（名次列 + 前三名展示字体 + 青绿短线），领奖台直接偏离。
- 第 4 名之后退回普通白卡片。
- 结果：同一个页面里读者看到两种完全不同的视觉体系，且分界点恰好在第 3/4 名之间——**这个分界没有任何信息含义**。

**基准排行榜（`/benchmarks/leaderboards`）是第二个例子**：规范要求素列表，实际用 `.boardTrack` / `.boardFill` 进度条（`benchmarks-pages.module.css:118-135`）。进度条暗示"可比较的量"，而规范明确"不跨榜比较、不归一化"——**视觉语言在承诺一件产品明确拒绝的事**。

**裁决入口三处不一致**：审核卡内 `.decisionBox`（`AdminReviewPage.tsx:259`）、提案详情耳签附页（`ProposalDetailPage.tsx:179`）、申诉条内联框（`AdminAppealsPage.tsx:99`，**无耳签**）。同一个"裁决"动作，三种容器。

### 3.3 配方空转：写了但没用

这是最值得单独指出的一类问题——**它们看起来像"已经做了"，实际没有**：

| 配方 | 定义位置 | 实际使用 |
|---|---|---|
| `.sheetTabbed` / `.sheetEar` / `.sheetBody` | `models-benchmarks.module.css:34-77`（注释明确写"耳签与作品卡耳签同值"） | `ModelsPage` / `BenchmarksPage` / `BenchmarkSourcesPage` / `BenchmarkOverviewPage` / `ModelPage` **全部未使用**；只有 `BenchmarkDetailPage` 用了 |
| `--w-auth` / `--w-form` / `--w-narrow` / `--w-default` / `--w-wide` / `--w-hero` | `tokens.css:166-171` | `components/layout/page.tsx:5-11` 用 Tailwind `max-w-sm` / `max-w-2xl` / `max-w-3xl` / `max-w-4xl` / `max-w-6xl`。**6 个令牌零引用** |
| `categoryLabel` 字典 | `content/benchmark-sources.ts` | 总览页用了；`BenchmarkDetailPage` 三处打印英文键（`source.categories.join(' · ')`） |
| `NavItem.badge` 能力 | `navigation.ts:34` + `nav-list.tsx:53-55` 渲染已支持 | `meNav` **从不赋值 badge**，通知未读数不进导航。原型 `06-pages-account.js:11` 的 `ME_NAV` 是配了的 |

### 3.4 附页配方 4 份副本，且已漂移

| CSS 模块 | `.sheetTabbed` | `.sheetEar` | `.sheetBody` | 耳签字号 |
|---|---|---|---|---|
| `routes/detail-pages.module.css` | :25 | :35 | :59 | — |
| `routes/models-benchmarks.module.css` | :34 | :45 | :69 | `--fs-micro` |
| `routes/public-pages.module.css` | :32 | :42 | :66 | — |
| `routes/workspace-pages.module.css` | :38 | :48 | :73 | `--fs-caption` |

**耳签字号已经分叉**（`--fs-micro` vs `--fs-caption`）。这意味着"耳签"这个全站最重要的识别符号，在不同页面上字号不同。任何一次材质或字号调整要改四遍，第四遍一定会漏。

### 3.5 控件库：三个系统性失效

| 问题 | 证据 | 后果 |
|---|---|---|
| **圆角分工失效** | 默认按钮、分页、文件按钮、Menu 触发器全部 `--r-pill` | 规范用圆角区分"操作 / 容器 / 标签"，现在全站圆角不携带信息 |
| **焦点环 = 选中色** | `.active` 选中态与 `:focus-visible` 同色同粗 | 键盘用户无法区分"我聚焦在这里"和"这一项被选中"。原型也有同样问题 |
| **两套禁用语言** | 一处用 `opacity`，一处用 `--ink-4` + 灰底 | 禁用态在不同控件上看起来不像同一件事 |
| **评分色硬编码** | `rating.module.css` 硬编码 `#c9811a` / `#b87314`，未走令牌 | 换主题色时评分星会掉队 |

### 3.6 首页：氛围光幕把纸染蓝了

规范要求画布近白 `#FDFDFB`。实际首页被「氛围光幕」染成冷蓝灰，8 层 `blur(68px)` 的封面叠在后面。这带来两个问题：

1. **违反规范**：背景不是近白。
2. **材质冲突**：冷蓝雾 + 暖米纸是两种色温。磨砂 PP 的暖感被冷雾吃掉，首页看起来像"科技产品落地页"，不像"档案室"。

概念参考图 `concept_a_stationery_archive`（文具档案室）的背景是**暖白桌面 + 一盏台灯的局部暖光**，不是全屏冷雾。这个方向才对（改造见 4.8）。

---

## 4. 有没有更好的展示方式：七个创新方向

这一章是"不要拘泥现有范式"的部分。我先说清楚现有范式是什么、它在哪里撑不住，再给替代方案。**每个方案都标注了依赖（是否需要后端改契约）、成本、以及我是否推荐现在做。**

### 4.0 现有范式与它的三个失效点

现有范式：**每页一个容器 + 网格 + 详情是独立页面**。它撑不住三件事：

1. **规模**：43 件作品时，3 列网格好看。4000 件时，网格变成一面墙，而站点**只有这一个视图**。没有索引卡视图、没有目录视图、没有"按分类抽屉找"。
2. **场景**：作品库是"找东西"的地方，但它把首屏给了 16:9 大窗轮播——那是首页该做的事。
3. **隐喻**：文件夹的完整动作是"架上 → 抽出 → 翻开 → 归档"。现在只有"架上"的静态造型。点击卡片后页面硬切，隐喻断了。

### 4.1 方案 A：抽出过场——把文件夹隐喻补完 ★★★ 强烈推荐

**问题**：全站 `view-transition` 零命中。原型已实现（`09-app.js:485-491/566/597-601` + `styles/01-base.css:245-320`），未移植。

**方案**：点击作品卡时，卡片不是消失，而是**从网格里被抽出来、转向读者、翻开成详情**。用 View Transitions API 的共享元素实现。

具体做法：

```tsx
// web/src/features/demo/demo-card.tsx
// 给卡片的三个关键部位各一个稳定名字，slug 做命名空间
<Link
  to={'/demos/' + demo.slug}
  className="pp-folder-card"
  style={{ viewTransitionName: 'folder-' + demo.slug }}
>
  <div className="pp-folder-card__art" style={{ viewTransitionName: 'cover-' + demo.slug }}>
  <h2 className="pp-folder-card__title" style={{ viewTransitionName: 'title-' + demo.slug }}>
```

```tsx
// web/src/routes/DemoDetailPage.tsx
// 详情页对应部位用同名，浏览器自动配对做形变
<div className="pp-detail-cover" style={{ viewTransitionName: 'cover-' + slug }}>
<h1 className="pp-detail-title" style={{ viewTransitionName: 'title-' + slug }}>
```

```css
/* web/src/styles/base.css 追加：抽出动势 */
@media (prefers-reduced-motion: no-preference) {
  ::view-transition-old(folder-*) {
    animation: folder-pull-out 420ms var(--ease-spring) both;
  }
  ::view-transition-new(folder-*) {
    animation: folder-open 520ms var(--ease-spring) both;
  }
}
@keyframes folder-pull-out {
  to { transform: translateY(-6%) rotate(-1.5deg) scale(0.94); opacity: 0; }
}
@keyframes folder-open {
  from { transform: translateY(8%) rotate(1.2deg) scale(1.06); opacity: 0; }
}
```

**关键细节**：`view-transition-name` 必须在同一时刻全站唯一。列表里渲染 20 张卡就是 20 个唯一名字，这是合法的；但**筛选/翻页时同一 slug 不会重复**，所以用 slug 做命名空间是安全的。详情页只给当前 slug 命名，不会冲突。

**成本**：2 天。**依赖**：无后端改动。**风险**：Chrome 111+ / Safari 18+ / Firefox 144+ 支持；不支持时自动降级为硬切（View Transitions 是渐进增强，天然安全）。

**动效规格**：见 **附录 D · M-02 翻开**（时长 / 曲线 / 命名规则 / 降级）。

**为什么排第一**：它是"看起来像完整产品"与"看起来像套了皮的列表页"的分界。成本低、风险低、收益最高。

### 4.2 方案 B：详情页不是页面，是「打开的档案袋」 ★★★ 推荐

**问题**：详情页当前是「顶部横幅 + iframe 运行台 + 右栏卡片」，宽度 `wide`(1152) 与 IA §5.1 的 `default`(896) 冲突；耳签被「分类 · web」占用且运行台耳签重复；评分/收藏被挤到右栏；「宽屏展开」按钮名不副实。

**方案**：改成**三段式档案袋**——

| 段 | 内容 | 宽度 |
|---|---|---|
| **封面页** | 大题名（衬线）、`NO.` 编号 + 分类耳签、作者、评分、状态戳（骑缝章式） | `default` 896 |
| **内容页** | 运行台（iframe），占满；「宽屏展开」**真的**把它推到视口全宽 | 896 → 破格到 100vw |
| **附页** | 模型声明、评分与收藏、版本历史、相关作品 | `default` 896 |

**三个具体修正**：

1. **宽度回到 `default`**，改 `app/routes.ts:110`。但运行台要能"破格"——用 `margin-inline: calc(50% - 50vw)` 让它突破容器，同时保留 `max-width` 防止超宽屏失控。
2. **耳签去重**：封面页耳签是「`NO.0412` · 分类」，运行台耳签改成「运行台 · `demo-0e588620`」。当前两个耳签都写分类，读者以为有两个分类。
3. **「宽屏展开」名不副实**——这个按钮现在不改宽度。要么让它真的展开（推荐），要么删掉。**留一个不工作的按钮比没有按钮更伤**。

**成本**：3 天。**依赖**：无。

### 4.3 方案 C：索引卡视图——给列表第二种形态 ★★☆ 推荐（第二优先）

**问题**：作品库只有一个视图。43 件时网格好看，4000 件时网格是一面墙。

**方案**：作品库顶栏加一个视图切换器，三态：

| 视图 | 形态 | 适用 |
|---|---|---|
| **架上**（现有） | 3 列磨砂文件夹网格 |  browsing / 视觉浏览 |
| **索引卡**（新） | 5 列 × N 行，每张只露耳签（`NO.` + 分类）+ 题名 + 一行作者·评分 | 查找 / 扫描，信息密度是网格的 3 倍 |
| **目录**（新） | 单列紧凑行：编号 / 题名 / 作者 / 分类 / 评分 / 日期 | 精确筛选后的结果核对 |

索引卡视图的造型直接取自**图书馆目录柜**：等宽编号、衬线题名、卡片之间是抽屉隔板（不是网格间距）。这和现有文件夹语言是**同一套材质的不同摆放**，不是新语言。

```css
/* web/src/routes/DemosPage.module.css 追加 */
.indexDrawer {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 1px;                        /* 抽屉隔板：不是间距，是缝 */
  background: var(--line-1);       /* 缝的颜色 */
  border: 1px solid var(--pp-line);
  border-radius: var(--r-lg);
  overflow: hidden;
}
.indexCard {
  background: var(--paper);
  padding: 10px 12px 12px;
  transition: background-color var(--dur-fast) ease;
}
.indexCard:hover { background: var(--cream-1); }
```

**成本**：2 天。**依赖**：列表接口需要 `no`（编号）、`author`、`rating` 字段（见 6.3）。**没有这些字段，索引卡只能显示题名，价值减半。**

### 4.4 方案 D：探索页 → 分类抽屉柜 ★★☆ ——**【未采纳】**

> 本文档收录时是推荐方案；实际决定是 `/explore` 保持三维档案场景（[信息架构与页面设计.md](./信息架构与页面设计.md) §5.6），本方案未落地。分类抽屉的思路可另开票评估。

**问题**：探索页 4/6 张卡的耳签写「作品」——因为 `classifications` 为空时兜底是字面量。分类目录接口 `/api/v1/classifications/catalog` **返回 404**。分类目前只能当筛选器用，不能当导航用。

**方案**：把探索页改成**一排抽屉**。每个抽屉的耳签是一个分类域（题材 / 技法 / 主题 / 类型），拉开露出该域下的标签卡。点标签 → 跳到该分类的作品列表。

这把分类从"筛选条件"提升为"信息架构"。理由：43 件作品时筛选器够用；4000 件时读者需要的是**先收窄到域，再挑标签**，这是目录柜的用法，不是筛选面板的用法。

**成本**：3 天。**依赖**：**基线时**推断需要后端补分类目录接口（当时 `/api/v1/classifications/catalog` 返 404）；**实际 dev 上已有 `GET /api/v1/classifications`**（前端 `listClassifications()` 在用），所以这个依赖在现状下**不成立**——方案若要重做，应先按真实接口重新评估。

### 4.5 方案 E：无封面作品生成「素封面」 ★★★ 强烈推荐（性价比最高）

**问题**：首件作品 `coverUrl` 为空，卡片是**空白 + 24px 小文件图标 + 「暂无封面」**。真实数据里 43 件中就有这种情况。

**方案**：无封面时，用**标题首字 + `NO.` 编号 + 分类色带**排一张档案封面——像图书馆的索书卡。纯前端、零后端依赖。

```tsx
// web/src/features/demo/demo-card.tsx 替换 placeholder 分支
{demo.coverUrl ? (
  <img src={demo.coverUrl} alt="" decoding="async" />
) : (
  <div className="pp-folder-card__plaincover" data-tone={toneIndex}>
    <span className="pp-folder-card__plaincover-no">NO.{String(no).padStart(4, '0')}</span>
    <span className="pp-folder-card__plaincover-glyph">{displayTitle.slice(0, 1)}</span>
    <span className="pp-folder-card__plaincover-band" />
  </div>
)}
```

```css
.pp-folder-card__plaincover {
  display: grid;
  grid-template-rows: auto 1fr auto;
  height: 100%;
  padding: 10px 12px;
  background: var(--paper);           /* 纸，不是白 */
  color: var(--ink-3);
}
.pp-folder-card__plaincover-no {
  font-family: var(--font-mono);
  font-size: var(--fs-micro);
  letter-spacing: 0.08em;
  color: var(--ink-4);
}
.pp-folder-card__plaincover-glyph {
  align-self: center;
  font-family: var(--font-serif);
  font-size: 56px;
  line-height: 1;
  color: var(--ink-2);
  opacity: 0.5;
}
.pp-folder-card__plaincover-band {    /* 分类色带 */
  height: 4px;
  border-radius: 2px;
  background: var(--band-tone, var(--pp-depth));
}
```

**成本**：0.5 天。**依赖**：需要 `no` 字段（见 6.3）；没有 `no` 时退化为只有首字 + 色带，仍然远好于空白。

**为什么排这么前**：它是唯一能把"数据缺口"变成"设计特色"的改动。空白卡是全站最伤的东西——它让读者以为页面坏了。

### 4.6 方案 F：基准总览 → 标本比对台 ★☆☆ 可选

**问题**：总览矩阵功能是对的（sticky 双轴、24 列 × 200 行上限、不静默截断），但它是"电子表格"，不是档案室。

**方案**：保持矩阵不变，加一个**比对模式**——勾选 2–4 个模型，抽出成并排的档案卡：每张卡一个模型，指标横向排列，名次用徽章，**缺测项显示为「未送检」的空格子而不是 `—`**。

**重要约束**：规范明确"不归一化、不合成总分、不做跨列颜色"。所以**不做雷达图、不做综合分、不做跨榜热力色**。只做"同一榜内并排"，这不违反口径。

**成本**：4 天。**依赖**：无。**我的判断**：这是"锦上添花"，等前面几批做完再考虑。基准总览的真正问题是它没有纸页容器和耳签（第 7.3 批），那个更基础。

### 4.7 方案 G：纸质触觉微交互层 ★☆☆ 可选（但其中一项是 P0）

**这一组是"大胆创新"的部分，但我要先说清楚：它们是氛围层，不是功能层。** 建议在 P0/P1 全部落地后再做，否则会在错误的材质基础上叠装饰。

| 元素 | 现状 | 方案 | 优先级 |
|---|---|---|---|
| **收藏按钮** | **完全没有书签图标**（违反规范 §6） | 做成回形针，夹在卡片右上角；已收藏 = 回形针夹住 + 青绿 | **P0**，这是规范要求不是创新 |
| 审核状态 | 胶囊徽章 | 骑缝章（圆形印章，衬线字，可旋转 −8°） | P3 |
| 驳回理由 | 正文字体 | 铅笔批注（手写体 + 铅笔灰 + 轻微倾斜） | P3 |
| 分页 | 禁用态按钮 | 穿孔标签（左侧打孔 + 撕线） | P3 |

**成本**：P0 项 0.5 天；P3 项共 3 天。**依赖**：P3 需要引入手写字体（`fonts.css` 已有 662 行，加一套子集字体的成本要评估）。

### 4.8 方案 H：首页「台灯」取代「氛围光幕」 ★★★ 推荐

**问题**：背景被染成冷蓝灰（规范要求近白 `#FDFDFB`）；8 层 `blur(68px)` 封面。

**方案**：背景保持近白，光感来自**一盏台灯照在桌面上**——一个偏右上方的暖色径向渐变，中心暖、边缘回到画布色。

```css
/* web/src/styles/home-stack.css 替换氛围光幕 */
.home-lamp {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background:
    radial-gradient(120% 90% at 68% 22%, rgba(255, 244, 224, 0.9) 0%, rgba(255, 244, 224, 0) 62%),
    radial-gradient(80% 60% at 12% 88%, rgba(232, 226, 214, 0.55) 0%, rgba(232, 226, 214, 0) 58%);
}
```

同时把封面模糊层从 **8 层 `blur(68px)` 降到 3 层 `blur(48px)`**：既省性能（8 层大半径模糊是首页最大的合成开销），又让"后面还压着别的档案"这件事**看得见**——现在 68px 的模糊把后层抹成了一片色雾，读者看不出那是封面。

**成本**：1 天。**依赖**：无。**风险**：首页是全站视觉锚点，改动后需要全断点回归。

### 4.9 创新方案的优先级与依赖汇总

| 方案 | 成本 | 后端依赖 | 建议批次 |
|---|---|---|---|
| E 素封面 | 0.5 天 | `no` 字段（可降级） | **P0** |
| G-1 收藏书签图标 | 0.5 天 | 无 | **P0**（规范要求） |
| H 首页台灯 | 1 天 | 无 | P1 |
| A 抽出过场 | 2 天 | 无 | P1 |
| B 详情三段式 | 3 天 | 无 | P2 |
| C 索引卡视图 | 2 天 | `no`/`author`/`rating` | P2 |
| D 分类抽屉柜 | 3 天 | **`catalog` 接口（当前 404）** | P3 |
| F 比对台 | 4 天 | 无 | P4 |
| G-2/3/4 触觉层 | 3 天 | 无 | P4 |

---

## 5. 布局是否可以进一步调整

### 5.1 作品库：把首屏还给"找东西"

**现状**（1440×900 实测）：顶部 16:9 大窗轮播（6s 自转）几乎占满首屏，下方才是卡片网格。**390×844 窄屏更严重**——大窗占掉约 60% 的可视高度，卡片第一行只露出上半截。

**判断**：作品库是**检索页**，不是**展示页**。大窗轮播属于首页。

**方案**：大窗降级为**精选条**——

| | 现状 | 建议 |
|---|---|---|
| 高度 | 16:9 自适应（1440 宽下约 620px） | 固定 `280px`（桌面）/ `200px`（窄屏） |
| 内容 | 16:9 封面 + 右侧编目卡 | 21:9 封面 + 叠在左下角的题名与编号 |
| 轮播 | 6s 自动 | **停掉自动**，改手动翻页 + 进度线 |
| 窄屏 | 占 60% 可视高度 | 占 25%，卡片第一行完整露出 |

**为什么要停掉自动轮播**：档案室不该自己动。自动轮播还有三个具体问题——① 它在读者阅读时抢注意力；② 6s 不足以读完右侧编目卡；③ 窄屏耳签被截断（实测显示「精选轮播 · SPOTLI…」），自动切换时截断位置还会跳。

### 5.2 首页：前盖四行信息错位

**现状**（`HomeArchiveHero.tsx` 前盖）：

| 行 | 现状内容 | 规范/原型期望 |
|---|---|---|
| 1 | 题名 | 题名 ✅ |
| 2 | 分类 | 分类 ✅ |
| 3 | **「全站精选 · 日期」** | **作者 · 评分** |
| 4 | **只有 1 个 chip** | **技术 + 可运行**（双 chip） |

第 3、4 行的错位**不是实现疏忽，是后端契约缺口**——列表接口 `DemoSummary` 只返回 `classifications / coverUrl / createdAt / lifecycleState / matchedIn / slug / title`，**没有 `author`、`rating`、`demoType`、`viewCount`、`no`、`description`**。前盖只能拿 `createdAt` 凑第 3 行，拿 `classifications` 凑第 4 行的 1 个 chip。

**方案分两步**：

- **前端立即可做**：第 3 行改成「`NO.` · 分类 · 日期」（把编号提上来，日期降到末位），第 4 行 chip 补齐为「分类域 + `matchedIn` 命中标记」。这不依赖后端，但只是止血。
- **根治**：见 6.3 的接口契约建议。

**窄屏入口缺失**：窄屏**没有可见的「查看 XX」入口**——唯一入口是覆盖整个卡片的透明 `<Link>`。触摸用户看不到任何"可点"的信号。**必须补一个可见入口**（`demo-card.tsx:76` 的 `.pp-folder-card__callout` 在窄屏被隐藏了）。

### 5.3 详情页：宽度与三段式

见 4.2。要点复述：

- `routes.ts:110` `wide` → `default`，与 IA §5.1 对齐。
- 运行台局部破格到视口宽，「宽屏展开」真的展开。
- 耳签去重：封面页耳签 = `NO.` + 分类；运行台耳签 = 「运行台 · slug」。
- 评分/收藏从右栏移回内容区下方（当前右栏在窄屏会堆到最下面，评分变成页面最后一个元素）。

### 5.4 排行榜：素列表

**现状**：Top 3 领奖台（偏离规范）+ 底边不齐 + 第 4 名起退回普通白卡片。

**方案**：全页统一为素列表——

| 名次 | 呈现 |
|---|---|
| 1–3 | 展示字体（衬线，大一号）+ 名次列青绿短线 |
| 4+ | 正文字体 + 名次列次级墨色 |
| 全部 | 统一行高、统一底边、统一容器 |

**成本**：1 天。**注意**：这不是"把领奖台做精致"，是**删掉领奖台**。规范要的是素列表。

### 5.5 模型 / 基准：补纸页容器与耳签

**现状**：4 页（模型目录、模型详情、基准目录、基准来源）表格裸浮，无纸页容器、无耳签、无口径附页；说明文字占满首屏，下方大片空白。

**方案**：`models-benchmarks.module.css` 里**已经写好的** `.sheetTabbed` / `.sheetEar` / `.sheetBody` 直接用上——

| 页面 | 改造 |
|---|---|
| 模型目录 | 列表包进 `.sheetBody`，耳签写「模型目录 · 9842 条」；工具条移到附页上方 |
| 模型详情 | 三个 `Section`（档案 / 站内表现 / 第三方基准）改成三个耳签附页 |
| 基准目录 | 表格包进 `.sheetBody`，耳签写「基准目录 · N 张榜」 |
| 基准来源 | 按 category 分节，每节一个耳签附页 |
| 基准总览 | 矩阵包进 `.sheetBody`，耳签写「模型 × 基准 · 24 列 × 200 行」；口径三行移到耳签下方 |

**同时修两个具体缺陷**：

1. `ModelPage.tsx:178` 与 `:232` 两张表**缺 `overflow-x-auto`**（其余 5 个基准页都有），违反 IA §5.5。窄屏会横向溢出。
2. `models-benchmarks.module.css:388` 的 `.specTable` 只给 `tabular-nums` **没给 `--font-mono`**——属性表数值与基准表数字是两套字形口径。

### 5.6 窄屏（390px）专项

实测发现的问题：

| 问题 | 位置 |
|---|---|
| 作品库大窗占 60% 可视高度 | `DemosFeaturedShowcase.tsx` |
| 轮播耳签被截断（「精选轮播 · SPOTLI…」） | `DemosFeaturedShowcase.tsx` |
| 首页无可见「查看」入口 | `demo-card.tsx:76` `.pp-folder-card__callout` 窄屏隐藏 |
| 模型详情两张表横向溢出 | `ModelPage.tsx:178`、`:232` |
| 作者档案页 104px 徽章留白未回收 | `AuthorPage.module.css`（原型侧同样问题） |
| 无 ≤390px 专属断点 | 全站 |

**建议**：加一个 `@media (max-width: 390px)` 断点专门处理耳签截断与留白回收。耳签在窄屏**必须**用 `DD.fitTabs` 那样的宽度自适应（原型的 `00-util.js:187-256`），或者允许耳签换行——**截断是三者中最差的**。

---

## 6. 各部分是否实现各自功能

### 6.1 功能完整性矩阵

| 页面 | 设计意图 | 实际行为 | 缺口 |
|---|---|---|---|
| 首页 | 用 3D 叠堆建立"档案室"第一印象，并给出进入单件作品的路径 | 叠堆渲染正常，6s 自动轮播 | 前盖第 3/4 行信息错位（无作者/评分/类型）；**窄屏无可见入口**；`pad-*` 是假分类 |
| 作品库 | 检索与筛选 | 大窗 + 网格 + 分页可用 | 大窗挤占首屏；耳签无 `NO.`；无封面作品空白；信息行是日期不是作者·评分 |
| 探索 | 按分类发现作品 | 可用 | 4/6 张耳签写「作品」；**分类目录接口 404** |
| 详情 | 展示作品内容、作者、模型声明 | 运行台可用 | 作者显示「（未知者）」；耳签重复；宽度违反 IA；「宽屏展开」名不副实；**全站无 View Transitions** |
| 排行榜 | 按口径排行 | 可用 | Top 3 领奖台偏离规范；第 4 名起换语言 |
| 模型目录 | 列出登记模型 | 可用（9842 条） | 无纸页容器/耳签；`statusLabel` 本地重复定义 |
| 模型详情 | 档案 + 站内表现 + 第三方基准三块 | 三块分开呈现，口径正确 | 两张表缺窄屏横向滚动；状态文案与 `profile-completeness.ts` 双轨；状态只拼进描述串，无胶囊 |
| 基准目录 | 只陈列"有哪些榜" | 口径正确（不跨榜比较） | 表格裸浮无纸页 |
| 基准总览 | 一屏回答"同模型在各榜的位置" | sticky 双轴、上限提示、缺格 `—` 不补零，**口径全部正确** | 无纸页容器；组头居中/子表头左对齐错位 |
| 基准排行榜 | 分榜陈列 | 卡片 + 预览条 | **非素列表**；所有榜卡 `href` 指向同一常量 `EPOCH_URL`，卡脚却写「原榜 →」；预览区 `aria-hidden`，数值对读屏不可见 |
| 基准详情 | 单榜详情 + 口径来源 | **全站唯一完整落实耳签附页的页面**（5 个 `Sheet()` + `ProvenanceSection`） | 「能力象限」打印英文键，未用 `categoryLabel` |
| 我的作品 | 状态、预览与编辑入口 | 状态表（生命周期 × 审核态 × 软删）设计扎实 | 无 `NO.`；列表语言偏弱 |
| 收藏夹 | 一夹多页的档案袋 | 耳签、三张内页、空夹口、公开性、总数**全部达成** | **内页是纯 CSS 渐变，读者看不出夹里是什么** |
| 通知 | 审核结果与评分提醒 | 未读态表达完整（暖纸底 + 青绿点 + 「未读」） | **未读数不进导航**（`meNav` 从不赋值 `badge`） |
| 设置 | 账号设置 | **空壳**：2 个 `.panel` + 裸下划线链接，无表单无状态 | 功能未实现 |
| 管理收件箱 | 三组待办 + 批量裁决 | 计数卡、批量通过/驳回、逐条结果均可用 | 三组待办用裸 `h2`；「治理」导航组**生产恒空**（用户/审计/设置/分类/公告/精选全是 DEV fixture） |
| 管理审核 | 逐件审核 | `.reviewCard` + `.decisionBox` 成立 | 分组标题缺失 |
| 提案详情 | 裁决提案 | 耳签附页 + `payloadPre` 成立 | **「通过（执行器未接入）」是 `<span>` 不是禁用按钮**——只有外观没有行为 |
| 申诉 | 处理申诉 | 列表可用 | `.sheet` **无耳签**，与提案详情附页语言不一；状态固定 `pending` |
| 403 / 404 / 500 | 系统页 | 可用 | **脱离设计语言**；500 含 `dark:` 变体（违反 IA §7）；404 的 `NO.404` 用衬线体且非耳签形状 |
| Dev Room | 开发期页面陈列 | 路由层门禁正确（`import.meta.env.DEV`），生产落 `UnavailablePage` | `DevRoomPage` / `PagesListPage` 是**静态 import**（`router.tsx:3-4`），生产包仍带其代码 |

### 6.2 假交互与死路清单

这类问题的共同特征是**界面承诺了一件产品不做的事**，比"功能没做"更伤：

| 位置 | 表现 | 建议 |
|---|---|---|
| `ProposalDetailPage.tsx:211` | 「通过（执行器未接入）」渲染为 `<span>`，无 `disabled`、无 `aria-disabled`、不可聚焦 | 改成 `<Button disabled>` 并加 `title` 说明；或直接隐藏 |
| `BenchmarkLeaderboardsPage.tsx:33,91` | 所有榜卡 `<a href>` 同一个 `EPOCH_URL` 常量，卡脚写「原榜 →」 | 指向各自原榜 URL，或改文案为「前往基准来源」 |
| 同上 `:98` | 预览区整体 `aria-hidden`，分数与名次对读屏不可见 | 去掉 `aria-hidden`，给预览区一个可访问名 |
| 首页 `pad-*` 分类 | 看起来像分类标签，实际不是分类 | 改成真分类链接，或移除 |
| 原型 `style-showcase` | 3 个分类（story / education / music）彻底失联，点击静默 `return` | 原型侧问题；`web/` 未继承 |
| 原型 | 通知分页、外链打开、版本回滚是假交互 | 原型侧问题；`web/` 未继承 |
| 收藏夹内页 | 看起来像"夹里有东西"，实际是按 `collection.id` 取色的渐变块 | 见 6.3 契约建议 |

### 6.3 后端契约缺口：这是很多设计问题的真正根因

**列表接口 `DemoSummary` 只返回 7 个字段**：`classifications` / `coverUrl` / `createdAt` / `lifecycleState` / `matchedIn` / `slug` / `title`。

**详情接口 `DemoDetail` 有**：`author` / `rating` / `viewCount` / `downloadCount` / `demoType` / `models` / `description` / `canEdit` / `isAuthor` / `lifecycleActions` / `moderationState` / `publishedAt` / `updatedAt`。

**缺失的 6 个字段直接导致了 4 个设计缺陷**：

| 缺失字段 | 导致的设计缺陷 |
|---|---|
| `author` | 卡片信息行只能写日期（`demo-card.tsx:20`）；首页前盖第 3 行写成「全站精选 · 日期」 |
| `rating` | 卡片与前盖都无法显示评分——而评分是作品库最重要的排序信号之一 |
| `demoType` | 首页前盖第 4 行只有 1 个 chip（应为技术 + 可运行） |
| `viewCount` | 排行榜与"热门"缺少解释性数据 |
| `no`（编号） | **耳签无法显示 `NO.` 编号**（规范要求）；素封面方案降级；索引卡视图价值减半 |
| `description` | 卡片无法显示简介；探索页「简介命中」标记缺少上下文 |

**建议**：在 `DemoSummary` 增加 `author`（`{displayName, username}`）、`rating`（`{average, count}`）、`demoType`、`viewCount`、`no`、`descriptionExcerpt`（截断到 120 字）。**这是一次接口变更，收益覆盖首页、作品库、探索、搜索、分类五个页面。**

**如果后端改不动**，前端能做的止血是：

1. 耳签用 `classifications` 的稳定哈希生成一个**站内序号**（不是真 `no`，但视觉上成立）——不推荐，因为它会随筛选变化而跳号，反而更糟。
2. 卡片信息行改成「分类 · 日期」，把日期放到末位而不是首位。
3. 首页前盖第 3 行改成「分类域 · 日期」，第 4 行 chip 补齐为「分类域 + `matchedIn` 命中标记」。

**我推荐先做后端变更**。理由：耳签的 `NO.` 编号是规范明确要求的，而它无法用前端手段伪造。

### 6.4 其他契约缺口

| 缺口 | 影响 | 建议 |
|---|---|---|
| `GET /api/v1/classifications/catalog` **返回 404** | 分类无法作为导航结构（方案 D 依赖它） | 后端补接口 |
| `Collection` 无 `items` / `previewCovers` | 收藏夹内页只能是渐变色块 | `Collection` 增加 `previewCovers: string[]`（最多 3 张） |
| 详情 `author` 可能为空 | 详情页显示「（未知者）」 | 补作者兜底（匿名化显示），或后端保证非空 |
| 首件作品 `coverUrl` 为空 | 空白卡 | 前端素封面方案（4.5）可完全覆盖，无需后端 |

### 6.5 权限与导航

- **权限双口径**：`AdminModelsPage.tsx:150` 直接读 `me.role`，而 `AdminReviewPage` 用 `me.permissions`。IA §7.2 明确"前端不读 role 猜权限"。**统一到 `me.permissions`**。
- **「治理」导航组生产恒空**：`navigation.ts:106` 分了 待办 / 内容 / 治理 三组，`routes.ts` 只登记了 待办×4 + 内容×1，治理组的 6 项全是 DEV fixture（`fixtures.tsx:256-317`）。生产环境会出现一个永远空着的分组。**要么隐藏空组，要么补真实页面。**
- **未读数不进导航**：`NavItem.badge`（`navigation.ts:34`）与 `NavList` 渲染（`nav-list.tsx:53-55`）**都已经支持**，只是 `meNav` 从不赋值。接上 `unreadCount` 即可，成本极低。

### 6.6 关于登录态页面的证据强度

`/me/*` 与 `/admin/*` **没有截图取证**（无账号凭据，且不应改动你的数据库）。第 6.1 章中这些页面的结论来自：

- 源码通读（7 个只读 Agent 分区覆盖，含具体文件与行号）
- 既有台账的实测记录

**证据强度低于其他章节**。建议你在有账号的环境下补一轮截图，重点看：管理收件箱的三组待办在窄屏的堆叠、审核卡的裁决区在 390px 下的按钮换行、通知列表未读态的暖纸底与页面背景的对比度。

---

## 7. 实施改造方案

**分批原则**：每批可独立合并、独立验收，不依赖后续批次。P0/P1 完成后再动 P2+，避免在错误的材质基础上叠装饰。

### 7.1 【P0 · 0.5 天】令牌校准——全站 19 页同步回暖

**改动文件**：`web/src/styles/tokens.css`（唯一文件）

```css
/* tokens.css:10 */
- --canvas-paper: #faf9f6;
+ --canvas-paper: #faf8f4;      /* 原型 00-tokens.css:13 */

/* tokens.css:47 */
- --pp-line: rgba(146, 128, 98, 0.34);
+ --pp-line: rgba(146, 118, 76, 0.42);   /* 原型 :53，色相回暖 + 透明度回升 */

/* tokens.css:48 */
- --frost-blur: 3px;
+ --frost-blur: 2.5px;           /* 原型 :54，"磨砂只柔化细节，结构要留得住" */

/* tokens.css:127 */
- --paper: #ffffff;
+ --paper: #fffdf9;              /* 原型 :140；规范 §4 要求暖米，"白色只给受光边" */

/* tokens.css:130 */
- --shadow-paper: 0 1px 3px rgba(62, 52, 36, 0.08), 0 10px 20px -12px rgba(62, 52, 36, 0.22);
+ --shadow-paper: 0 2px 5px rgba(84, 66, 40, 0.12), 0 12px 22px -12px rgba(84, 66, 40, 0.38);

/* tokens.css:131 */
- --shadow-paper-lift: 0 2px 6px rgba(62, 52, 36, 0.09), 0 18px 32px -14px rgba(62, 52, 36, 0.28);
+ --shadow-paper-lift: 0 3px 6px rgba(84, 66, 40, 0.10), 0 22px 36px -16px rgba(84, 66, 40, 0.42);
```

**验收**：
1. 收藏夹卡的磨砂前袋能**看出**里面是纸（明度差恢复）。
2. `.sheetBody` 与 `--cream-1` 画布之间有可见的层次。
3. 耳签与纸的接缝线在 1440 与 390 下都看得见。
4. 全站回归：首页 / 作品库 / 详情 / 收藏夹 / 基准详情 / 管理收件箱 六页截图前后对比。

**风险**：`--paper` 影响面大，**必须整站回归**，不能只抽查。

### 7.2 【P0 · 1 天】两个规范违反项

**（a）收藏书签图标**（规范 §6，0.5 天）

现状：全站 25 处内联 `<svg>` 无一处是书签。新建 `web/src/components/ui/icon.tsx` 集中图标（同时解决 3.5 的描边混用）：

```tsx
// web/src/components/ui/icon.tsx
const PATHS = {
  bookmark: 'M6 3h12a1 1 0 0 1 1 1v17l-7-4.5L5 21V4a1 1 0 0 1 1-1z',
  // ...从 style-showcase/js/00-util.js 的 ICONS 迁移
} as const;

export function Icon({ name, size = 16, strokeWidth = 1.5, ...rest }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none"
         stroke="currentColor" strokeWidth={strokeWidth}
         strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...rest}>
      <path d={PATHS[name]} />
    </svg>
  );
}
```

**统一描边宽度为 1.5**（当前 11 种：1 / 1.2 / 1.3 / 1.4 / 1.5 / 1.6 / 1.7 / 1.75 / 1.8 / 1.9 / 2.2）。**注意**：`folder-shape.tsx:254/262/270` 的 5 / 3 / 1.5 是文件夹轮廓三笔，属于几何不是图标，**不要改**。

收藏按钮：未收藏 = 空心书签；已收藏 = 实心 + `--signal` 青绿。**已收藏态必须有 `aria-pressed`**。回形针形态与夹住动效见 **附录 D · M-05**。

**（b）素封面**（方案 E，0.5 天）

按 4.5 的代码替换 `demo-card.tsx:37-58` 的 placeholder 分支。**没有 `no` 字段时**退化为「首字 + 分类色带」，仍然远好于空白。

**验收**：把首件作品（`demo-837b5c54`，`coverUrl` 为空）放进作品库，卡片不再是空白 + 小图标。

### 7.3 【P1 · 2 天】附页配方收敛为单一原语

**新建** `web/src/components/archive-sheet.tsx`（附页样式统一收敛进 `web/src/styles/folder.css` 的 `.pp-filed`）：

```css
/* archive.module.css —— 全站唯一一份附页配方 */
.archSheet { position: relative; margin-top: 36px; padding-top: 27px; }
.archSheet:first-child { margin-top: 0; }

.archEar {
  position: absolute; left: 0; top: 0; z-index: 1;
  display: inline-flex; align-items: center;
  height: 28px; padding: 0 13px; margin: 0;
  border: 1px solid var(--pp-line); border-bottom: 0;
  border-radius: 11px 11px 0 0;
  background: linear-gradient(180deg, var(--pp-hi) 0%, var(--pp-face) 100%);
  box-shadow: inset 1px 1px 0 var(--pp-edge);
  font-family: var(--font-mono);
  font-size: var(--fs-micro);        /* 统一：不再有 --fs-micro / --fs-caption 分叉 */
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.08em;
  color: var(--ink-3);
  white-space: nowrap;
}

.archBody {
  padding: var(--sp-4) 20px;
  border: 1px solid var(--pp-line);
  border-radius: 0 var(--r-lg) var(--r-lg) var(--r-lg);
  background: var(--paper);
  box-shadow: var(--shadow-paper);
}
```

```tsx
// archive.tsx
export function ArchiveSheet({ ear, children, className = '' }) {
  return (
    <section className={styles.archSheet + ' ' + className}>
      <h2 className={styles.archEar}>{ear}</h2>
      <div className={styles.archBody}>{children}</div>
    </section>
  );
}
```

**迁移顺序**（每步可独立合并）：

1. 新建 `archive.module.css` + `archive.tsx`，先让 `BenchmarkDetailPage` 改用它（它已经有 5 个 `Sheet()`，改造最平）。
2. `models-benchmarks` / `detail-pages` / `public-pages` / `workspace-pages` 四份 CSS 删除 `.sheetTabbed` / `.sheetEar` / `.sheetBody`，改 import `archive.module.css`。
3. 7 个已用页面（作者档案、基准详情、版本历史、收藏夹详情、编辑作品、投稿、提案详情）改用 `<ArchiveSheet>`。
4. `AdminAppealsPage.tsx:99` 的 `.sheet`（**无耳签**）换成 `<ArchiveSheet ear="裁决">`，与 `ProposalDetailPage` 对齐。

**同时修**：`page.tsx:5-11` 的 `WIDTH_CLASS` 改用 `--w-*` 令牌（现在 6 个令牌零引用）：

```tsx
const WIDTH_CLASS: Record<PageWidth, string> = {
  auth: 'max-w-[var(--w-auth)]',
  form: 'max-w-[var(--w-form)]',
  narrow: 'max-w-[var(--w-narrow)]',
  default: 'max-w-[var(--w-default)]',
  wide: 'max-w-[var(--w-wide)]',
};
```

**验收**：全站耳签字号一致；`grep -c "sheetEar" web/src` 在四份旧模块中归零；5 档宽度仍与 `routes.ts` 声明一致。

### 7.4 【P1 · 1.5 天】首页：台灯 + 窄屏入口 + 封面模糊降层

**改动文件**：`web/src/styles/home-stack.css`、`web/src/routes/HomePage.tsx`、`web/src/features/demo/HomeArchiveHero.tsx`、`web/src/features/demo/demo-card.tsx`

1. **氛围光幕 → 台灯**：按 4.8 的 CSS 替换。背景回到近白。
2. **封面模糊层 8 层 `blur(68px)` → 3 层 `blur(48px)`**：性能 + 可读性双赢。
3. **窄屏可见入口**：`demo-card.tsx:76` 的 `.pp-folder-card__callout` 在窄屏被隐藏——**必须露出**。触摸用户需要可见的可点信号。
4. **前盖第 3/4 行止血**（后端契约未补前）：第 3 行改「分类 · 日期」，第 4 行 chip 补齐为「分类域 + `matchedIn` 命中标记」。
5. **停掉 6s 自动轮播**：改手动翻页 + 进度线。档案室不该自己动。

**验收**：首页背景在 1440 与 390 下都接近 `#FDFDFB`；窄屏卡片有可见的「查看」入口；Lighthouse 首页 CLS / LCP 不劣化。

### 7.5 【P1 · 2 天】抽出过场（View Transitions）

按 4.1 的代码实现。**改动文件**：`demo-card.tsx`、`DemoDetailPage.tsx`、`styles/base.css`

**动效规格**：**附录 D · M-02 翻开**；首页→作品库的延伸见 **M-03 摊开**（性能 C 级，需实测）。。

**验收**：
1. 点击作品卡，封面与题名连续形变到详情页（Chrome）。
2. 不支持的浏览器自动降级为硬切，无报错。
3. `prefers-reduced-motion: reduce` 下无动画。
4. 同一时刻 `view-transition-name` 全站唯一（列表 20 张卡 = 20 个唯一名，slug 命名空间保证不冲突）。

### 7.6 【P2 · 3 天】详情三段式 + 宽度修正

**改动文件**：`web/src/app/routes.ts`、`web/src/routes/DemoDetailPage.tsx`、`web/src/features/demo/detail-sections.tsx`、`web/src/routes/detail-pages.module.css`

1. `routes.ts:110` `width: 'wide'` → `'default'`（对齐 IA §5.1）。
2. 运行台局部破格：`margin-inline: calc(50% - 50vw)` + `max-width` 兜底。
3. **「宽屏展开」真的展开**（当前名不副实），或删除。
4. 耳签去重：封面页 = `NO.` + 分类；运行台 = 「运行台 · slug」。
5. 评分/收藏从右栏移回内容区下方。
6. 作者「（未知者）」兜底：`author?.displayName ?? '匿名作者'`。
7. 补 404 的 `NO.404` 为耳签形状（现在用衬线体且非耳签形状）。

**验收**：详情页在 1440 下正文宽度 896，运行台可展开到视口宽；窄屏评分在运行台下方而非页面最底部。

### 7.7 【P2 · 2.5 天】作品库：大窗降级 + 索引卡视图

**改动文件**：`web/src/routes/DemosPage.tsx`、`DemosPage.module.css`、`features/demo/DemosFeaturedShowcase.tsx`

1. 大窗高度固定 `280px`（桌面）/ `200px`（窄屏），内容改 21:9 封面 + 左下角题名与编号。
2. 停自动轮播；耳签窄屏截断（「精选轮播 · SPOTLI…」）改用 `DD.fitTabs` 式宽度自适应或允许换行——**截断是最差解**。
3. 「为你推荐」卡带从普通圆角矩形改成文件夹语言（现在它和下面的文件夹卡不是一套）。
4. 索引卡视图（方案 C）：顶栏加视图切换器（架上 / 索引卡 / 目录）。**依赖 6.3 的字段补齐**；字段未补时只显示题名 + 分类，价值减半，建议等接口。

**验收**：1440×900 下首屏能看到完整的第一行卡片；390×844 下大窗不超过 25% 可视高度；耳签无截断。

### 7.8 【P2 · 1 天】排行榜：删掉领奖台

**改动文件**：`web/src/routes/RankingsPage.tsx`、`RankingsPage.module.css`

全页统一素列表：名次列 + 前三名展示字体（衬线、大一号）+ 青绿短线 + 统一行高与底边。**这是删除，不是打磨。**

**同时**：基准排行榜（`BenchmarkLeaderboardsPage`）的 `.boardTrack` / `.boardFill` 进度条改素列表——进度条在承诺"可跨榜比较"，而产品明确拒绝这件事。

**验收**：排行榜页面内只有一套视觉语言；两张排行榜页的口径一致。

### 7.9 【P3 · 3 天】模型 / 基准换装

**改动文件**：`ModelsPage.tsx`、`ModelPage.tsx`、`BenchmarksPage.tsx`、`BenchmarkSourcesPage.tsx`、`BenchmarkOverviewPage.tsx`、`BenchmarkLeaderboardsPage.tsx`、`models-benchmarks.module.css`、`benchmarks-pages.module.css`

按 5.5 的表格逐页包进 `<ArchiveSheet>`。**配方已经写好了（`models-benchmarks.module.css:34-77`），只是没人用。**

同时修：

1. `ModelPage.tsx:178`、`:232` 两张表加 `overflow-x-auto` + `min-w-[32rem]`（违反 IA §5.5）。
2. `.specTable`（`models-benchmarks.module.css:388`）数值列加 `--font-mono`（现在只有 `tabular-nums`，与基准表两套字形）。
3. `ModelPage.tsx:273-283` 删本地 `statusLabel`，改用 `MODEL_STATUS_LABEL`（`profile-completeness.ts:27-32`），并以徽章呈现（现在状态只拼进描述串）。
4. `BenchmarkDetailPage` 三处 `source.categories.join(' · ')` 改用 `categoryLabel`。
5. `BenchmarkLeaderboardsPage` 榜卡 `href` 指向各自原榜；预览区去掉 `aria-hidden`。
6. 基准总览组头居中 / 子表头左对齐的错位。

**验收**：模型/基准 7 页都有纸页容器与耳签；390px 下无横向溢出；状态文案全站一致。

### 7.10 【P3 · 2 天】控件库修正

**改动文件**：`components/ui/*.module.css`、`components/ui/registry.tsx`、`rating.module.css`

1. **圆角分工恢复**：默认按钮 / 分页 / 文件按钮 / Menu 触发器从 `--r-pill` 改为各自的语义圆角（操作 `--r-md`、容器 `--r-lg`、标签 `--r-pill`）。
2. **焦点环与选中色分离**：`:focus-visible` 用 `--signal` 描边 + `outline-offset`；`.active` 用底色 + 左侧青绿短线。**两者必须视觉可区分**。
3. **禁用态统一**：全部用 `--ink-4` + `--cream-2` 底，去掉 `opacity` 那套。
4. **评分色走令牌**：`rating.module.css` 的 `#c9811a` / `#b87314` 改 `--rating` / `--rating-strong`。
5. `Icon` 组件统一描边 1.5（见 7.2）。

**验收**：键盘 Tab 遍历全站，焦点位置与选中项永远可区分；禁用态在所有控件上一致。

### 7.11 【P4 · 3 天】个人区 / 管理区 / 系统页

1. **未读数进导航**：`navigation.ts:91` 的 `meNav` 填 `badge`（能力已存在，成本极低）。
2. **权限统一到 `me.permissions`**：`AdminModelsPage.tsx:150` 去掉 `me.role`。
3. **「治理」空分组**：隐藏空组，或补真实页面。
4. **裁决入口统一**：`AdminAppealsPage.tsx:99` 改 `<ArchiveSheet ear="裁决">`。
5. **假交互清理**：`ProposalDetailPage.tsx:211` 的 `<span>` 改禁用 `<Button>`。
6. **系统页入语言**：403 / 404 / 500 改用 `<ArchiveSheet>`；**删掉 500 的 `dark:` 变体**（违反 IA §7）；404 的 `NO.404` 改耳签形状。
7. **设置页**：当前是空壳。要么实现，要么在导航里隐藏——**留一个空壳入口比没有入口更伤**。
8. **收藏夹内页**：等 `Collection.previewCovers` 到位后用真封面替换 `fanTone*` 渐变；色相改由内容决定（现在由 `collection.id` 决定，读者无法建立"色相 = 内容"的关联）。

### 7.12 【P5 · 后端】接口契约

1. `DemoSummary` 增加 `author` / `rating` / `demoType` / `viewCount` / `no` / `descriptionExcerpt`（6.3）。
2. `GET /api/v1/classifications/catalog`（当前 404）。
3. `Collection.previewCovers: string[]`（最多 3 张）。
4. `DemoDetail.author` 非空保证，或前端匿名兜底。

**这批不做，方案 C（索引卡）、方案 D（分类抽屉柜）、耳签 `NO.` 编号都无法真正落地。**

### 7.13 工作量汇总

| 批次 | 内容 | 工作量 | 后端依赖 |
|---|---|---|---|
| P0-1 | 令牌校准 | 0.5 天 | 无 |
| P0-2 | 书签图标 + 素封面 + Icon 组件 | 1 天 | 无 |
| P1-1 | 附页原语收敛 | 2 天 | 无 |
| P1-2 | 首页台灯 + 窄屏入口 + 模糊降层 | 1.5 天 | 无 |
| P1-3 | View Transitions 抽出过场 | 2 天 | 无 |
| P2-1 | 详情三段式 + 宽度 | 3 天 | 无 |
| P2-2 | 作品库大窗降级（+ 索引卡可选） | 2.5 天 | 索引卡需字段 |
| P2-3 | 排行榜素列表 | 1 天 | 无 |
| P3-1 | 模型/基准换装 | 3 天 | 无 |
| P3-2 | 控件库修正 | 2 天 | 无 |
| P4 | 个人/管理/系统页 | 3 天 | 部分 |
| P5 | 接口契约 | 后端估 | — |
| **合计（前端）** | | **约 21.5 天** | |

**如果只做 P0 + P1（约 7 天）**，就能解决：材质失真、风格断裂的最大一块、动效缺失、两个规范违反项。这是投入产出比最高的一段。

---

## 8. 验收标准与回归清单

### 8.1 视觉回归：每批必须截图对比的页面

令牌改动（7.1）影响面最大，**必须整站回归，不能抽查**。建议的最小回归集：

| 页面 | 关注点 | 批次 |
|---|---|---|
| 首页（1440 / 390） | 背景是否回到近白；叠堆封面层次；前盖信息行；窄屏入口 | 7.1 / 7.4 / 7.5 |
| 作品库（1440 / 390） | 首屏预算；耳签 `NO.`；素封面；轮播耳签截断 | 7.1 / 7.2 / 7.7 |
| 探索（1440 / 390） | 耳签是否还写「作品」 | 7.2 |
| 详情（1440 / 390） | 宽度 896；耳签去重；评分位置；运行台破格 | 7.1 / 7.6 |
| 排行榜（1440 / 390） | 是否只剩一套语言 | 7.8 |
| 收藏夹（1440 / 390） | 磨砂前袋能否看出内页纸 | 7.1 |
| 基准详情（1440 / 390） | 耳签附页；字号是否与全站统一 | 7.1 / 7.3 |
| 模型目录 / 模型详情 / 基准总览（1440 / 390） | 纸页容器与耳签；窄屏横向溢出 | 7.9 |
| 管理收件箱 / 审核（1440 / 390） | 计数卡；裁决区按钮换行 | 7.1 / 7.11 |
| 404 / 403 / 500（1440 / 390） | 是否进入设计语言；`dark:` 是否删除 | 7.11 |

### 8.2 多断点矩阵

当前只验证了 **1440×900** 与 **390×844**。建议补齐：

| 断点 | 状态 | 重点 |
|---|---|---|
| 1920×1080 | **未验证** | 超宽屏下 `wide`(1152) 的留白；运行台破格是否失控 |
| 1440×900 | 已验证 | — |
| 1024×768 | **未验证** | 三列网格 → 两列的转折；大窗轮播高度 |
| 768×1024 | **未验证** | 平板竖屏；管理区侧栏折叠 |
| 390×844 | 已验证 | — |
| 360×740 | **未验证** | 更窄屏的耳签截断；chip 换行 |

**并新增 `@media (max-width: 390px)` 断点**，专门处理耳签截断与留白回收（作者档案页 104px 徽章留白在窄屏未回收）。

### 8.3 可访问性验收

| 项 | 现状 | 目标 |
|---|---|---|
| 焦点环 vs 选中色 | **同色同粗，无法区分** | 必须视觉可区分（7.10） |
| 书签按钮状态 | 无图标，状态不明 | `aria-pressed` + 实心/空心 |
| 基准排行榜预览区 | `aria-hidden`，分数对读屏不可见 | 去掉 `aria-hidden`，补可访问名 |
| 窄屏耳签 | 只监听 `pointerenter` | **必须补 `focus` 监听**（键盘用户看不到耳签展开） |
| 路由切换后 h1 焦点 | outline 被抹掉 | 保持可见焦点或改用 `aria-live` 播报 |
| `prefers-reduced-motion` | `web/` 32 个 CSS 文件中**仅 10 个**有降级 | 按 **附录 D · D.6 降级总则** 补齐 |
| 色彩对比 | **未审计** | 纸白 `#fffdf9` 上的 `--ink-4` 需实测对比度（`--ink-4` 在暖米底上可能低于 4.5:1） |

### 8.4 性能红线

来自原型分析、需在 `web/` 侧同样执行（完整版见 **附录 D · D.5 三条红线**）：

1. **`backdrop-filter` 只用于静止 2D 卡**。首页 3D 叠堆里禁止 `backdrop-filter`（合成层爆炸）。
2. **`pointermove` 内禁止 `getBoundingClientRect()`**。必须缓存 rect，只在 `resize` / `scroll` 时重算。
3. **首页封面模糊层**：8 层 `blur(68px)` → 3 层 `blur(48px)`（7.4）。这是首页最大的合成开销。
4. **View Transitions 只对封面与题名做共享元素**，不要给整张卡加 `view-transition-name`（会让浏览器对整个子树做快照）。

### 8.5 每批的合并门禁

| 批次 | 门禁 |
|---|---|
| 7.1 令牌 | 10 页截图对比；`git diff` 只动 `tokens.css` |
| 7.2 图标 + 素封面 | 25 处内联 `<svg>` 归零（`folder-shape.tsx` 的轮廓三笔除外）；首件作品不再是空白卡 |
| 7.3 原语 | `grep -c "sheetEar|sheetTabbed|sheetBody" web/src/routes/*.module.css` 归零；耳签字号全站一致 |
| 7.4 首页 | 背景接近 `#FDFDFB`；Lighthouse LCP / CLS 不劣化 |
| 7.5 过场 | Chrome 形变正常；Firefox 无报错；`reduce` 下无动画 |
| 7.6 详情 | 正文宽 896；运行台可破格；窄屏评分不在页面最底部 |
| 7.7 作品库 | 1440 下首屏见完整第一行卡片；390 下大窗 ≤25% 可视高；耳签无截断 |
| 7.8 排行榜 | 页面内只有一套语言 |
| 7.9 模型/基准 | 7 页都有纸页容器与耳签；390 下无横向溢出 |
| 7.10 控件库 | 键盘遍历全站，焦点与选中永远可区分 |
| 7.11 个人/管理 | 未读数进导航；权限只读 `me.permissions`；无空导航组 |

---

## 9. 风险与未决问题

### 9.1 风险

| 风险 | 影响 | 缓解 |
|---|---|---|
| `--paper` 从 `#ffffff` 改 `#fffdf9` 影响面大 | 19 页同步变化，可能暴露之前被纯白掩盖的对比度问题 | 整站回归；`--ink-4` 在暖米底上补测对比度 |
| View Transitions 浏览器支持 | Chrome 111+ / Safari 18+ / Firefox 144+ | 渐进增强，不支持时天然降级为硬切 |
| 索引卡视图依赖后端字段 | 字段未补时价值减半 | 先做后端，或推迟到 P5 之后 |
| 分类抽屉柜依赖 404 接口 | 不补接口则无法做 | 后端补 `catalog`，否则改做纯前端筛选器 |
| `web/` 未移植原型的 `check-stack.mjs` 几何自检 | 3D 叠堆几何回归无自动化保障 | 移植 `style-showcase/tools/check-stack.mjs` |
| Dev Room 静态 import 进生产包 | 生产包体积 | `router.tsx:3-4` 改 `lazy()`；是否处理取决于是否接受 tree-shaking 缺口 |

### 9.2 需要你决定的事

1. **后端契约是否可改**（6.3 / 7.12）。这决定方案 C（索引卡）、方案 D（分类抽屉柜）、耳签 `NO.` 编号能否真正落地。**如果不能改，我需要把第 4 章的方案 C/D 改写成不依赖新字段的版本。**
2. **设置页**：当前是空壳。实现、还是在导航里隐藏？
3. **「治理」导航组**：生产恒空。隐藏空组，还是补真实页面？
4. **自动轮播**：我建议全站停掉（档案室不该自己动）。如果产品上必须保留，需要至少把 6s 拉长到 12s 并在悬停/聚焦时暂停。
5. **P3 触觉层（骑缝章 / 铅笔批注 / 穿孔标签）**：这是纯氛围层，需要引入手写字体（`fonts.css` 已 662 行）。是否值得，取决于你对"档案室感"的投入意愿。**我建议等 P0/P1 全部落地后再评估。**

---

## 10. 加花清单：材质、动作与丰富度

前九章讲的是「把做错的改对」。这一章讲「把做对的做得更好」——在现有实现上追加视觉与动效层次。

### 10.0 两条前提

**前提一：先做 7.1 的令牌校准。** 现在纸是纯白、线色转灰、投影削了 45%。在这个基础上加动效和细节，只会让塑料感更明显。**材质加花必须在校准之后。**

**前提二：每个动效必须携带信息。** 动效要么说明状态变了、要么说明位置关系、要么说明可点击。**纯装饰的动效全站不超过 2 处。** 档案室的美感来自克制，不是来自热闹。

### 10.1 一致性：把「文件夹」从造型升级为动作语言

现在文件夹只是一个静态形状。隐喻的完整动词集是 **归档 / 抽出 / 翻开 / 翻页 / 夹住 / 贴签 / 盖章 / 检索**。建议定一份动作词典——每个动作有固定的视觉签名，全站复用同一套，**不允许页面自己发明**。

完整规格见 **附录 D「动效词典」**（M-01 至 M-12）。摘要：

| 编号 | 动作 | 触发 | 视觉签名 | 复用位置 |
|---|---|---|---|---|
| M-01 | 抽出 | 悬停卡片 | 内页上滑 12px，耳签翘起 8°，投影变长 | 作品卡 / 收藏夹 / 排行榜 |
| M-02 | 翻开 | 点击进详情 | 前袋下翻，内页露出（View Transitions） | 卡片 → 详情 |
| M-03 | 摊开 | 首页 → 作品库 | 3D 叠堆展平成网格 | 路由切换 |
| M-04 | 归档 | 筛选 / 翻页 | 旧卡下沉淡出，新卡自下升起，30ms 错峰 | 列表更新 |
| M-05 | 夹住 | 收藏 | 回形针落下夹住右上角 | 收藏按钮 |
| M-06 | 贴签 | 筛选生效 | 耳签宽度弹簧变化 | 所有耳签 |
| M-07 | 盖章 | 状态变更 | 骑缝章落下 + 轻微旋转 | 审核状态 |
| M-08 | 检索 | 打开分类 | 抽屉拉开 | 探索页 |
| M-09 | 翻页 | 收藏夹悬停 / 版本历史 | 内页扇形散开 | 收藏夹 / 详情 |
| M-10 | 取档 | 加载中 | 空文件夹描边 + 耳签滑入 | 全站加载态 |
| M-11 | 空夹 | 空态 | 打开的空文件夹 + 铅笔手写提示 | 全站空态 |
| M-12 | 归位 | 滚动 / 离场 | 桌面网格视差；卡片滑回架上 | 首页 / 作品库 |

### 10.2 三段叙事要统一

| 页面 | 隐喻状态 | 切换动作 |
|---|---|---|
| 首页 | **架上**（一摞） | — |
| 作品库 | **摊开**（铺在桌上） | M-03 摊开 |
| 详情 | **翻开**（单件打开） | M-02 翻开 |
| 收藏夹 | **装袋**（多件入袋） | M-09 翻页 |

现在这四页的文件夹造型是同一套，但**切换方式毫无关系**——都是硬切。补上「摊开」和「翻开」，一致性从"造型一致"升级到"体验一致"。

**详情页真的「翻开」**：现在详情是「横幅 + iframe + 右栏」，不像打开的档案夹。改成**对开两页**——左页 = 编目页（耳签 / 题名 / `NO.` / 作者 / 状态章 / 模型声明），右页 = 运行台。真实档案夹摊开就是这样：左边封面内侧与口袋，右边文件。窄屏退化为上下两页。

**耳签升级为全局导航锚点**：现在耳签只写分类名。改成承载面包屑——「作品库 · 技法 · 3D建模 · `NO.0412`」，每段可点。耳签从装饰变成 IA，**零新增组件**。

### 10.3 材质加花

| 手法 | 实现 | 效果 |
|---|---|---|
| **纸纤维** | `--paper` 上叠一层 SVG `feTurbulence` 噪点，2–3% 不透明度 | 纸读起来是纸，不是一块浅色 |
| **PP 彩虹折射** | 前袋叠 `conic-gradient` 4–6% + `mix-blend-mode: screen`，角度随指针缓慢偏移 | 真 PP 袋有微弱虹彩，最"惊艳"的一笔 |
| **PP 厚度** | 前袋上沿 2px 内侧高光，比袋体亮一档 | 磨砂有了厚度，不只是半透明 |
| **双层阴影** | 接触阴影 `0 1px 2px` + 投影 `0 18px 32px -14px`，方向与台灯一致 | 比现在单一 `--shadow-paper` 物理得多 |

**PP 折射的坑**：`conic-gradient` + `mix-blend-mode` + `backdrop-filter` 三者叠加是合成层陷阱。折射层单独一个伪元素，且**不在 3D 叠堆里用**（见 8.4 性能红线）。

### 10.4 色彩：分类色带系统（零新增色板）

`workspace-me.module.css` 已有 `fanTone0/1/2` 三个色相——**青绿 `rgba(31,138,131)` / 赭 `rgba(209,108,66)` / 靛 `rgba(88,114,152)`**，但现在按 `collection.id` 随机分配（`CollectionsPage.tsx:158-160`），读者建立不了"色相 = 内容"的关联。

提升为**全站分类色系统**：

| 分类域 | 色相 | 落点 |
|---|---|---|
| 题材 genre | 青绿 | 耳签左侧 3px 竖条 / 素封面色带 / 收藏夹内页色带 / 筛选 chip 圆点 / 详情编号水印 |
| 技法 technique | 赭 | 同上 |
| 主题 subject | 靛 | 同上 |
| 类型 type | 灰（`--ink-4`） | 同上 |

**零新增色板的加花**，且像图书馆书脊标签一样有功能。

### 10.5 排版：编号的仪式感

- `NO.0412` 用等宽 + `letter-spacing: 0.08em` + `tabular-nums`，作为贯穿全站的识别符号
- 详情页背景一个巨大的 `0412` 衬线水印，4% 不透明度，`clamp(120px, 18vw, 280px)`——像盖上去的登录号
- 题名衬线 + `letter-spacing: 0.02em`

### 10.6 触觉物：回形针、印章、铅笔

| 物件 | 用途 | 现状 | 优先级 |
|---|---|---|---|
| **回形针** | 收藏：未收藏 = 空心；已收藏 = 夹住 + 露内页一角 + 青绿 | **完全缺失**，规范 §6 要求 | **P0** |
| **骑缝章** | 审核状态：圆形 + 衬线 + `rotate(-8deg)` + 墨迹噪点 mask | 现在是胶囊徽章 | P3 |
| **铅笔批注** | 驳回理由：手写体 + 铅笔灰 + 轻微倾斜 | 现在是正文字体 | P3 |

回形针是**规范违反项 + 加花**二合一，优先做（已含在 7.2 批次）。

### 10.7 动效：十个动作

精确规格（时长 / 曲线 / 关键帧 / 降级 / 实现要点）见 **附录 D**。要点：

- **M-01 抽出**不是整体抬起，是「内页被抽出一半」：前袋不动，封面向上滑 12px，耳签 `rotateX(8deg)` 翘起，投影随内页位置变化。`folder.css:284-286` 已经在用 `--dur-enter` + `--ease-spring`，**基础已具备**，只需补内页位移与耳签翘起。
- **M-02 翻开**用 View Transitions，**只给封面和题名命名**，不要给整张卡加 `view-transition-name`（浏览器会对整个子树做快照）。
- **M-04 归档**的 30ms 错峰上限为 8 张卡（超过 240ms 的入场延迟会让读者觉得卡顿）。
- **M-06 贴签**：窄屏耳签必须用宽度自适应或换行——**截断是最差解**（实测有「精选轮播 · SPOTLI…」）。
- **M-10 取档**把骨架屏换成「空文件夹描边 + 耳签滑入」。骨架屏是通用语言，描边是档案室语言。

### 10.8 丰富度：让每个页面有自己的物件

这是最能拉开差距的部分——**每个页面用一个专属物件承载它的功能**，而不是都套同一个容器。

| 页面 | 物件 | 形态 | 依赖 |
|---|---|---|---|
| 首页 | **桌面物件入口** | 桌上摆着放大镜（搜索）、印章（投稿）、回形针（收藏夹）、铅笔（编辑），可点有微动效 | 无 |
| 探索 | **档案柜抽屉** | 一排抽屉，耳签是分类域，拉开露出标签卡 | `catalog` 接口（当前 404） |
| 详情 | **对开档案夹** | 左编目页 + 右运行台 | 无 |
| 排行榜 | **陈列柜** | 素列表 + 名牌（name plate），不是领奖台 | 无 |
| 模型页 | **标本卡** | 标本名 / 采集地（vendor）/ 采集时间（release）/ 标本号（slug）/ 参数表，像腊叶标本台纸 | 无 |
| 浏览历史 | **借阅卡** | 每行是盖章日期 + 题名，像书后的借阅记录卡 | 无 |
| 通知 | **便签** | 未读 = 微微翘起 + 投影 + 轻微旋转；已读 = 压平 | 无 |
| 收藏夹 | **档案袋** | 已有「一夹多页」，补上真封面即可 | `Collection.previewCovers` |
| 作品库 | **三视图** | 架上 / 索引卡 / 目录（索引卡 = 图书馆目录柜，密度 3 倍） | `no`/`author`/`rating` |

**桌面物件入口**是最推荐的一个——它同时解决首页「入口不明确」和「加花」两件事，且放大镜 / 印章 / 回形针本身就在档案室语境里，不违和。

### 10.9 落地顺序

| 步 | 内容 | 工作量 | 为什么这个顺序 |
|---|---|---|---|
| **0** | 令牌校准（7.1） | 0.5 天 | 否则所有加花建在冷白上 |
| **1** | 动作词典定稿（附录 D） | 0.5 天 | 一次性把语言定死，避免各页自己发明 |
| **2** | 材质加花（纸纤维 / PP 折射 / 双层阴影 / 分类色带） | 2 天 | 静态先好看，动效才有意义 |
| **3** | 动效加花（M-01 / M-02 / M-04 / M-05 / M-07） | 5 天 | 在正确的材质上做 |
| **4** | 丰富度（桌面物件 / 标本卡 / 借阅卡 / 便签） | 按页挑 | 最吃设计资源，不要一次全上 |

**步 0 + 步 2 约 2.5 天**，让整站从「套了皮的列表页」变成「有材质的档案室」；**步 1 + 步 3 约 5.5 天**补完隐喻闭环。步 4 建议按页面挑。

### 10.10 与既有批次的关系

本章不是新增的第 14 批，而是**给已有批次补「做到什么程度算好」**：

| 既有批次 | 本章补的标准 |
|---|---|
| 7.1 令牌校准 | 纸纤维与双层阴影叠加在令牌之上 |
| 7.2 图标 + 素封面 | 回形针（M-05）与分类色带 |
| 7.4 首页 | 台灯 + 桌面物件入口 + M-12 归位 |
| 7.5 View Transitions | 即 M-02 翻开；M-03 摊开是它的延伸 |
| 7.6 详情三段式 | 升级为对开两页 + 编号水印 |
| 7.7 作品库 | 三视图 + M-04 归档 + M-06 贴签 |
| 7.9 模型/基准 | 标本卡 |
| 7.11 个人/管理 | 借阅卡 + 便签 |

---

## 附录 A：证据索引

### A.1 令牌与材质

| 事实 | 位置 |
|---|---|
| `--paper: #ffffff`（应 `#fffdf9`） | `web/src/styles/tokens.css:127` |
| `--canvas-paper: #faf9f6`（应 `#faf8f4`） | `tokens.css:10` |
| `--surface: #ffffff` | `tokens.css:13` |
| `--pp-line: rgba(146,128,98,.34)`（应 `rgba(146,118,76,.42)`） | `tokens.css:47` |
| `--frost-blur: 3px`（应 `2.5px`） | `tokens.css:48` |
| `--shadow-paper` 削约 45% | `tokens.css:130` |
| `--shadow-paper-lift` 削约 45% | `tokens.css:131` |
| `--pp-hi/face/lo` 偏浅偏冷 | `tokens.css:41-43` |
| `--w-*` 6 个令牌零引用 | `tokens.css:166-171` vs `components/layout/page.tsx:5-11` |
| 原型基准值 | `style-showcase/styles/00-tokens.css:13/53/54/140/143/144` |

### A.2 组件与配方

| 事实 | 位置 |
|---|---|
| 卡片信息行是日期不是作者·评分 | `features/demo/demo-card.tsx:20` |
| 耳签无 `NO.` 编号，兜底字面量「作品」 | `demo-card.tsx:19` |
| 窄屏 callout 被隐藏 | `demo-card.tsx:76` |
| 卡片占位是空白 + 24px 图标 | `demo-card.tsx:37-58` |
| 文件夹轮廓三笔（5 / 3 / 1.5） | `folder-shape.tsx:254/262/270` |
| `FolderShell` 仅 6 处使用 | `DemosFeaturedShowcase` / `demo-card` / `detail-sections` / `FrostedStackFolder` / `CollectionsPage` / `RankingsPage` |
| 附页配方 4 份副本 | `detail-pages:25-70` / `models-benchmarks:34-77` / `public-pages:32-72` / `workspace-pages:38-80` |
| 附页配方实际使用 7 处 | `AuthorPage:114` / `BenchmarkDetailPage:37` / `revision-history:62` / `CollectionDetailPage:207` / `EditDemoPage:214` / `ProposalDetailPage:179` / `SubmitPage:143` |
| 全站 `view-transition` 零命中 | `web/src` 全域 grep |
| 原型 View Transitions 实现 | `style-showcase/js/09-app.js:485-491/566/597-601` + `styles/01-base.css:245-320` |
| 25 处内联 `<svg>` / 17 文件，描边 11 种 | `web/src` 全域 grep |
| 5 处实写 11px | `home-stack.css:226` / `DemosFeaturedShowcase.tsx:162` / `DemosPage.module.css:286` / `HomePage.tsx:403` / `workspace-me.module.css:354` |
| 评分色硬编码 | `components/ui/rating.module.css`（`#c9811a` / `#b87314`） |

### A.3 页面与功能

| 事实 | 位置 |
|---|---|
| 详情宽度 `wide`（IA §5.1 要求 `default`） | `app/routes.ts:110` |
| 模型详情两表缺 `overflow-x-auto` | `routes/ModelPage.tsx:178` / `:232` |
| `.specTable` 缺 `--font-mono` | `models-benchmarks.module.css:388` |
| 状态文案双轨 | `ModelPage.tsx:273-283` vs `profile-completeness.ts:27-32` |
| `categoryLabel` 未在基准详情使用 | `BenchmarkDetailPage`（3 处） |
| 榜卡 href 同一常量 | `BenchmarkLeaderboardsPage.tsx:33,91` |
| 预览区 `aria-hidden` | `BenchmarkLeaderboardsPage.tsx:98` |
| 「通过（执行器未接入）」是 `<span>` | `ProposalDetailPage.tsx:211` |
| 权限读 `me.role` | `AdminModelsPage.tsx:150` |
| 申诉 `.sheet` 无耳签 | `AdminAppealsPage.tsx:99` |
| `meNav` 从不赋值 `badge` | `navigation.ts:91`（能力在 `:34` + `nav-list.tsx:53-55`） |
| 「治理」导航组生产恒空 | `navigation.ts:106` vs `routes.ts` vs `fixtures.tsx:256-317` |
| Dev Room 静态 import | `router.tsx:3-4` |
| 收藏夹内页是渐变色块 | `CollectionsPage.tsx:156-163` + `workspace-me.module.css:170-225` |
| `Collection` 无 `items` / `cover` | `api/gen/model/collection.ts:35-52` |

### A.4 数据事实（本地全栈实测）

| 事实 | 来源 |
|---|---|
| 43 件作品、3 个账号 | PostgreSQL `select count(*) from demos` |
| 模型目录 9842 条 | Go API 同步 |
| `DemoSummary` 仅 7 字段 | `GET /api/v1/demos?pageSize=6` |
| `DemoDetail` 含 author / rating / viewCount / demoType / models / description | `GET /api/v1/demos/{slug}` |
| 首件作品 `coverUrl` 为空 | `demo-837b5c54` |
| `GET /api/v1/classifications/catalog` 返回 **404** | 实测 |
| 详情作者显示「（未知者）」 | `demo-837b5c54` 详情页截图 |

---

## 附录 B：取证产物

| 产物 | 数量 | 说明 |
|---|---|---|
| 真实站点截图 | 42 张 | 21 页 × 1440×900 / 390×844 |
| 原型截图 | 36 张 | `style-showcase` 34 条路由 |
| 概念参考图 | 4 张 | `concept_a_stationery_archive` / `concept_b_white_gallery` / `concept_c_specimen_lab` / `concept_d_folder_material_study` |
| 源码分区审查 | 7 个只读 Agent | 外壳基座 / 首页与公开浏览 / 详情投稿认证 / 模型基准个人管理 / 原型材质 / 原型完成度 / 既有台账 |
| 既有台账核对 | 12 条 P0/P1 抽样 | **在基线快照上全部成立**（现状见头部批次表） |

**登录态页面（`/me/*`、`/admin/*`）未截图**——无账号凭据，且不应改动用户数据库。相关结论证据强度较低，见 6.6。

---

## 附录 C：临时产物与清理

本次审查产生的临时文件都在 `ds-demos-showcase/dist/review-shots/`（`shots.mjs` / `targets-proto.json` / `targets-web.json` / `proto/` / `web/`），该目录已被 `.gitignore:2` 忽略，**未污染 `git status`**。审查结束后可直接删除整个目录，不影响仓库。

本文档（`docs/设计优化方案-磨砂PP档案室.md`）是本次唯一的交付物，是新增文件，未修改任何既有代码或文档。

---

---

## 附录 D：动效词典

**用途**：本文档所有动效的唯一出处。实现时只查这里，不允许页面自行发明时长、曲线或关键帧。新增动效必须先在此登记编号，再写代码。

### D.0 三条规则

1. **动效必须携带信息**——状态变化、位置关系或可点击性。纯装饰动效全站不超过 2 处。
2. **只用令牌**——时长与曲线一律取 `--dur-*` / `--ease-*`，禁止硬编码毫秒值。
3. **必须有降级**——按 D.6 用 `@media (prefers-reduced-motion: reduce)`，不要用 JS 探测（CSS 优先级更高、零运行时成本）。

### D.1 基础令牌

**现状**（`web/src/styles/tokens.css:134-163`，已存在，无需新建）：

| 令牌 | 值 | 词典归属 |
|---|---|---|
| `--dur-instant` | 90ms | 颜色 / 描边微变化 |
| `--dur-fast` | 150ms | 悬停变色、链接下划线 |
| `--dur-base` | 220ms | 淡入淡出、状态切换、离场 |
| `--dur-enter` | 300ms | 元素入场、**M-01 抽出** |
| `--dur-move` | 520ms | 位移、**M-05 夹住 / M-07 盖章** |
| `--dur-open` | 480ms | 面板展开、**M-08 检索** |
| `--ease-out` | `cubic-bezier(0.2, 0, 0, 1)` | 减速收尾 |
| `--ease-enter` | `linear()` 9 点缓出，无过冲 | 入场（**当前零引用**） |
| `--ease-spring` | `linear()` 峰值 **1.035 @62%**，回落 1.02 @73% / 1.004 @85% | 过冲 3.5%，抽出 / 夹住 / 盖章 |
| `--ease-in` | `cubic-bezier(0.4, 0, 1, 1)` | 离场 |

**需要的修正**（4 项）：

1. **新增 `--dur-flip: 560ms`** — 大面积形变（**M-02 翻开 / M-03 摊开**）。现有 `--dur-open`(480ms) 的语义是"面板展开"，不该承担整卡形变。
2. **新增 `--dur-fan: 620ms`** — 扇形散开（**M-09**），把 `workspace-me.module.css:133` 的硬编码 `0.62s` 令牌化。
3. **`--ease-enter` 零引用** — 要么在 M-04 归档的入场用起来，要么从 `tokens.css:141` 删掉。**不要留空转令牌。**
4. **`--dur-open`(480) < `--dur-move`(520) 不是 bug** — 在本词典的归属下合理（面板展开比位移快）。但代码里语义模糊，归属明确后不再歧义。

### D.2 动作总表

| 编号 | 动作 | 触发 | 时长 | 曲线 | 性能 |
|---|---|---|---|---|---|
| M-01 | 抽出 | 悬停 / 聚焦卡片 | `--dur-enter` 300ms | `--ease-spring` | A |
| M-02 | 翻开 | 点击卡片进详情 | `--dur-flip` 560ms | `--ease-spring` | B |
| M-03 | 摊开 | 首页 → 作品库 | `--dur-flip` 560ms | `--ease-out` | C |
| M-04 | 归档 | 筛选 / 翻页 / 搜索更新 | 旧 `--dur-base` / 新 `--dur-enter` | 旧 `--ease-in` / 新 `--ease-enter` | B |
| M-05 | 夹住 | 点击收藏 | `--dur-move` 520ms | `--ease-spring` | A |
| M-06 | 贴签 | 耳签文字变化 | `--dur-base` 220ms | `--ease-spring` | A |
| M-07 | 盖章 | 状态变更 | `--dur-move` 520ms | `--ease-spring` | A |
| M-08 | 检索 | 打开分类抽屉 | `--dur-open` 480ms | `--ease-out` | A |
| M-09 | 翻页 | 收藏夹悬停 / 版本历史 | `--dur-fan` 620ms | `--ease-spring` | B |
| M-10 | 取档 | 加载中 | 描边 900ms 循环 | `linear` | A |
| M-11 | 空夹 | 空态 | 静态（入场 `--dur-enter`） | `--ease-enter` | A |
| M-12 | 归位 | 滚动 / 离场 | 视差 0.6×滚动 / 离场 `--dur-base` | `--ease-in` | B |

性能分级：**A** = 2D transform / opacity / box-shadow，无合成风险；**B** = 多元素同时动画或含 backdrop-filter；**C** = 3D + 多卡快照，需实测。

### D.3 逐条规格

#### M-01 抽出（pull-out）

- **触发**：悬停 / 聚焦作品卡，限 `@media (hover: hover) and (prefers-reduced-motion: no-preference)`
- **签名**：内页上滑 12px；耳签 `rotateX(8deg)` 翘起；投影随内页位置变化。**前袋不动。**
- **时长 / 曲线**：`--dur-enter` + `--ease-spring`
- **降级**：仅保留颜色变化，无位移
- **复用**：作品卡 / 收藏夹卡 / 排行榜行
- **实现要点**：`folder.css:284-286` 已在用 `--dur-enter` + `--ease-spring`，**基础已具备**，只需补内页位移与耳签翘起
- **性能**：A

#### M-02 翻开（open）

- **触发**：点击卡片进入详情
- **签名**：封面与题名从卡片位置连续形变到详情页位置
- **时长 / 曲线**：`--dur-flip` + `--ease-spring`
- **降级**：不支持 View Transitions 的浏览器天然硬切；`reduce` 下无动画
- **复用**：卡片 → 详情（作品 / 收藏夹 / 搜索结果）
- **实现要点**：
  - **只给封面和题名命名**，不要给整张卡加 `view-transition-name`（浏览器会对整个子树做快照）
  - 用 `slug` 做命名空间，保证同一时刻全站唯一
  - 详情页对应部位用同名，浏览器自动配对
  - 列表 20 张卡 = 20 个唯一名，合法；筛选/翻页时同一 slug 不重复
- **性能**：B（浏览器快照，仅过渡期间）

#### M-03 摊开（spread）

- **触发**：首页 → 作品库路由切换
- **签名**：3D 叠堆展平成网格
- **时长 / 曲线**：`--dur-flip` + `--ease-out`，错峰 40ms
- **降级**：硬切
- **复用**：首页 → 作品库
- **实现要点**：需要两页共用同一批卡片数据做 View Transitions。**工程量比 M-02 大，建议 M-02 落地后再做。**
- **性能**：**C**（3D + 多卡快照，风险最高，必须实测 FPS）

#### M-04 归档（file）

- **触发**：筛选 / 翻页 / 搜索结果更新
- **签名**：旧卡下沉淡出，新卡自下升起
- **时长 / 曲线**：旧卡 `--dur-base` + `--ease-in`；新卡 `--dur-enter` + `--ease-enter`，**错峰 30ms，上限 8 张**
- **降级**：仅 opacity，无位移
- **复用**：作品库 / 探索 / 搜索 / 分类 / 我的作品
- **实现要点**：用 `key` 强制重挂载 + CSS animation；**避免对同一元素同时跑 transform 与 backdrop-filter**
- **性能**：B

#### M-05 夹住（clip）

- **触发**：点击收藏
- **签名**：回形针自上方落下，夹住卡片右上角并被卡片上沿裁切
- **时长 / 曲线**：`--dur-move` + `--ease-spring`
- **降级**：无动画，直接切换图标
- **复用**：卡片 / 详情 / 收藏夹
- **实现要点**：SVG 回形针 `rotate(12deg)`，`position: absolute` + 父级 `overflow: hidden` 或 `clip-path`；**必须带 `aria-pressed`**（现在收藏按钮完全没有书签图标，违反规范 §6）
- **性能**：A

#### M-06 贴签（tag）

- **触发**：耳签文字变化（筛选、分类切换、翻页）
- **签名**：耳签宽度弹簧过渡
- **时长 / 曲线**：`--dur-base` + `--ease-spring`
- **降级**：瞬变
- **复用**：全站耳签
- **实现要点**：
  - 用 `max-width` 或 `grid-template-columns: 0fr → 1fr`
  - 窄屏**允许换行，禁止截断**（实测有「精选轮播 · SPOTLI…」）
  - **必须补 `focus` 监听**——现在只有 `pointerenter`，键盘用户看不到耳签展开
- **性能**：A

#### M-07 盖章（stamp）

- **触发**：状态变更（审核通过 / 驳回 / 上架 / 下架）
- **签名**：骑缝章从 `scale(1.6)` + `opacity: 0` 落到 `scale(1)`，带 3° 回弹
- **时长 / 曲线**：`--dur-move` + `--ease-spring`
- **降级**：保留淡入，去掉 scale 与旋转
- **复用**：我的作品 / 审核 / 提案 / 申诉 / 详情
- **实现要点**：墨迹噪点用 `mask-image`；**`role="status"` 播报**；只在状态真正变化时播一次，不在列表重渲染时重放
- **性能**：A

#### M-08 检索（retrieve）

- **触发**：打开分类抽屉
- **签名**：抽屉自上沿拉开
- **时长 / 曲线**：`--dur-open` + `--ease-out`
- **降级**：淡入
- **复用**：探索页 / 筛选面板
- **实现要点**：用 `grid-template-rows: 0fr → 1fr` 而非 `height`（避免布局抖动）；抽屉内标签卡错峰 20ms
- **性能**：A

#### M-09 翻页（flip）

- **触发**：收藏夹卡悬停 / 版本历史切换
- **签名**：内页扇形散开抬起
- **时长 / 曲线**：`--dur-fan` + `--ease-spring`（现为 `workspace-me.module.css:133` 的硬编码 `0.62s`）
- **降级**：无动画
- **复用**：收藏夹 / 版本历史 / 详情相关作品
- **实现要点**：`transform-origin: 50% 94%`；**阴影必须独立元素**，避免在父容器设 `filter` 截断 `backdrop-filter` 采样（`workspace-me.module.css:229-245` 已正确处理）
- **性能**：B（多张内页同时 transform + backdrop-filter）

#### M-10 取档（fetch）

- **触发**：加载中
- **签名**：空文件夹轮廓描边 + 耳签从左滑入。**替换通用骨架屏。**
- **时长 / 曲线**：描边 900ms `linear` 循环；耳签 `--dur-enter` + `--ease-enter`
- **降级**：静态轮廓，停止循环
- **复用**：全站加载态（替换 `Skeleton` 组件）
- **实现要点**：`stroke-dasharray` + `stroke-dashoffset`；必须 `aria-busy="true"` 并有可见文本或 `sr-only` 说明
- **性能**：A

#### M-11 空夹（empty）

- **触发**：空态
- **签名**：打开的空文件夹 + 铅笔手写提示
- **时长 / 曲线**：静态；首次入场 `--dur-enter` + `--ease-enter`
- **降级**：不适用
- **复用**：全站 `EmptyState`
- **实现要点**：手写体需字体子集（`fonts.css` 已 662 行，成本要评估）；无封面数据时退化为正文字体
- **性能**：A

#### M-12 归位（settle）

- **触发**：滚动 / 离场
- **签名**：桌面网格视差；卡片滑回架上
- **时长 / 曲线**：视差 0.6 × 滚动距离；离场 `--dur-base` + `--ease-in`
- **降级**：完全关闭
- **复用**：首页 / 作品库（其他页关闭）
- **实现要点**：视差只用一个 `transform: translate3d()`；**禁止在 `scroll` / `pointermove` 里调 `getBoundingClientRect()`**，rect 必须缓存并在 `resize` 时重算
- **性能**：B（滚动期间持续合成）

### D.4 现状偏差清单

| 偏差 | 位置 | 修正 |
|---|---|---|
| **硬编码时长 11 处** | `home-stack.css:34/55/56/109/266/267/312`、`folder.css:295`、`DemosPage.module.css:90/117`、`workspace-me.module.css:133/134` | 全部改 `--dur-*` 令牌 |
| **`--ease-enter` 零引用** | `tokens.css:141` | 在 M-04 用起来，或删除 |
| **22 个 CSS 文件无 reduced-motion 降级** | 32 个 CSS 文件中仅 10 个有（`home-stack` / `folder` / `base` / `DemosPage` / `detail-pages` / `RankingsPage` / `workspace-me` / `button` / `rating` / `skeleton`） | 按 D.6 补齐 |
| **耳签只监听 `pointerenter`** | 窄屏耳签 | 补 `focus` 监听（M-06） |
| **`--dur-move` / `--dur-open` 语义未定义** | `tokens.css:138-139` | 按 D.1 明确归属 |

### D.5 三条红线

1. **合成层**：`backdrop-filter` 不进 3D 叠堆；`pointermove` / `scroll` 内禁止 `getBoundingClientRect()`，rect 必须缓存。
2. **View Transitions**：只给封面与题名命名，不给整卡命名。
3. **降级**：每个动效必须有 `prefers-reduced-motion` 分支；位移与形变类降级为 opacity-only 或关闭。

### D.6 降级总则

| 动效类别 | `reduce` 下 |
|---|---|
| 位移 / 形变（M-01 / 02 / 03 / 04 / 09 / 12） | 关闭，或降为纯 opacity |
| 状态反馈（M-05 / 07） | 保留，但去掉 scale 与旋转 |
| 颜色 / 描边 / 阴影（所有） | 保留 |
| 循环动画（M-10 描边） | 停止循环，静态显示 |
| 视差（M-12） | 完全关闭 |

**统一写法**：

```css
@media (hover: hover) and (prefers-reduced-motion: no-preference) {
  /* 完整动效 */
}
@media (prefers-reduced-motion: reduce) {
  /* 只留颜色 / 描边 / 阴影 */
}
```

---

*审阅：MiniMax Code · 文档版本 v2（新增第 10 章「加花清单」与附录 D「动效词典」）· 本轮未改动任何代码*
