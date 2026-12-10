/**
 * 变种路由 pattern 的唯一规范化 / 编译 / 匹配实现。
 *
 * 后端的边缘编译器（#669）只能 import 这里，不许另写一套正则：
 * 路由清单、匹配器与编译器如果各解释一次 pattern，`/benchmarks/sources`
 * 迟早会在某一条路径上被 `/benchmarks/:slug` 吞掉。
 *
 * 规则（与 #665 / #687 定稿口径一致）：
 *   - 字面量优先于参数段；
 *   - `:param` 只匹配一段，不跨 `/`；
 *   - 从首段到尾段都锚定，`/demos` 不命中 `/demos/x`；
 *   - `*` 只作为整条兜底 pattern 存在，源清单不记录它。
 */

const PARAM_SEGMENT = /^:[A-Za-z_][A-Za-z0-9_]*$/;
const WILDCARD = '*';

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 去掉查询串与 hash，只留下用于匹配的 pathname。 */
function pathnameOf(input) {
  if (typeof input !== 'string' || !input.startsWith('/')) {
    throw new Error(`路径必须以 / 开头：${String(input)}`);
  }
  return input.split(/[?#]/, 1)[0];
}

function segmentsOf(pattern) {
  if (pattern === '/') return [];
  return pattern.slice(1).split('/');
}

/**
 * 把 pattern 收敛成唯一写法：前导 `/`、无尾随 `/`、参数名合法、`*` 只能是整条。
 * 生成器与门禁都用它比较，避免 `/demos/` 与 `/demos` 被当成两个 URL。
 */
export function normalizePattern(pattern) {
  if (typeof pattern !== 'string' || pattern === '') {
    throw new Error('路由 pattern 不能为空');
  }
  if (pattern === WILDCARD) return WILDCARD;
  if (!pattern.startsWith('/')) {
    throw new Error(`路由 pattern 必须以 / 开头：${pattern}`);
  }

  const raw = pattern.slice(1).replace(/\/+$/, '');
  if (raw === '') return '/';

  const segments = raw.split('/');
  if (segments.some((segment) => segment === '')) {
    throw new Error(`路由 pattern 不能有连续斜杠：${pattern}`);
  }
  for (const segment of segments) {
    if (segment === WILDCARD) {
      throw new Error(`通配符 * 只能作为整条 pattern：${pattern}`);
    }
    if (segment.startsWith(':') && !PARAM_SEGMENT.test(segment)) {
      throw new Error(`参数段必须形如 :name：${segment}`);
    }
    if (!segment.startsWith(':') && segment.includes(':')) {
      throw new Error(`字面量段里不能含冒号：${segment}`);
    }
  }
  return '/' + segments.join('/');
}

/**
 * 编译一条 pattern。返回的 `regexp` 是唯一允许的正则来源；编译器直接复用它。
 * 参数按出现顺序放进 `keys`。
 */
export function compilePattern(pattern) {
  const normalized = normalizePattern(pattern);
  if (normalized === WILDCARD) {
    return { pattern: normalized, keys: [], regexp: /^.*$/ };
  }

  const segments = segmentsOf(normalized);
  const keys = [];
  const source = segments
    .map((segment) => {
      if (segment.startsWith(':')) {
        keys.push(segment.slice(1));
        return '([^/]+)';
      }
      return escapeRegExp(segment);
    })
    .join('\\/');

  return {
    pattern: normalized,
    keys,
    regexp: new RegExp('^\\/' + source + '$'),
  };
}

/**
 * 单条 pattern 的精确匹配。命中返回参数表（空对象也算命中），否则 null。
 * 参数保留原始编码；需要展示时由调用方自行 decode，避免匹配阶段抛 URIError。
 */
export function matchPattern(pathname, pattern) {
  const path = pathnameOf(pathname);
  const compiled = compilePattern(pattern);
  const match = compiled.regexp.exec(path);
  if (!match) return null;
  const params = {};
  compiled.keys.forEach((key, index) => {
    params[key] = match[index + 1];
  });
  return params;
}

/** 字面量段越多越具体；同分时保持传入顺序（稳定）。 */
function specificity(pattern) {
  if (pattern === WILDCARD) return -1;
  const segments = segmentsOf(pattern);
  let literalSegments = 0;
  let literalChars = 0;
  for (const segment of segments) {
    if (segment.startsWith(':')) continue;
    literalSegments += 1;
    literalChars += segment.length;
  }
  // 根路径没有任何段，但必须压过 `*`。
  return literalSegments * 1_000_000 + literalChars + (segments.length === 0 ? 1 : 0);
}

/**
 * 在一组 pattern 里为 pathname 选出最具体的一条。
 * `/benchmarks/sources` 同时命中字面量与 `:slug` 时，字面量胜出——即使它排在后面。
 * 未命中返回 null。
 */
export function matchRoute(pathname, patterns) {
  if (!Array.isArray(patterns)) throw new Error('patterns 必须是数组');
  const path = pathnameOf(pathname);
  let best = null;
  for (const pattern of patterns) {
    const normalized = normalizePattern(pattern);
    const params = matchPattern(path, normalized);
    if (!params) continue;
    const score = specificity(normalized);
    if (!best || score > best.score) {
      best = { pattern: normalized, params, score };
    }
  }
  if (!best) return null;
  return { pattern: best.pattern, params: best.params };
}

/**
 * 语义上的 URL 子集：`child` 能匹配的每个地址，`parent` 是否都能匹配？
 * 用于 check-variants 校验变种 routes ⊆ 默认版 URL 空间。
 *
 * 参数段覆盖一个字面量段是允许的（`/demos/x` ⊆ `/demos/:slug`），
 * 反过来不允许：`/demos/:slug` 会吃掉 `parent` 没声明的任意 slug。
 */
export function patternSubset(childPattern, parentPattern) {
  const child = normalizePattern(childPattern);
  const parent = normalizePattern(parentPattern);
  if (parent === WILDCARD) return true;
  if (child === WILDCARD) return false;

  const childSegments = segmentsOf(child);
  const parentSegments = segmentsOf(parent);
  if (childSegments.length !== parentSegments.length) return false;

  return parentSegments.every((parentSegment, index) => {
    const childSegment = childSegments[index];
    if (parentSegment.startsWith(':')) {
      // 父级参数段能覆盖子级的参数段或字面量段，但覆盖不了多段通配。
      return childSegment !== WILDCARD;
    }
    return childSegment === parentSegment;
  });
}
