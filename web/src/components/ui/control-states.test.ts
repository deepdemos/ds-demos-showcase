import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

/**
 * 控件库的状态口径（设计优化方案 §3.5 / §7.10）。
 *
 * 这些约定只存在于样式表里：jsdom 不计算样式，渲染测试看不见圆角与底色，
 * 截图回归也不会有人逐个控件去量。所以直接读样式表文本，把四条约定钉住：
 * 圆角分工、选中 ≠ 焦点环、禁用只有一种长相、评分色走令牌。
 */

// 用路径拼而不是 new URL(..., import.meta.url)：后者会被 vitest 当成模块导入（CSS modules 不支持 ?url）
const read = (name: string) => readFileSync(path.resolve(import.meta.dirname, name), 'utf8');

interface Rule {
  selector: string;
  body: string;
}

/** 去掉注释、把换行折成空格：后面按文本匹配时不用关心 prettier 把声明拆成了几行。 */
function flatten(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ');
}

/** 拆成「选择器 → 声明块」。不做完整解析：@media 里的一层规则照样拆得出来，够这里用。 */
function rules(source: string): Rule[] {
  return [...flatten(source).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    selector: match[1].trim(),
    body: match[2].trim(),
  }));
}

const moduleRules = (name: string) => rules(read(`${name}.module.css`));

/** 选择器列表里恰好有这一个类的那条规则（`.a, .b { }` 也算命中 .a）。 */
function ruleOf(list: Rule[], selector: string): Rule {
  const found = list.find((rule) =>
    rule.selector
      .split(',')
      .map((part) => part.trim())
      .includes(selector),
  );
  if (!found) throw new Error('样式表里没有这条规则：' + selector);
  return found;
}

const radiusOf = (rule: Rule) =>
  rule.body
    .match(/border-radius:\s*([^;]+);/)?.[1]
    .trim()
    .replace(/\s+/g, ' ');

describe('控件库的状态口径', () => {
  test('圆角分工：普通操作是圆角矩形，胶囊只给主操作、胶囊容器里的控件和标签', () => {
    const button = moduleRules('button');
    expect(radiusOf(ruleOf(button, '.button'))).toBe('var(--r-md, 12px)');
    expect(radiusOf(ruleOf(button, '.primary'))).toBe('var(--r-pill, 999px)');
    expect(radiusOf(ruleOf(button, '.pill'))).toBe('var(--r-pill, 999px)');
    // 危险、浅底、选中都不自己改圆角：它们是普通操作（行内按钮有自己的小圆角，不在此列）
    for (const selector of ['.danger', '.ghost', '.active']) {
      expect(ruleOf(button, selector).body, selector).not.toMatch(/border-radius/);
    }

    // 分页器是容器；里面的页码钮走 Button 的操作圆角，两层同心
    expect(radiusOf(ruleOf(moduleRules('pagination'), '.group'))).toBe('var(--r-lg, 16px)');
    expect(radiusOf(ruleOf(moduleRules('file-input'), '.fileBtn'))).toBe('var(--r-md, 12px)');
    const menu = moduleRules('menu');
    expect(radiusOf(ruleOf(menu, '.trigger'))).toBe('var(--r-md, 12px)');
    expect(radiusOf(ruleOf(menu, '.triggerPill'))).toBe('var(--r-pill, 999px)');
  });

  test('选中 ≠ 焦点环：选中靠底色和左侧短线，不描边', () => {
    const active = ruleOf(moduleRules('button'), '.active');
    expect(active.body).toMatch(/background:\s*var\(--cream-2/);
    expect(active.body).toMatch(/box-shadow:\s*inset 3px 0 0 var\(--signal/);
    // 焦点环是离边 2px 的青绿描边；选中态不能再把边线也涂成青绿，否则两者同色同形
    expect(active.body).not.toMatch(/border-color:\s*var\(--signal/);
  });

  test('禁用只有一种长相：米灰底 + 次级墨字，不靠透明度', () => {
    // 自己画禁用态的控件都在这里；Menu 与 Pagination 没有独立的禁用样式（分页钮走 Button）
    const modules = ['button', 'input', 'textarea', 'select', 'checkbox', 'rating', 'file-input'];
    for (const name of modules) {
      const disabled = moduleRules(name).filter((rule) => /disabled/.test(rule.selector));
      expect(disabled.length, name + ' 里应有禁用规则').toBeGreaterThan(0);
      for (const rule of disabled) {
        expect(rule.body, `${name} ${rule.selector}`).not.toMatch(/opacity:/);
        expect(rule.body, `${name} ${rule.selector}`).not.toMatch(/canvas-sunken/);
      }
    }
  });

  test('评分色走令牌，样式表里不留硬编码的暖金', () => {
    // 令牌的兜底值（var(--x, 兜底)）可以留，兜底之外不许再出现色值
    const rating = flatten(read('rating.module.css'));
    expect(rating).toMatch(/var\(--rating,/);
    expect(rating).toMatch(/var\(--rating-strong,/);
    // 令牌的兜底值（var(--x, 兜底)）可以留，兜底之外不许再出现色值
    const withoutFallbacks = rating.replace(/var\(--[\w-]+,\s*[^)]*\)/g, 'var(--x)');
    expect(withoutFallbacks).not.toMatch(/#[0-9a-f]{3,8}/i);

    const tokens = flatten(read('../../styles/tokens.css'));
    expect(tokens).toMatch(/--rating:\s*#c9811a;/);
    expect(tokens).toMatch(/--rating-strong:\s*#b87314;/);
  });
});
