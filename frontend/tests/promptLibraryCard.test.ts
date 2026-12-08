import { createSSRApp, defineComponent, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { describe, expect, it, vi } from 'vitest'

const RAW_CONTENT = '## 【底座】\n**加粗** 与 *斜体*，以及 \\* 星号'
const EXCERPT = RAW_CONTENT

const captured = vi.hoisted(() => ({ text: undefined as unknown }))

vi.mock('../src/api', () => ({
  api: { getPrompt: vi.fn(async () => ({ content: RAW_CONTENT })) },
}))

vi.mock('../src/components/CopyButton.vue', () => ({
  default: defineComponent({
    props: { text: { type: [String, Function], required: true }, label: String },
    setup(props) {
      captured.text = props.text
      return () => h('button', { class: 'copy-stub' }, '复制')
    },
  }),
}))

import PromptLibraryCard from '../src/components/PromptLibraryCard.vue'

describe('PromptLibraryCard 摘要', () => {
  it('展示清洗后的摘要，复制 getter 仍返回原始全文', async () => {
    const prompt = {
      id: 682,
      title: '测试提示词',
      content_excerpt: EXCERPT,
      content_truncated: false,
      category: null,
      source_url: null,
      source: 'contributed' as const,
      created_at: '2026-12-08T00:00:00Z',
      demos_total: 0,
      models_total: 0,
    }
    const app = createSSRApp(PromptLibraryCard, { prompt })
    app.component('RouterLink', defineComponent({
      props: { to: { type: [String, Object], required: true } },
      setup(_, { slots }) {
        return () => h('a', slots.default?.())
      },
    }))

    const html = await renderToString(app)

    expect(html).toContain('【底座】')
    expect(html).toContain('加粗 与 斜体')
    expect(html).not.toContain('##')
    expect(html).not.toContain('**')
    expect(html).not.toContain('\\*')

    expect(typeof captured.text).toBe('function')
    await expect((captured.text as () => Promise<string>)()).resolves.toBe(RAW_CONTENT)
  })
})
