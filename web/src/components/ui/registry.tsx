import type { ReactNode } from 'react';
import { ArchiveShowcaseDefaultDemo } from './archive-showcase.demo';
import {
  ArchiveBrowserDefaultDemo,
  ArchiveBrowserEmptyDemo,
  ArchiveBrowserFailureDemo,
  ArchiveBrowserInvalidDemo,
} from './archive-browser.demo';
import {
  ButtonActiveDemo,
  ButtonDangerDemo,
  ButtonDefaultDemo,
  ButtonDisabledDemo,
  ButtonGhostDemo,
  ButtonInlineDemo,
  ButtonLoadingDemo,
  ButtonPillDemo,
  ButtonPrimaryDemo,
  ButtonSizeDemo,
} from './button.demo';
import { CheckboxDefaultDemo, CheckboxDisabledDemo } from './checkbox.demo';
import { RatingDefaultDemo, RatingDisabledDemo, RatingEmptyDemo } from './rating.demo';
import { EmptyStateDefaultDemo, EmptyStateWithActionDemo } from './empty-state.demo';
import { ErrorStateDefaultDemo, ErrorStateWithRetryDemo } from './error-state.demo';
import { IconDefaultDemo } from './icon.demo';
import {
  FileInputAcceptDemo,
  FileInputDefaultDemo,
  FileInputDisabledDemo,
  FileInputErrorDemo,
} from './file-input.demo';
import {
  InputDefaultDemo,
  InputDisabledDemo,
  InputErrorDemo,
  InputFullDemo,
  InputPasswordDemo,
} from './input.demo';
import { MenuDefaultDemo, MenuPillDemo } from './menu.demo';
import { NavListHorizontalDemo, NavListVerticalDemo } from './nav-list.demo';
import { PaginationDefaultDemo, PaginationDisabledDemo } from './pagination.demo';
import {
  SelectCompactDemo,
  SelectDefaultDemo,
  SelectDisabledDemo,
  SelectErrorDemo,
  SelectPlaceholderDemo,
} from './select.demo';
import { SkeletonArchiveDemo, SkeletonCardDemo, SkeletonDefaultDemo } from './skeleton.demo';
import { ThemeToggleDemo } from './theme-toggle.demo';
import { TextareaDefaultDemo, TextareaDisabledDemo, TextareaErrorDemo } from './textarea.demo';

export const controlCategories = [
  { id: 'action', name: '操作' },
  { id: 'input', name: '输入' },
  { id: 'selection', name: '选择' },
  { id: 'navigation', name: '导航' },
  { id: 'feedback', name: '反馈' },
  { id: 'display', name: '展示' },
] as const;

/**
 * 展示型控件：只负责渲染，不接受任何交互回调。
 *
 * 它们没有「接线」这个概念——`Skeleton` 不会响应用户，`EmptyState` 的动作是可选的，
 * `Icon` 一律对辅助技术隐藏。门禁 `check-ui-contract.mjs` 对这里列出的控件跳过接线检查。
 * **加进来的代价**是这个控件从此不能承载交互，所以只在真的没有交互时才列。
 */
export const presentationalControls = ['Skeleton', 'EmptyState', 'Icon'] as const;

export type ControlCategoryId = (typeof controlCategories)[number]['id'];

export interface ControlSpec {
  /** 注册名：<控件>/<样式>，同一种控件可以注册多种样式。 */
  id: string;
  /** 对应控件库的导出名。 */
  component: string;
  name: string;
  category: ControlCategoryId;
  description: string;
  Demo: () => ReactNode;
}

export const controls: ControlSpec[] = [
  {
    id: 'archive-browser/default',
    component: 'ArchiveBrowser',
    name: '多档案浏览',
    category: 'display',
    description: '多卡选择、键盘切换、分页、排序和数据更新。',
    Demo: ArchiveBrowserDefaultDemo,
  },
  {
    id: 'archive-browser/empty',
    component: 'ArchiveBrowser',
    name: '空档案列表',
    category: 'display',
    description: '无档案时的展示。',
    Demo: ArchiveBrowserEmptyDemo,
  },
  {
    id: 'archive-browser/model-error',
    component: 'ArchiveBrowser',
    name: '多档案模型失败',
    category: 'display',
    description: '模型不可用时保留档案文字与选择。',
    Demo: ArchiveBrowserFailureDemo,
  },
  {
    id: 'archive-browser/invalid',
    component: 'ArchiveBrowser',
    name: '无效档案输入',
    category: 'display',
    description: '重复或缺失 ID 的错误提示。',
    Demo: ArchiveBrowserInvalidDemo,
  },
  {
    id: 'archive-showcase/default',
    component: 'ArchiveShowcase',
    name: '档案展示',
    category: 'display',
    description: '验证档案纸卡投影和静止帧复用。',
    Demo: ArchiveShowcaseDefaultDemo,
  },
  {
    id: 'button/default',
    component: 'Button',
    name: '默认按钮',
    category: 'action',
    description: '最基础的按钮：纸白实底的圆角矩形，承载普通操作。',
    Demo: ButtonDefaultDemo,
  },
  {
    id: 'button/primary',
    component: 'Button',
    name: '主要按钮',
    category: 'action',
    description: '页面主操作使用：墨黑胶囊。全站只有主操作是胶囊。',
    Demo: ButtonPrimaryDemo,
  },
  {
    id: 'button/danger',
    component: 'Button',
    name: '危险按钮',
    category: 'action',
    description: '删除等不可逆操作使用。',
    Demo: ButtonDangerDemo,
  },
  {
    id: 'button/disabled',
    component: 'Button',
    name: '禁用按钮',
    category: 'action',
    description: '不可用状态：米灰底 + 次级墨字，与其余控件的禁用是同一套。',
    Demo: ButtonDisabledDemo,
  },
  {
    id: 'button/active',
    component: 'Button',
    name: '选中按钮',
    category: 'action',
    description:
      '选中是米灰底 + 左侧青绿短线，不描边。用 Tab 把焦点移上来会另有一圈离边的焦点环：环说键盘在这里，短线说这一项被选中。',
    Demo: ButtonActiveDemo,
  },
  {
    id: 'button/loading',
    component: 'Button',
    name: '加载按钮',
    category: 'action',
    description: '提交进行中：转圈，不可再点。',
    Demo: ButtonLoadingDemo,
  },
  {
    id: 'button/ghost',
    component: 'Button',
    name: '浅底按钮',
    category: 'action',
    description: '放在已经有底色的容器里时用。',
    Demo: ButtonGhostDemo,
  },
  {
    id: 'button/inline',
    component: 'Button',
    name: '行内按钮',
    category: 'action',
    description: '嵌在文字行里的操作，不带边框。',
    Demo: ButtonInlineDemo,
  },
  {
    id: 'button/pill',
    component: 'Button',
    name: '胶囊容器里的按钮',
    category: 'action',
    description: '放进顶栏那种胶囊容器时用：圆角跟随容器。',
    Demo: ButtonPillDemo,
  },
  {
    id: 'button/size',
    component: 'Button',
    name: '按钮尺寸',
    category: 'action',
    description: '小 / 中 / 大三档。',
    Demo: ButtonSizeDemo,
  },
  {
    id: 'input/default',
    component: 'Input',
    name: '默认输入框',
    category: 'input',
    description: '单行文本输入。',
    Demo: InputDefaultDemo,
  },
  {
    id: 'input/full',
    component: 'Input',
    name: '全宽输入框',
    category: 'input',
    description: '填满父容器；表单里默认用这一种，避免按钮与输入框脱节。',
    Demo: InputFullDemo,
  },
  {
    id: 'input/error',
    component: 'Input',
    name: '错误输入框',
    category: 'input',
    description: '校验失败时的错误态。',
    Demo: InputErrorDemo,
  },
  {
    id: 'input/disabled',
    component: 'Input',
    name: '禁用输入框',
    category: 'input',
    description: '不可编辑状态。',
    Demo: InputDisabledDemo,
  },

  {
    id: 'textarea/default',
    component: 'Textarea',
    name: '多行文本输入',
    category: 'input',
    description: '作品简介、审核说明这类可以换行的长文本。',
    Demo: TextareaDefaultDemo,
  },

  {
    id: 'textarea/error',
    component: 'Textarea',
    name: '错误态多行输入',
    category: 'input',
    description: '校验失败时的错误态：红边框 + aria-invalid + 可被读屏关联的提示。',
    Demo: TextareaErrorDemo,
  },

  {
    id: 'textarea/disabled',
    component: 'Textarea',
    name: '禁用的多行输入',
    category: 'input',
    description: '不可编辑状态。',
    Demo: TextareaDisabledDemo,
  },

  {
    id: 'input/password',
    component: 'Input',
    name: '密码输入框',
    category: 'input',
    description: '输入内容不回显，用于密码与验证码以外的口令。',
    Demo: InputPasswordDemo,
  },

  {
    id: 'file-input/default',
    component: 'FileInput',
    name: '文件选择',
    category: 'input',
    description: '选择一个本地文件，选中后显示文件名与大小。',
    Demo: FileInputDefaultDemo,
  },

  {
    id: 'file-input/accept',
    component: 'FileInput',
    name: '限定类型的文件选择',
    category: 'input',
    description: '只允许选指定后缀的文件。',
    Demo: FileInputAcceptDemo,
  },

  {
    id: 'file-input/error',
    component: 'FileInput',
    name: '错误态文件选择',
    category: 'input',
    description: '校验失败时的错误提示。',
    Demo: FileInputErrorDemo,
  },

  {
    id: 'file-input/disabled',
    component: 'FileInput',
    name: '禁用文件选择',
    category: 'input',
    description: '不可选择状态。',
    Demo: FileInputDisabledDemo,
  },

  {
    id: 'select/default',
    component: 'Select',
    name: '下拉选择',
    category: 'selection',
    description: '从固定选项里选一个。',
    Demo: SelectDefaultDemo,
  },

  {
    id: 'select/placeholder',
    component: 'Select',
    name: '带占位的下拉选择',
    category: 'selection',
    description: '尚未选择时显示提示项。',
    Demo: SelectPlaceholderDemo,
  },

  {
    id: 'select/error',
    component: 'Select',
    name: '错误态下拉选择',
    category: 'selection',
    description: '未选择时的错误提示。',
    Demo: SelectErrorDemo,
  },

  {
    id: 'select/compact',
    component: 'Select',
    name: '紧凑下拉选择',
    category: 'selection',
    description: '放进横向工具栏与筛选条时按内容自适应宽度，不挤压相邻标签。',
    Demo: SelectCompactDemo,
  },

  {
    id: 'select/disabled',
    component: 'Select',
    name: '禁用下拉选择',
    category: 'selection',
    description: '不可选择状态。',
    Demo: SelectDisabledDemo,
  },
  {
    id: 'rating/default',
    component: 'Rating',
    name: '五颗星评分',
    category: 'input',
    description: '点星打分，点已选中的那颗表示撤销。',
    Demo: RatingDefaultDemo,
  },
  {
    id: 'rating/empty',
    component: 'Rating',
    name: '你还没评分',
    category: 'input',
    description: '还没打分时的样子。',
    Demo: RatingEmptyDemo,
  },
  {
    id: 'rating/disabled',
    component: 'Rating',
    name: '禁用评分',
    category: 'input',
    description: '提交中不可操作。',
    Demo: RatingDisabledDemo,
  },
  {
    id: 'checkbox/default',
    component: 'Checkbox',
    name: '默认复选框',
    category: 'selection',
    description: '二选一或多选。',
    Demo: CheckboxDefaultDemo,
  },
  {
    id: 'checkbox/disabled',
    component: 'Checkbox',
    name: '禁用复选框',
    category: 'selection',
    description: '不可操作状态。',
    Demo: CheckboxDisabledDemo,
  },
  {
    id: 'theme-toggle/default',
    component: 'ThemeToggle',
    name: '主题切换',
    category: 'action',
    description: '浅色 / 深色模式切换。',
    Demo: ThemeToggleDemo,
  },
  {
    id: 'nav-list/horizontal',
    component: 'NavList',
    name: '横向导航',
    category: 'navigation',
    description: '一级入口与页内 tab；当前项用 aria-current 标出。',
    Demo: NavListHorizontalDemo,
  },
  {
    id: 'nav-list/vertical',
    component: 'NavList',
    name: '纵向导航',
    category: 'navigation',
    description: '个人区与管理区的二级导航；窄屏可横向滚动。',
    Demo: NavListVerticalDemo,
  },
  {
    id: 'menu/default',
    component: 'Menu',
    name: '用户菜单',
    category: 'navigation',
    description: '放个人区入口与登出；支持链接与动作两种菜单项。',
    Demo: MenuDefaultDemo,
  },
  {
    id: 'menu/pill',
    component: 'Menu',
    name: '胶囊容器里的菜单',
    category: 'navigation',
    description: '放进顶栏胶囊容器时用：触发器的圆角跟随容器。',
    Demo: MenuPillDemo,
  },
  {
    id: 'pagination/default',
    component: 'Pagination',
    name: '分页器',
    category: 'navigation',
    description: '首 / 上一页 / 当前页 / 下一页 / 末页。页码只在 1..pageCount 之间变化。',
    Demo: PaginationDefaultDemo,
  },
  {
    id: 'pagination/disabled',
    component: 'Pagination',
    name: '禁用分页器',
    category: 'navigation',
    description: '加载中或不可翻页时整组禁用。',
    Demo: PaginationDisabledDemo,
  },
  {
    id: 'empty-state/default',
    component: 'EmptyState',
    name: '空状态',
    category: 'feedback',
    description: '说清「这里为什么是空的」，而不是只写「暂无数据」。',
    Demo: EmptyStateDefaultDemo,
  },
  {
    id: 'empty-state/with-action',
    component: 'EmptyState',
    name: '带操作的空状态',
    category: 'feedback',
    description: '空态下给一个下一步动作，例如清空筛选。',
    Demo: EmptyStateWithActionDemo,
  },
  {
    id: 'skeleton/default',
    component: 'Skeleton',
    name: '骨架屏（细条）',
    category: 'feedback',
    description: '1–2 行的行内小占位。已有数据刷新时不要用骨架（会闪）。',
    Demo: SkeletonDefaultDemo,
  },
  {
    id: 'skeleton/card',
    component: 'Skeleton',
    name: '卡片骨架',
    category: 'feedback',
    description: '细条的高行版本，贴在面板、弹层这类小地方里。',
    Demo: SkeletonCardDemo,
  },
  {
    id: 'skeleton/archive',
    component: 'Skeleton',
    name: '取档',
    category: 'feedback',
    description: '整块内容在取：空文件夹轮廓描边 + 耳签滑入。3 行及以上不传形态时默认就是它。',
    Demo: SkeletonArchiveDemo,
  },
  {
    id: 'error-state/default',
    component: 'ErrorState',
    name: '错误状态',
    category: 'feedback',
    description: '说清发生了什么，不要贴后端错误原文。',
    Demo: ErrorStateDefaultDemo,
  },
  {
    id: 'error-state/with-retry',
    component: 'ErrorState',
    name: '带重试的错误状态',
    category: 'feedback',
    description: '错误态必须有出路：能重试就给重试。',
    Demo: ErrorStateWithRetryDemo,
  },
  {
    id: 'icon/default',
    component: 'Icon',
    name: '图标集',
    category: 'display',
    description:
      '全站唯一的图标来源：24 单位画布、1.6 描边。登记表里没有的图标不要在页面里内联手写。',
    Demo: IconDefaultDemo,
  },
];
