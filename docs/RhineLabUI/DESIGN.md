# 档案组件设计规范

本文保留从 RhineLabUI 迁入主站后仍生效的视觉、三维、交互和动效规则。
实现路径以 `web/src/components/ui/archive/` 为准；文档路径、数据结构和部署入口
以主站现行代码为准。

## 归属与效力

- **视觉负责人：[@ShenGE0v0](https://github.com/ShenGE0v0)。** 本目录、`web/src/components/ui/archive/`
  与 `/explore` 的视觉、三维、交互和动效以本文为准，由视觉负责人决定与变更。
- 与根 [`AGENTS.md`](../../AGENTS.md) §「界面求最简，视觉另有其人」的关系：那一条禁止的是
  实现者自行发明视觉语言；本文是视觉负责人已交付的方案，实现者照本文执行即合规，
  不需要每个 PR 重新确认。
- 改本文等于改视觉口径：须视觉负责人确认，并同批同步 Dev Room 登记项与受影响的实现。

## 核心语言

1. **纯无底**：浮层、标题、封面预览、模型票数、轻提示和状态标签不使用卡片
   底色、渐变散雾衬底、边框阴影或 hover/active 背景填充。交互反馈依靠字重、
   色彩、透明度和小幅位姿变化。
2. **暖纸留白**：主背景和雾色使用暖纸体系，当前总览雾色为 `#f3eee8`；
   不提供主题切换。
3. **信息由排版承担**：能删的线框、徽章和容器都删；简单布局优先 CSS，
   复杂样式保留在档案组件的 CSS Modules。
4. **统一微蚀动效**：二维浮层使用
   [`mist-etch-dissolve.ts`](../../web/src/components/ui/archive/mist-etch-dissolve.ts)
   和
   [`EtchMaskDefs.tsx`](../../web/src/components/ui/archive/components/archive-showcase/EtchMaskDefs.tsx)；
   触屏表面使用
   [`mist-dissolve-surface.ts`](../../web/src/components/ui/archive/mist-dissolve-surface.ts)。
   不退回普通透明度淡入淡出、硬切 `display: none` 或通用抽屉滑入。

## 页面形态

`/explore` 保留主站 `AppShell` 顶栏导航、隐藏主站白底页脚（`chrome: 'full'`，由 `AppShell` 以 `h-dvh` 锁定单屏并将 `<main>` 设为 `min-h-0 flex-1 overflow-hidden`），移除旧 `<Page>` 居中白底外壳，内容区以全宽沉浸式暖纸画布（`#f3eee5`）精确占满顶栏下方视口，仅保留语义化 `sr-only` `<h1>` 地标。左下角纵向栈统一承载轻量详情错误提示与多页分页（避免重叠）；右下角以无底排版承担原页脚次级入口，并在粗指针设备上向左避让 `#mobile-dock`。
列表加载与 `./archive` 懒加载期间，wrapper 直接呈现与原版 `ArchiveStartupOverlay` 同源的暖纸加载屏（左上角仅保留 180 px 细线），默认 `skipStartupGate = true`，模型装载与预热完成后即刻无缝进入 3.20 秒总览入场波浪（不额外强行拖留）。空结果与列表失败均内嵌在同一暖纸画布内，只有存在记录时才挂载档案场景。

设计范围只覆盖 `/explore` 内容区的档案界面；主站顶栏、其他页面和全站视觉
不归本目录设计或修改。

组件内部保留以下交互面：

- 总览画布与拖拽/滚轮/方向键导航。
- 档案标题、封面预览和模型票数区域。
- 详情相纸与文本阅读区域。
- 搜索弹窗、轻提示、上下文错误提示。
- 触屏底栏、竖屏详情阅读层与可访问详情入口。

## 动效节奏

| 语义               | 时长 / 行为                          |
| ------------------ | ------------------------------------ |
| Reveal / 回归      | 720 ms；下方微浮、散焦凝结、轻微回正 |
| Switch / Morph     | 520 ms；旧层先散，新层稍后凝结       |
| Hide / 主要退场    | 820 ms；上浮、散焦、微粒消散         |
| 触屏详情返回       | 420 ms                               |
| 竖屏详情阅读层收起 | 380 ms                               |
| 搜索弹窗关闭       | 340 ms                               |
| 模型票数首次展开   | 1.2 s                                |

减弱动效、`document.hidden` 或对应动效键关闭时，显隐必须同步落定，不启动
新的 `requestAnimationFrame` 溶解循环。

加载态验收范围：进入时九列暖纸按「阵列与入场」节奏浮起并在 `animationend` 后移除；显式 `reducedMotion` 或系统 `prefers-reduced-motion: reduce` 时不挂载 `paperEntry` 并跳过波浪与微蚀溶解。系统 reduce 对加载遮罩始终生效（包括显式传 `reducedMotion={false}`）。`document.hidden` 时不挂载入场层，页面隐藏时立即清理并锁存结束；`animationcancel` 或运行期切换为减少动态效果时同样立即清理，切回后不重播。列表与模块加载接力时不重播入场。

退场中的元素立即获得 `pointer-events: none` 和 `inert`，隐藏前把焦点移到仍可见
的目标；完成、取消和 dispose 时清除 `mask-image`、`transform`、`filter`、
`opacity` 等内联残留。

## 三维卡匣

- 主模型：
  [`archive-cassette.glb`](../../web/public/archive/assets/archive-cassette.glb)
- 当前 SHA-256：
  `3709431D763F8BE1B7975DBA1614B690C6AF41D2D121F2C4E6CE326D2973C830`
- 结构：透明侧壁、薄荷框、磨砂玻璃前板、四角紧固件、跨顶纸封条和左右刻度。
- 外包围盒：约 `5.004 × 3.7066 × 0.1033`。
- 材质按语义角色映射，而不是在场景中硬编码 Blender 材质名：

  ```text
  glass / acrylic / shell / frame / card / seal / fastener / engrave
  ```

- `normalizeArchiveScene()` 在运行时做 X 轴归中与 Y 轴落零，不依赖改 GLB
  坐标原点。
- 粘到 glTF UV 的手动画布纹理保持 `flipY = false`；普通玻璃前板卡面纹理按
  当前绘制实现保持既定方向。

## 阵列与入场

- 进入探索页时，九列暖纸从右向左依次浮起，列间错开 40 ms，单列 400 ms，与细线的 720 ms 微蚀显现同步。列表和模块加载接力时不重播。场景就绪后，细线与九列底幕在 820 ms 内消散，底幕从右向左露出阵列，不额外延迟场景启动。

- 渲染池：9 列 × 32 行，用循环索引覆盖任意记录数量。
- 列距：`5.1`；行距：`0.28`。
- 总览入场约 3.20 秒：
  1. `0–0.5 s` 平整停顿。
  2. `0.5 s` 起由右向左扫入单峰波。
  3. `1.35–2.20 s` 琥珀长条光从后左滑向选中格。
  4. 选中格直透达到阈值后完全抬升，约 `3.20 s` 结束。
- 左右切列使用从右侧扫入的可中断波浪；同列前后切档保留当前波浪和抬升。
- 鼠标与触摸共用平面拖动、松手惯性和邻近槽位吸附；方向键与滚轮共用同一
  navigation 状态。

## 布光与材质

- 主聚光灯：`#ffead6`，位置 `(-23, 21, 5)`，强度 `205`，软阴影。
- 天空半球补光：`#fff3e8` / `#b88b68`。
- 右前掠射补光：`#ffead8`。
- 底部矩形光：`#ffba60`，尺寸 `36 × 0.29`，`y = -3.35`，
  `zOffset = 0.12`，强度 `30`。
- 底部光条与选中格、同列竖脊扩散、顶轨透光和邻列受光联动，相关计算集中在
  [`archive-slot-underlight.ts`](../../web/src/components/ui/archive/archive-slot-underlight.ts)
  与
  [`scene-underlight-shaders.ts`](../../web/src/components/ui/archive/scene-underlight-shaders.ts)。
- Windows Chrome ANGLE 下，非常量底数的分数次 `pow()` 必须先做正值保护。
- 总览与详情统一保持磨砂卡匣质感；不再做“进入详情后玻璃由磨砂变透明”的
  解密动画。

## 详情镜头

- 横屏 16:9 详情保持约 `6.556°` 长焦；其他比例锁定进入瞬间的 FOV 并求解距离。
- 总览投影比例约 `0.97 × 1.02`，详情平滑回到 `1.0 × 1.0`。
- 目标构图：
  - 方位角约 28°
  - 仰角约 11°
  - 画面中心 `x = 0.42`
  - 画面中心 `y = 0.47`
  - 高度占比约 0.72
- 相机使用双通道球面弹簧：高向跟随与完整镜头推进分开，避免卡片顶部被裁切。
- 拖拽旋转详情时不重算基线，松手后沿用当前视角。

## 卡面与详情

- 前板卡面是由
  [`scene-card-painting.ts`](../../web/src/components/ui/archive/scene-card-painting.ts)
  绘制的透明画布，文字和留白不改变磨砂玻璃。
- 左上为中文标题、模型名和供应商图标；右上为模切描述贴纸与详情入口。
- 中部是独立 3D 模切相纸，细节绘制集中在
  [`scene-detail-meshes.ts`](../../web/src/components/ui/archive/scene-detail-meshes.ts)
  和 [`detail-card-surface*.ts`](../../web/src/components/ui/archive/detail-card-surface.ts)。
- 相纸有暖象牙白边、哑光纸背和独立接触投影；展示照片在设备像素比允许范围内
  使用高清画布，总览使用受容量限制的缓存版本。
- 桌面和横屏打开详情时，照片与正文共用同一 3D 模切纸卡（`DetailCoverSticker`）的同一区域。外框、纸背和投影
  不动，仅内框在原位置通过 `28×16` GPU 微粒光雾蚀刻融换至暖棉纸详情正文（`drawDetailUnderlayCard`），
  内置滚轮/触屏滚动与荧光黄文字划选复制；中途反向改变开合状态时沿用当前进度。
- 正文包含标题元数据、描述、第一轮提示词、档案 findings 和来源入口。
  无提示词时显示“暂无首轮提示词”，不生成虚拟文本。
- 键盘与读屏无障碍详情由原生 `#detail-access`（[`DetailAccessRegion.tsx`](../../web/src/components/ui/archive/components/archive-showcase/DetailAccessRegion.tsx)）承担，
  聚焦「查看详情」并展开后可读取全文、复制提示词或跳转原作品。竖屏触屏使用专用阅读层 `#mobile-detail-sheet`。

## 模型票数

- 票数面板只在有真实 `modelVotes` 时显示；当前 `/explore` 固定传 `null`。
- 数据最多展示可信榜单的前 6 项，格式为模型名、评分与票数。
- 模型行可以触发阵列重排；没有真实票数时不显示该面板或伪造统计。
- 排序动画支持中断；减弱动效时立即落定。

## 触屏与无障碍

- 布局分为 `desktop`、`phone`、`tablet` 三档。
- 粗指针交互目标不小于 44 px；手机横屏票数行可按避让需要缩短，但不得遮挡
  底栏。
- 竖屏详情使用底部阅读层，正文、来源、复制和返回都有可访问名称。
- 键盘至少保持：
  - 方向键切列/切档
  - Enter 打开详情
  - Escape 关闭弹窗、收起详情或返回总览
  - `/` 打开搜索
  - Tab 在弹窗内循环
- 视觉焦点必须可见；退场元素不可聚焦或点击。

## 数据展示边界

- 作者、模型、简介、评分和下载数只有详情加载成功后展示。
- 未加载详情显示明确中文占位，不用封面或摘要推断作者与模型。
- 非公开、失败或权限不足的详情从 dataset 剔除，不在旧缓存中继续展示。
- 来源协议和封面 URL 必须经过白名单清理。

## 不做的事

- 不恢复上游独立 preview、PWA、Cloudflare/Vercel 或桌面壁纸管线。
- 不在页面中直接导入 Ring UI 或 Three.js。
- 不重新引入旧 2D HUD、音乐解锁、17 类交互音效或旧 360° 查看器。
- 不新增未接线的交互控件；Dev Room 外的控件必须连接回调、路由或 API。
