/**
 * 回执上的文件夹印记：投稿 / 改稿提交成功后，盖在回执页顶上的那枚图。
 *
 * 不是图标（不走 Icon 登记表），也不是控件：只是两张回执页共用的一张画，
 * 放在这里是为了别在两个页面里各手写一遍。
 */
export function FolderMark({ className = '' }: { className?: string }) {
  return (
    <svg
      width="88"
      height="68"
      viewBox="0 0 88 68"
      fill="none"
      aria-hidden="true"
      focusable="false"
      className={className}
    >
      <path
        d="M8 14C8 10.6863 10.6863 8 14 8H33C35.2091 8 37.245 9.18868 38.3324 11.1112L41 16H74C77.3137 16 80 18.6863 80 22V54C80 57.3137 77.3137 60 74 60H14C10.6863 60 8 57.3137 8 54V14Z"
        fill="var(--cream-1)"
        stroke="var(--pp-line)"
        strokeWidth="1.5"
      />
      <rect
        x="14"
        y="24"
        width="60"
        height="30"
        rx="6"
        fill="var(--cream-2)"
        stroke="var(--pp-line)"
        strokeWidth="1.2"
      />
    </svg>
  );
}
