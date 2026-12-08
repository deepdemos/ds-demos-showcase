// #680：「按题折叠」开关必须贴着模式轨道，且默认开、切换后仍写回本地偏好。
// 这里沿用仓库现有的源码结构断言（页面依赖太多，不为一处布局引入 jsdom/@vue/test-utils）。
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = path.resolve(import.meta.dirname, '../src')
const demos = readFileSync(path.join(SRC, 'views/DemosView.vue'), 'utf8')
const groupStack = readFileSync(path.join(SRC, 'components/DemoGroupStack.vue'), 'utf8')

/** 取 `<div class="...">` 的平衡内容：模板里嵌套 div 很多，正则无法判断开关是否在容器内。 */
function divBody(source: string, className: string): string {
  const opener = `<div class="${className}">`
  const start = source.indexOf(opener)
  expect(start, `找不到 ${opener}`).toBeGreaterThanOrEqual(0)
  const tag = /<div\b|<\/div>/g
  tag.lastIndex = start + opener.length
  let depth = 1
  for (let m = tag.exec(source); m; m = tag.exec(source)) {
    depth += m[0] === '</div>' ? -1 : 1
    if (depth === 0) return source.slice(start + opener.length, m.index)
  }
  throw new Error(`${opener} 没有闭合`)
}

function functionBody(name: string): string {
  const start = demos.indexOf(`function ${name}(`)
  expect(start, `找不到 function ${name}`).toBeGreaterThanOrEqual(0)
  const open = demos.indexOf('{', start)
  const close = demos.indexOf('\n}', open)
  return demos.slice(open, close + 1)
}

describe('#680 按题折叠：位置与默认策略', () => {
  it('开关与模式轨道在同一个 .mode-tool 容器里，排在其后（不再孤悬在 view-bar 右端）', () => {
    const modeTool = divBody(demos, 'mode-tool')
    const rail = modeTool.indexOf('class="mode-rail"')
    const toggle = modeTool.indexOf('class="tg-switch"')
    expect(rail).toBeGreaterThanOrEqual(0)
    expect(toggle).toBeGreaterThan(rail)
  })

  it('开关只渲染一处，且 .view-bar 内不再有 mode-tool 之外的开关', () => {
    expect(demos.match(/class="tg-switch"/g)).toHaveLength(1)
    const outsideModeTool = divBody(demos, 'view-bar').replace(divBody(demos, 'mode-tool'), '')
    expect(outsideModeTool).not.toContain('class="tg-switch"')
  })

  it('默认开：只有本地偏好明确为 "0" 才关闭（缺失 / 异常一律开）', () => {
    const body = functionBody('readTgPref')
    expect(body).toContain("localStorage.getItem(TG_PREF_KEY) !== '0'")
    expect(body).toMatch(/catch\s*\{\s*return true/)
  })

  it('切换仍写回 localStorage，并保持 switch 的 aria 状态', () => {
    expect(functionBody('setTaskGroup')).toContain("localStorage.setItem(TG_PREF_KEY, on ? '1' : '0')")
    expect(demos).toContain('@click="setTaskGroup(!taskGroupOn)"')
    expect(demos).toContain(':aria-checked="taskGroupOn"')
  })

  it('收起态堆叠卡仍显示组内件数（同题下的模型版本数）', () => {
    expect(groupStack).toContain('props.group.items.length')
    const stack = groupStack.slice(groupStack.indexOf('class="dgs dgs--stack"'))
    expect(stack).toMatch(/class="dgs-count">\{\{ countLabel \}\}/)
  })
})
