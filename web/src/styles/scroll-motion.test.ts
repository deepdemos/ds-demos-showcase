import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

/**
 * M-12「归位」（台面网格视差）靠较新的滚动时间线能力：这里从样式文本上守住——
 * 新能力必须包在 @supports 里（老浏览器照旧能用），视差在减少动态效果时必须完全关闭。
 *
 * M-08「检索」（筛选抽屉，interpolate-size）的断言随作品库样式批次一起进来，
 * 本批的 routes/DemosPage.module.css 还不存在。
 */

const SRC = path.resolve(import.meta.dirname, '..');
const read = (file: string) => readFileSync(path.join(SRC, file), 'utf8');
const home = read('routes/HomePage.module.css');
const shell = read('styles/shell.css');

/** 取 `@supports (…)` / `@media (…)` 块的正文：从条件之后的第一个 `{` 数到配对的 `}`。 */
function blockAfter(css: string, condition: string): string {
  const at = css.indexOf(condition);
  expect(at, condition).toBeGreaterThan(-1);
  const start = css.indexOf('{', at);
  let depth = 0;
  for (let i = start; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(start + 1, i);
    }
  }
  throw new Error('块没有闭合：' + condition);
}

describe('M-12 归位：台面网格视差', () => {
  test('首页：只在支持滚动时间线且未要求减少动态效果时启用', () => {
    const supported = blockAfter(home, '@supports (animation-timeline: scroll())');
    const motion = blockAfter(supported, '@media (prefers-reduced-motion: no-preference)');
    expect(motion).toMatch(/\.heroDeskGrid/);
    expect(motion).toMatch(/animation-timeline: view\(\);/);
    expect(motion).toMatch(/animation-range: exit 0% exit 100%;/);
  });

  test('作品库：只挂在作品库那一页，条件相同', () => {
    const supported = blockAfter(shell, '@supports (animation-timeline: scroll())');
    const motion = blockAfter(supported, '@media (prefers-reduced-motion: no-preference)');
    expect(motion).toMatch(/body\[data-view='demos'\] \.pp-grid-bg::before/);
    expect(motion).toMatch(/animation-timeline: scroll\(root\);/);
    // 探索、搜索、分类页共用这块底纹，但词典说视差只在首页与作品库开：
    // 整份外壳样式里滚动时间线的声明只能有这一处（条件里的不算）
    expect(shell.match(/^\s*animation-timeline:/gm)).toHaveLength(1);
  });

  test('视差只用一个 transform，不碰 background-position 这类会重绘的属性', () => {
    for (const [name, css, keyframes] of [
      ['home', home, 'desk-parallax'],
      ['shell', shell, 'desk-drift'],
    ] as const) {
      const body = css.slice(css.indexOf('@keyframes ' + keyframes));
      const frame = body.slice(
        body.indexOf('{', body.indexOf('to')),
        body.indexOf('}', body.indexOf('to')),
      );
      expect(frame, name).toMatch(/transform: translate3d\(/);
      expect(frame, name).not.toMatch(/background|top:|inset/);
    }
  });
});
