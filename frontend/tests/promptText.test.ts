import { describe, expect, it } from 'vitest'
import { stripMarkdownLite } from '../src/utils/promptText'

describe('提示词卡片摘要轻量清洗', () => {
  it('去掉标题、加粗/斜体和反斜杠转义，保留可读正文', () => {
    const raw = '## 【底座】\n**加粗** 与 *斜体*，以及 \\* 星号'

    const shown = stripMarkdownLite(raw)

    expect(shown).toBe('【底座】\n加粗 与 斜体，以及  星号')
    expect(shown).not.toMatch(/[#*_]/)
  })

  it('不原地破坏原始字符串，复制侧仍可用原文', () => {
    const raw = '## 原标题\n**加粗**与\\*星号'
    const snapshot = raw

    stripMarkdownLite(raw)

    expect(raw).toBe(snapshot)
    expect(raw).toContain('##')
    expect(raw).toContain('**')
    expect(raw).toContain('\\*')
  })

  it('普通文本与 Windows 路径不因清洗改变', () => {
    expect(stripMarkdownLite('C:\\tmp\\prompt.txt')).toBe('C:\\tmp\\prompt.txt')
    expect(stripMarkdownLite('snake_case 与 C#')).toBe('snake_case 与 C#')
    expect(stripMarkdownLite('转义的句号\\.')).toBe('转义的句号.')
    expect(stripMarkdownLite('第一行\n第二行')).toBe('第一行\n第二行')
  })
})
