import type { SVGProps } from 'react';
import styles from './icon.module.css';

/**
 * 全站图标集：24 单位画布、1.6 单位描边、圆端点与圆连接（设计风格 §6）。
 * 对象类图标保留一个特征，动作类图标保留一个方向；图标旁已写清动作时不再叠一层象征。
 * 新图标先在这里登记，Dev Room 的示例按这份表逐个露出——登记表里没有的图标不要内联手写。
 */
const ICONS = {
  logo: (
    <>
      <path d="M5 5.5h6.5a5.5 5.5 0 0 1 0 11H8.5V19H5z" />
      <path d="M12.5 9.5h3.2a3.4 3.4 0 0 1 0 6.8h-3.2" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M16 16l4.5 4.5" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="8.5" r="3.5" />
      <path d="M4.8 19.4c1.3-3.3 4-4.9 7.2-4.9s5.9 1.6 7.2 4.9" />
    </>
  ),
  chevron: <path d="M6 9.5l6 6 6-6" />,
  chevronLeft: <path d="M14.5 6l-6 6 6 6" />,
  chevronRight: <path d="M9.5 6l6 6-6 6" />,
  arrowRight: <path d="M5 12h14M13.5 6.5L19 12l-5.5 5.5" />,
  arrowLeft: <path d="M19 12H5M10.5 6.5L5 12l5.5 5.5" />,
  arrowUpRight: <path d="M7 17L17 7M9 7h8v8" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  external: <path d="M14 5h5v5M19 5l-8.5 8.5M17 14.5V19H5V7h4.5" />,
  upload: <path d="M12 15.5V5M7.5 9L12 4.5 16.5 9M5 15.5V19h14v-3.5" />,
  download: <path d="M12 4.5V15M7.5 10.5L12 15l4.5-4.5M5 15.5V19h14v-3.5" />,
  plus: <path d="M12 5v14M5 12h14" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  star: <path d="M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z" />,
  bookmark: <path d="M7 4.5h10a.5.5 0 0 1 .5.5v15L12 16l-5.5 4V5a.5.5 0 0 1 .5-.5z" />,
  play: <path d="M8.5 5.8v12.4l9.5-6.2z" />,
  reload: <path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4.3h-4.3" />,
  expand: <path d="M4.5 9.5V4.5h5M19.5 9.5V4.5h-5M4.5 14.5v5h5M19.5 14.5v5h-5" />,
  folder: (
    <path d="M3.5 7A1.5 1.5 0 0 1 5 5.5h4.2l2 2.2H19A1.5 1.5 0 0 1 20.5 9v8.5A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z" />
  ),
  folderOpen: (
    <path d="M3.5 17.5V7A1.5 1.5 0 0 1 5 5.5h4.2l2 2.2H19A1.5 1.5 0 0 1 20.5 9v1.5M3.5 17.5l2.4-6h16.6l-2.7 6.2a1 1 0 0 1-.9.6H4.2a.7.7 0 0 1-.7-.8z" />
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  bell: <path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2.3h-15zM10 20.5a2 2 0 0 0 4 0" />,
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 3.6v2.1M12 18.3v2.1M3.6 12h2.1M18.3 12h2.1M6.1 6.1l1.5 1.5M16.4 16.4l1.5 1.5M6.1 17.9l1.5-1.5M16.4 7.6l1.5-1.5" />
    </>
  ),
  shield: <path d="M12 3.5l7 2.6v5.4c0 4.3-2.9 7.6-7 9-4.1-1.4-7-4.7-7-9V6.1z" />,
  file: (
    <>
      <path d="M7 3.5h7l4.5 4.5v12.5H7z" />
      <path d="M14 3.5V8h4.5" />
    </>
  ),
  fileText: (
    <>
      <path d="M14 3.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5z" />
      <path d="M14 3.5V8.5h5" />
      <path d="M9 13h6" />
    </>
  ),
  image: (
    <>
      <rect x="4" y="5" width="16" height="14" rx="2" />
      <circle cx="9" cy="10" r="1.6" />
      <path d="M20 15.5l-4.5-4.5-7 8" />
    </>
  ),
  cube: (
    <>
      <path d="M12 3.5l7.5 4.3v8.4L12 20.5l-7.5-4.3V7.8z" />
      <path d="M12 12l7.5-4.2M12 12v8.5M12 12L4.5 7.8" />
    </>
  ),
  box: (
    <>
      <path d="M4 7.5l8-4 8 4v9l-8 4-8-4z" />
      <path d="M4 7.5l8 4 8-4M12 11.5v9" />
    </>
  ),
  link: (
    <path d="M10 14l4-4M8.5 11.5l-2 2a3.2 3.2 0 0 0 4.5 4.5l2-2M15.5 12.5l2-2a3.2 3.2 0 0 0-4.5-4.5l-2 2" />
  ),
  inbox: (
    <>
      <path d="M4 13h4.5l1.5 2.5h4L15.5 13H20" />
      <path d="M6.5 5.5h11L20 13v5H4v-5z" />
    </>
  ),
  alert: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V13M12 16.2v.3" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11.5V16M12 8v.3" />
    </>
  ),
  logout: (
    <path d="M14.5 4.5H6a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h8.5M10.5 12H20M16.5 8.5L20 12l-3.5 3.5" />
  ),
  trash: <path d="M5 7h14M10 7V4.5h4V7M7 7l1 13h8l1-13M10 11v5M14 11v5" />,
  edit: <path d="M4.5 19.5h3L18 9l-3-3L4.5 16.5zM13.5 7.5l3 3" />,
  eye: (
    <>
      <path d="M3.5 12S6.5 6 12 6s8.5 6 8.5 6-3 6-8.5 6-8.5-6-8.5-6z" />
      <circle cx="12" cy="12" r="2.5" />
    </>
  ),
  chat: (
    <path d="M5 5.5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H10l-4.5 3v-3H5a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1z" />
  ),
  flag: <path d="M6 21V4.5M6 5h11.5l-2.5 3.5 2.5 3.5H6" />,
  gavel: <path d="M13.5 5.5l5 5M11 8l5 5M9.5 9.5l5 5-2 2-5-5zM4 20l6.5-6.5" />,
  heart: (
    <path d="M12 19.5S4.5 15 4.5 9.6A4.1 4.1 0 0 1 12 7.4a4.1 4.1 0 0 1 7.5 2.2c0 5.4-7.5 9.9-7.5 9.9z" />
  ),
  layers: <path d="M12 4l8 4.5-8 4.5-8-4.5zM4 13l8 4.5 8-4.5M4 17l8 4.5 8-4.5" />,
  tag: (
    <>
      <path d="M4.5 5.5h7l8 8-6 6-9-9z" />
      <circle cx="8.5" cy="9" r="1.3" />
    </>
  ),
};

export type IconName = keyof typeof ICONS;

export const ICON_NAMES = Object.keys(ICONS) as IconName[];

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'name' | 'children'> {
  name: IconName;
  /** 默认 16；想让它跟着字号走就传 '1em'。 */
  size?: number | string;
}

/**
 * 全站唯一的图标来源。图标一律对辅助技术隐藏：可访问名称由旁边的文字或父元素提供，
 * 单独出现的图标按钮必须自己带 aria-label。
 */
export function Icon({ name, size = 16, className = '', ...rest }: IconProps) {
  return (
    <svg
      className={(styles.icon + ' ' + className).trim()}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {ICONS[name]}
    </svg>
  );
}
