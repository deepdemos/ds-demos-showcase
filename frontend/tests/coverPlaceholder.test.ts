// #678 无图占位：真实封面判定 + 轻量占位样式（按仓库习惯读源文件钉住）。
//
// 为什么单独钉：
//   · 站内「无封面」不是空串，而是 `/media/covers/default.svg`。前端若直接照 cover_url 渲染，
//     无图作品会加载那张青绿大色块，既抢焦点又让「有图优先」排序失效；
//   · 占位样式必须走中性纸底/次级文字，不许再用高饱和 wash 色或重描边文字阴影。
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { hasRealCover } from '../src/utils/coverUrl'

const SRC = path.resolve(import.meta.dirname, '../src')
const read = (p: string) => readFileSync(path.join(SRC, p), 'utf8').replace(/\r\n/g, '\n')

describe('hasRealCover：default.svg 与空串都不是真实封面', () => {
  it('真实 webp / 外链封面为 true', () => {
    expect(hasRealCover('/media/covers/abc.webp')).toBe(true)
    expect(hasRealCover('https://cdn.example.com/abc.webp')).toBe(true)
  })

  it('站内占位、空白、缺失均为 false', () => {
    expect(hasRealCover('/media/covers/default.svg')).toBe(false)
    expect(hasRealCover('')).toBe(false)
    expect(hasRealCover('   ')).toBe(false)
    expect(hasRealCover(null)).toBe(false)
    expect(hasRealCover(undefined)).toBe(false)
  })
})

describe('无图占位更轻量：不渲染 default.svg，也不再用高饱和大色块', () => {
  const css = read('styles/components/masonry.css')
  const fallback = /\.demo-cover \.cover-fallback\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
  const promptCss = read('styles/pages/about.css')
  const promptFallback = /\.prompt-cover \.cover-fallback\s*\{([^}]*)\}/.exec(promptCss)?.[1] ?? ''
  const stack = read('components/DemoGroupStack.vue')
  const stackFallback = /\.dgs-cover-fallback\s*\{([^}]*)\}/.exec(stack)?.[1] ?? ''

  it('卡片占位走中性纸底 + 次级文字，字号收敛到 32，无文字阴影', () => {
    expect(fallback).toContain('background: var(--paper-deep)')
    expect(fallback).toContain('color: var(--ink-soft)')
    expect(fallback).toContain('font-size: var(--fs-32)')
    expect(fallback).not.toMatch(/wash-mint|text-shadow/)
  })

  it('提示词卡占位同口径（中性纸底 + 次级文字）', () => {
    expect(promptFallback).toContain('background: var(--paper-deep)')
    expect(promptFallback).toContain('color: var(--ink-soft)')
  })

  it('组堆叠卡占位同口径（中性纸底、无 wash 色/文字阴影）', () => {
    expect(stackFallback).toContain('background: var(--paper-deep)')
    expect(stackFallback).toContain('color: var(--ink-soft)')
    expect(stackFallback).not.toMatch(/wash-mint|text-shadow/)
  })

  it('列表卡片不再把 default.svg 当封面渲染；占位 div 走 v-else', () => {
    for (const file of ['components/DemoCard.vue', 'components/PromptDemoCard.vue']) {
      const src = read(file)
      expect(src).toContain('hasRealCover')
      expect(src).not.toContain('--wash-mint')
      expect(src).toMatch(/v-else class="cover-fallback"/)
    }
    expect(stack).toContain('hasRealCover')
    expect(stack).not.toContain('--wash-mint')
    expect(stack).toMatch(/v-else class="dgs-cover-fallback"/)
  })
})
