import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

/**
 * 动效词典 D.0 第二条：时长与曲线一律取 `--dur-*` / `--ease-*`。
 * 这里从样式文本上守住它——时长写死了、曲线用了 CSS 关键字，改的人未必会想起词典。
 */

const SRC = path.resolve(import.meta.dirname, '..');
const TOKEN_SHEET = path.join(SRC, 'styles', 'tokens.css');
/** archive 是上游预置样式，时长不归本仓动效词典管。 */
const ARCHIVE_DIR = path.join(SRC, 'components', 'ui', 'archive');

/** 循环指示动画的节拍不是状态变化，各留一个固定值；只许这两处。 */
const LOOP_ANIMATIONS = new Set(['button-spin', 'skeleton-shimmer', 'skeleton-trace']);

const KEYWORD_CURVES = new Set(['ease', 'linear', 'ease-in', 'ease-out', 'ease-in-out']);
const DURATION = /var\(--dur-[a-z-]+(?:,[^)]*)?\)/;
/** 简写里独立出现的时间值（0.7s、150ms）。 */
const TIME_VALUE = /(^|[\s])[0-9.]+m?s\b/;

function cssFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return full === ARCHIVE_DIR ? [] : cssFiles(full);
    return name.endsWith('.css') && full !== TOKEN_SHEET ? [full] : [];
  });
}

/** 去掉注释，避免注释里的示例被当成声明。 */
function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

/** 按顶层逗号切分（兜底值里的逗号不算）。 */
function splitTop(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of text) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  parts.push(current);
  return parts.map((p) => p.trim()).filter(Boolean);
}

const files = cssFiles(SRC);
const sheets = files.map((file) => ({ file, css: stripComments(readFileSync(file, 'utf8')) }));
const relative = (file: string) => path.relative(SRC, file).split(path.sep).join('/');

describe('动效只用令牌', () => {
  test('样式表都扫到了', () => {
    // 防止路径写错后「零个文件全通过」
    expect(files.length).toBeGreaterThan(10);
  });

  test('时长令牌后面不跟 CSS 关键字曲线', () => {
    const bad = sheets.flatMap(({ file, css }) =>
      [...css.matchAll(/var\(--dur-[a-z-]+[^)]*\)\s+([a-z-]+)/g)]
        .filter((match) => KEYWORD_CURVES.has(match[1]))
        .map((match) => `${relative(file)}: ${match[0]}`),
    );
    expect(bad).toEqual([]);
  });

  test('过渡与关键帧动画的时长取自 --dur-*', () => {
    const bad: string[] = [];
    for (const { file, css } of sheets) {
      for (const [, property, value] of css.matchAll(/\b(transition|animation):([^;{}]+);/g)) {
        for (const segment of splitTop(value)) {
          // 没写时长的（none、只有属性名）不用管；延迟可以是具体值（逐条错开的节拍）
          if (!TIME_VALUE.test(segment) || DURATION.test(segment)) continue;
          const name = /^[\w-]+/.exec(segment)?.[0] ?? '';
          if (property === 'animation' && LOOP_ANIMATIONS.has(name)) continue;
          bad.push(`${relative(file)}: ${property}: ${segment}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  test('减少动态效果时，错峰入场的延迟与全局降级一起归零', () => {
    const base = readFileSync(path.join(SRC, 'styles', 'base.css'), 'utf8');
    const reduce = base.slice(base.indexOf('@media (prefers-reduced-motion: reduce)'));
    // 入场动画带 both 填充：延迟不归零，元素会先隐身到延迟结束才出现
    expect(reduce).toMatch(/animation-delay:\s*0s !important;/);
    expect(reduce).toMatch(/transition-delay:\s*0s !important;/);
  });
});
