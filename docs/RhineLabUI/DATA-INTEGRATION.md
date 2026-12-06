# 档案数据接入

本文描述主站 `/explore` 的现行数据链路，以及
`ArchiveShowcase` 的公共输入边界。上游独立预览页、`?data=`、
`window.__DEEPDEMOS_DATA__` 和 `window.rhine` 不是当前页面入口；源码里的可选
调试能力不能让页面绕过主站 API。

本团队只消费既有公开 API，并把响应映射为 `/explore` 前端展示。API 正确性、
OpenAPI 契约与权限由主站对应后端/契约 owner 负责；本文不授权改变数据语义。

## `/explore` 数据流

```text
page URL param
  └─ useExploreData(page)
       ├─ listDemos({ page, pageSize: 50, sort: "latest" }, { credentials: "omit" })
       ├─ selectedSlug = 当前页第一条，或用户选中的记录
       ├─ getDemo(selectedSlug, { credentials: "omit" })
       └─ buildExploreArchiveDataset(summaries, accessibleDetails, origin)
            ├─ records / columns / categories
            └─ ArchiveShowcase records + modelVotes={null}
```

对应源码：

- 页面：[`ExplorePage.tsx`](../../web/src/routes/ExplorePage.tsx)
- 查询与缓存：[`use-explore-data.ts`](../../web/src/features/explore/use-explore-data.ts)
- 字段映射：[`archive-adapter.ts`](../../web/src/features/explore/archive-adapter.ts)

## 列表和详情

### Summary 列表

- 每页固定请求 50 条公开作品，按最新排序。
- 页码来自 URL `?page=N`；非整数或小于 1 时回退到第 1 页。
- 第 1 页不写 `page` 参数，后续页写入正整数。
- 页码变化会生成新的场景 key，使新页数据从明确的场景实例开始。
- Summary 直接提供：
  - `slug`
  - `title`
  - `coverUrl`
  - `createdAt`
  - `classifications`
- Summary 不提供作者、模型详情、简介、评分和下载数。

### 详情懒加载

- 默认只选择当前页第一条记录；用户选择其他记录后，才为该 slug 发起
  `getDemo`。
- 列表和详情都显式使用 `credentials: 'omit'`，不把登录态带入公开页面。
- 详情 key 为：

  ```ts
  ["explore", "public", "demo-detail", slug];
  ```

- `staleTime` 为 5 分钟。已访问 slug 的公开详情复用同一个 TanStack Query
  缓存，不建立第二份手写缓存。
- 以下任一条件不满足时，该 slug 不进入 dataset：
  - `detail.slug === summary.slug`
  - `!isTombstone(detail)`（非 `archived` / `removed` 墓碑态）
  - `detail.demoType.trim().length > 0`（排除非正常无内容态；公开种子作品允许 `publishedAt === null`）
  - `detail.title !== null`
  - 对应 query state 为 `success`
- 当前选中的详情 refetch 失败时，即使 QueryClient 仍保留旧 `data`，该 slug
  也会从 dataset 剔除。切换页面或选择其他作品不能把失败/非公开详情从旧缓存
  回灌。

## Summary → `ArchiveRecordInput`

适配器保持 Summary 的标题、封面、日期和主分类，详情只补齐依赖详情的字段：

| 档案字段                  | 来源 / 规则                                                                           |
| ------------------------- | ------------------------------------------------------------------------------------- |
| `id`                      | Summary `slug`                                                                        |
| `title`                   | Summary `title`，空值回退“未命名作品”                                                 |
| `en`                      | 详情模型的去空名称以 `/` 连接；未加载时“模型信息未加载”；已加载但无模型时“未声明模型” |
| `department` / `category` | 主分类标签                                                                            |
| `date`                    | `createdAt.slice(0, 10)`；不符合 `YYYY-MM-DD` 时保留原值                              |
| `lead`                    | 详情作者显示名，空时用用户名；两者都空时省略署名，未加载时显示“作者信息未加载”        |
| `clearance`               | 固定“公开”                                                                            |
| `abstract`                | 详情简介；空时“暂无作品简介。”；未加载时“作品简介未加载”                              |
| `prompt`                  | 固定 `null`，当前 API 没有此字段                                                      |
| `findings`                | 已加载时为作品类型与浏览次数；未加载时为摘要占位说明                                  |
| `source`                  | 当前页面 origin + `/demos/{encodeURIComponent(slug)}`                                 |
| `cover`                   | Summary `coverUrl`                                                                    |
| `stats.sample`            | 有评分时 `平均分/5 · n=数量`，无评分时“暂无评分”；未加载时不传                        |
| `stats.downloads`         | 详情 `downloadCount`；未加载时不传                                                    |
| `stats.comments`          | 当前适配器不填，保持未知                                                              |

空 `stats` 字段表示“未知”，真实 `0` 仍是有效值。不得把浏览数写成下载数，
也不得把作品评分换算为模型票数。

## 分类

`selectPrimaryClassification()` 按以下顺序选择第一个分类：

1. `genre`
2. `technique`
3. `subject`
4. 原数组第一项

标签 trim 后为空、或没有任何分类时，使用“未分类”。`records` 按 Summary
顺序构建并去重 `slug`；`columns` 与 `categories` 都按首次出现顺序去重，
且每个记录只落一个主分类。

## 公共组件接口

页面从主站控件库导入 wrapper：

```tsx
import { ArchiveShowcase } from "@/components/ui";
import type {
  ArchiveDatasetInput,
  ArchiveRecord,
  ArchiveRecordInput,
} from "@/components/ui/archive-showcase";
```

[`ArchiveShowcaseProps`](../../web/src/components/ui/archive-showcase.tsx)
由上游 Props 派生，并增加主站容器的错误与空状态参数。核心字段如下：

| 类别           | 字段                                                   |
| -------------- | ------------------------------------------------------ |
| 必要数据       | `records`                                              |
| 加载态         | `loading`（列表请求未就绪时由 wrapper 直接展示暖纸终端加载屏，不挂载场景） |
| 布局与分类     | `columns`、`categories`                                |
| 封面与资产解析 | `coverResolver`、`resolveAssetUrl`                     |
| 模型票数       | `modelVotes`；`/explore` 固定传 `null`                 |
| 受控/默认模式  | `mode`、`defaultMode`、`onModeChange`                  |
| 选择           | `selectedId`、`defaultSelectedIndex`、`onSelectRecord` |
| 详情           | `detailOpen`、`onDetailOpenChange`                     |
| 模型排序       | `activeModelSortId`、`onModelSortChange`               |
| 启动与动效     | `skipStartupGate`、`reducedMotion`                     |
| 渲染质量       | `quality`、`superPerformance`                          |
| 回调           | `onReady`、`onError`、`onCopyPrompt`                   |
| 主站扩展       | `containerClassName`、`emptyTitle`、`emptyDescription` |
| 可选调试       | `exposeWindowDebugApi`、`startupPortalTarget`          |

`exposeWindowDebugApi` 默认关闭，不属于 `/explore` 的数据链路。启用后产生的
调试接口只能用于开发诊断，页面仍应从主站 API 获取公开数据。

## 输入字段

[`ArchiveRecordInput`](../../web/src/components/ui/archive/data-types.ts)：

| 字段         | 必填 | 说明                                            |
| ------------ | ---- | ----------------------------------------------- |
| `title`      | 是   | 纯文本标题；空值由归一化层回落                  |
| `id`         | 否   | 稳定标识；缺省时归一化层生成唯一 ID             |
| `en`         | 否   | 生成模型名或“未声明模型”                        |
| `department` | 否   | 来源/部门                                       |
| `category`   | 否   | 主分类和所在列                                  |
| `date`       | 否   | 收录日期                                        |
| `lead`       | 否   | 作者/负责人                                     |
| `clearance`  | 否   | 可见性/类型标签                                 |
| `abstract`   | 否   | 简介                                            |
| `prompt`     | 否   | 首轮提示词；`null` 清除                         |
| `findings`   | 否   | 补充记录                                        |
| `source`     | 否   | 仅允许安全的 `http:` / `https:` 来源            |
| `cover`      | 否   | 同源、安全 data/blob 或 HTTP(S) 封面            |
| `stats`      | 否   | `sample`、`downloads`、`comments`；缺失表示未知 |

归一化后的 [`ArchiveRecord`](../../web/src/components/ui/archive/data-types.ts)
把所有核心文本字段补齐；`prompt` 和 `cover` 仍可缺失，`stats` 也可为空。
详情卡在 `prompt` 缺失时隐藏复制动作并显示“暂无首轮提示词”。

## 模型票数

`modelVotes` 支持 `ModelVoteInput[]`、`{ items: ModelVoteInput[] }` 或 `null`，
但当前 `/explore` 没有可信的模型票数接口，因此固定为 `null`。可选输入字段为
`name`、`votes`、`provider`、`providerLabel`、`works`、`score`、`id`；其中
`name` 与合法非负 `votes` 是必需语义。只有未来提供真实票数数据时才可启用。

## 资源和 URL

- `resolveArchiveAssetUrl()` 默认映射到 `${BASE_URL}/archive/`，归一斜杠、
  去重重复 `archive` 前缀并阻止路径跳出资源根。
- 封面可以由组件 Props 的 `coverResolver` 改写；回调返回 `null` 或非法结果
  时不渲染该封面。
- 来源链接依次经过协议白名单；不接受 `javascript:` 等可执行协议。
- `/explore` 的来源 URL 使用当前 origin，避免把开发主机或部署域名写死。

## 测试边界

- `ExplorePage.test.tsx`：匿名请求、详情懒加载、缓存复用、失败/非公开旧详情
  剔除、分页、场景错误态和导航接线。
- `archive-adapter.test.ts`：目录 URL、分类优先级、Summary/Detail 字段映射。
- `archive-showcase.test.tsx` 与 `archive-showcase-retry.test.tsx`：空态、
  lazy fallback、错误边界和重试。
- 这些测试证明当前接线与输入形态；不证明生产 CDN、跨浏览器 WebGL、
  真实 API 权限矩阵或外部数据长期一致性。
