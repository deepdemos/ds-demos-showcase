/**
 * 提示词卡片摘要的轻量 Markdown 纯文本化。
 *
 * 只服务于列表展示（content_excerpt）；复制路径仍从详情接口取完整 content，
 * 不经过这里。刻意不做完整 Markdown 解析：够去掉卡片里最刺眼的标题井号、
 * 加粗/斜体星号与反斜杠转义即可，避免为了一个摘要引入渲染器/大依赖。
 */
const PROTECTED_BACKSLASH = '\u0000'

export function stripMarkdownLite(text: string): string {
  if (!text) return ''
  const out = text
    // Markdown 的反斜杠转义只对 ASCII 标点生效；先把 `\\` 保护成哨兵，
    // 避免把 Windows 路径里的 `\t`、`\p` 误当成转义。
    .replace(/\\\\/g, PROTECTED_BACKSLASH)
    .replace(/\\([!-/:-@[-`{-~])/g, '$1')
    // 行首 1–6 个 # 是标题标记；没有空格的 `##标题` 也按标题处理。
    .replace(/^[ \t]*#{1,6}[ \t]*/gm, '')
    // 星号全部视为加粗/斜体标记去掉；下划线只去掉成对标记，
    // 避免把 snake_case 这类普通标识符改坏。
    .replace(/\*\*|\*/g, '')
    .replace(/(^|[^A-Za-z0-9_])__([^_\n]+?)__(?![A-Za-z0-9_])/g, '$1$2')
    .replace(/(^|[^A-Za-z0-9_])_([^_\n]+?)_(?![A-Za-z0-9_])/g, '$1$2')
    .split(PROTECTED_BACKSLASH)
    .join('\\')
  return out
}
