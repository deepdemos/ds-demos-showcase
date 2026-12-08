import { createSSRApp, defineComponent, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { describe, expect, it, vi } from 'vitest'
import type { PromptListItem } from '../src/api/types'

vi.mock('../src/api', () => ({
  api: { getPrompt: vi.fn(async () => ({ content: '原始正文' })) },
}))

vi.mock('../src/components/CopyButton.vue', () => ({
  default: defineComponent({
    props: { text: { type: [String, Function], required: true }, label: String },
    setup() {
      return () => h('button', { class: 'copy-stub' }, '复制')
    },
  }),
}))

import PromptLibraryCard from '../src/components/PromptLibraryCard.vue'

const base: PromptListItem = {
  id: 679,
  title: '代表作品缩略图测试',
  content_excerpt: '一段提示词正文',
  content_truncated: false,
  category: null,
  source_url: null,
  source: 'demo',
  created_at: '2026-12-08T00:00:00Z',
  demos_total: 2,
  models_total: 1,
}

async function render(prompt: PromptListItem): Promise<string> {
  const app = createSSRApp(PromptLibraryCard, { prompt })
  app.component('RouterLink', defineComponent({
    props: { to: { type: [String, Object], required: true } },
    setup(_, { slots }) {
      return () => h('a', slots.default?.())
    },
  }))
  return renderToString(app)
}

describe('PromptLibraryCard 代表作品缩略图（#679）', () => {
  it('有缩略图时渲染一张真实缩略图', async () => {
    const html = await render({ ...base, cover_thumb_url: '/media/covers/demo-thumb.webp' })

    expect(html).toContain('pl-card-thumb')
    expect(html).toContain('src="/media/covers/demo-thumb.webp"')
    expect(html).toMatch(/<img[^>]*\balt(?:\s|>)/)
  })

  it('无缩略图时保持纯文本结构，不渲染图片或占位块', async () => {
    const html = await render({ ...base, cover_thumb_url: '' })

    expect(html).not.toContain('pl-card-thumb')
    expect(html).not.toContain('<img')
  })

  it('default.svg 不算真实代表作品，不展示假封面', async () => {
    const html = await render({ ...base, cover_thumb_url: '/media/covers/default.svg' })

    expect(html).not.toContain('pl-card-thumb')
    expect(html).not.toContain('<img')
  })
})
