import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

const css = readFileSync(path.resolve(import.meta.dirname, '../styles/shell.css'), 'utf8');

/** 取一条规则正文（到第一个 `}` 为止）；取不到就让断言带着选择器名失败。 */
function rule(selector: string): string {
  const start = css.indexOf(selector + ' {');
  expect(start, selector).toBeGreaterThan(-1);
  return css.slice(start, css.indexOf('}', start));
}

describe('站点外壳样式', () => {
  test('窄屏「菜单」是裸 button，浏览器默认外观必须由 .pp-pill-btn 自己清掉', () => {
    // 项目不引 Tailwind preflight（见 styles/global.css），没有全局 button 重置兜底：
    // 这条规则一缺，按钮就会露出灰底、2px 边框和 Arial
    const menu = rule('.pp-pill-btn');
    expect(menu).toMatch(/border: 0;/);
    expect(menu).toMatch(/background: none;/);
    expect(menu).toMatch(/font-family: inherit;/);
    expect(menu).toMatch(/cursor: pointer;/);
  });
});
