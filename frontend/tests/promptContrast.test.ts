import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const TOKENS = 'src/styles/tokens'
const ABOUT = 'src/styles/pages/about.css'

const primitives = parseVars(readFileSync(`${TOKENS}/primitives.css`, 'utf8'))
const semantic = parseVars(readFileSync(`${TOKENS}/semantic.css`, 'utf8'))
const themes = parseVars(readFileSync(`${TOKENS}/themes.css`, 'utf8'))
const about = readFileSync(ABOUT, 'utf8')

function parseVars(css: string): Record<string, string> {
  const map: Record<string, string> = {}
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) map[m[1]] = m[2].trim()
  return map
}

function resolve(name: string, theme: 'paper' | 'ink', seen = new Set<string>()): string {
  if (seen.has(name)) throw new Error('循环引用: ' + name)
  seen.add(name)
  const raw = (theme === 'ink' ? themes[name] : undefined) ?? semantic[name] ?? primitives[name]
  if (raw == null) throw new Error('token 未定义: ' + name)
  const ref = raw.match(/^var\(\s*(--[\w-]+)\s*(?:,|\))/)
  return ref ? resolve(ref[1], theme, seen) : raw
}

function luminance(hex: string): number {
  const h = hex.replace('#', '')
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255)
  const f = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4))
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
}

function contrast(fg: string, bg: string): number {
  const [a, b] = [luminance(fg), luminance(bg)].sort((x, y) => y - x)
  return (a + 0.05) / (b + 0.05)
}

const PAIRS: { label: string; fg: string; bg: string }[] = [
  { label: '提示词摘要', fg: '--prompt-on-surface', bg: '--prompt-surface' },
  { label: '展开后的提示词摘要', fg: '--prompt-on-surface', bg: '--prompt-surface-expanded' },
  { label: '复制按钮', fg: '--paper', bg: '--ink' },
  { label: '复制按钮 hover', fg: '--on-accent', bg: '--teal' },
  { label: '展开/收起按钮', fg: '--ink', bg: '--paper' },
]

describe('暗色提示词卡对比度（#677）', () => {
  it('提示词表面与文字成对绑定，纸白/墨黑均达 WCAG AA 4.5:1', () => {
    for (const theme of ['paper', 'ink'] as const) {
      for (const { label, fg, bg } of PAIRS) {
        const ratio = contrast(resolve(fg, theme), resolve(bg, theme))
        expect(ratio, `${theme} 主题「${label}」：${fg} on ${bg} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it('PromptDemoCard 的表面、正文与按钮都使用成对令牌，而非依赖全局反色', () => {
    const block = /\.prompt-block\s*\{([^}]*)\}/.exec(about)?.[1] ?? ''
    const expanded = /\.prompt-block\.expanded\s*\{([^}]*)\}/.exec(about)?.[1] ?? ''
    const text = /\.prompt-text\s*\{([^}]*)\}/.exec(about)?.[1] ?? ''
    const toggle = /\.prompt-toggle\s*\{([^}]*)\}/.exec(about)?.[1] ?? ''
    const copy = /\.prompt-copy\s*\{([^}]*)\}/.exec(about)?.[1] ?? ''
    const copyHover = /\.prompt-copy:hover\s*\{([^}]*)\}/.exec(about)?.[1] ?? ''

    expect(block).toMatch(/background:\s*var\(--prompt-surface\)/)
    expect(block).toMatch(/color:\s*var\(--prompt-on-surface\)/)
    expect(expanded).toMatch(/background:\s*var\(--prompt-surface-expanded\)/)
    expect(text).toMatch(/color:\s*var\(--prompt-on-surface\)/)
    expect(toggle).toMatch(/background:\s*var\(--paper\)/)
    expect(toggle).toMatch(/color:\s*var\(--ink\)/)
    expect(copy).toMatch(/background:\s*var\(--ink\)/)
    expect(copy).toMatch(/color:\s*var\(--paper\)/)
    expect(copyHover).toMatch(/background:\s*var\(--teal\)/)
    expect(copyHover).toMatch(/color:\s*var\(--on-accent/)
  })

  it('亮色表面和墨黑表面保持原值，仅修正暗色文字', () => {
    expect(resolve('--prompt-surface', 'paper')).toBe(resolve('--yellow', 'paper'))
    expect(resolve('--prompt-surface-expanded', 'paper')).toBe(resolve('--mint', 'paper'))
    expect(resolve('--prompt-surface', 'ink')).toBe('#ccff00')
    expect(resolve('--prompt-surface-expanded', 'ink')).toBe('#ff9500')
    expect(resolve('--prompt-on-surface', 'ink')).toBe('#000000')
  })
})
