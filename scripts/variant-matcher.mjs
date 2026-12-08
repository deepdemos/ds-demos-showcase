/**
 * 变种路由 pattern 的唯一规范化、编译、匹配与子集判定实现。
 *
 * # 为什么必须只有这一处
 *
 * 源清单校验、边缘编译器（#669）与判定表测试都消费同一套 URL 空间规则
 * （docs/前端变种设计.md §6）。如果边缘编译器另写一套正则，就会出现
 * 「门禁说子集成立、线上却把 /demos/x/edit 吞进 /demos/:slug」的语义分叉。
 *
 * 五条规则：
 *   1. 字面量优先：同一段位置上，字面量路由优先于 :param；
 *   2. :param 只吃一段：恰好匹配一个非空路径段，不跨 /；
 *   3. 段尾锚定：模式匹配到最后一个声明段即止，不允许前缀式吞掉后续段；
 *   4. redirects.from 与普通路由同层参与 URL 空间；
 *   5. * 是排除标记，不属于路由 pattern，规范化阶段直接拒绝。
 */

const PARAM_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]*$/;
// 排除控制字符（含换行/空字节），避免拼入边缘配置或正则时产生注入风险。
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const REGEX_ESCAPE_RE = /[.*+?^${}()|[\]\\]/g;

/** 码点序比较，避免不同系统 locale 导致排序漂移。 */
export function compareCodePoint(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** 判断原始路径是否为通配排除标记 `*`。 */
export function isWildcardExclusion(raw) {
  return typeof raw === 'string' && raw.trim() === '*';
}

/**
 * 规范化一条路由 pattern。
 *
 * 接受前导 `/` 的站内路径；禁止 `*`、查询串/锚点、反斜杠、空段（`//`）与非法参数段。
 */
export function normalizePattern(raw) {
  if (typeof raw !== 'string') {
    throw new Error(`路由 pattern 必须是字符串，收到 ${typeof raw}`);
  }
  if (CONTROL_CHAR_RE.test(raw)) {
    throw new Error(`路由 pattern 包含控制字符：${JSON.stringify(raw)}`);
  }
  const trimmed = raw.trim();
  if (trimmed === '') {
    throw new Error('路由 pattern 不能为空');
  }
  if (trimmed === '*') {
    throw new Error('路由 pattern 不允许为通配排除标记 "*"');
  }
  if (/\s/.test(trimmed)) {
    throw new Error(`路由 pattern 不允许包含空白字符：${JSON.stringify(raw)}`);
  }
  if (trimmed.includes('?') || trimmed.includes('#') || trimmed.includes('\\')) {
    throw new Error(`路由 pattern 不允许包含查询串、锚点或反斜杠：${trimmed}`);
  }
  if (!trimmed.startsWith('/')) {
    throw new Error(`路由 pattern 必须以 "/" 开头：${trimmed}`);
  }
  if (trimmed.includes('//')) {
    throw new Error(`路由 pattern 不允许包含空路径段 "//"：${trimmed}`);
  }

  const withoutTrailing = trimmed === '/' ? '/' : trimmed.replace(/\/+$/, '');
  if (withoutTrailing === '/') {
    return '/';
  }

  const rawSegments = withoutTrailing.slice(1).split('/');
  for (const seg of rawSegments) {
    if (seg === '') {
      throw new Error(`路由 pattern 包含空路径段：${trimmed}`);
    }
    if (seg.includes('*')) {
      throw new Error(`路由 pattern 不允许包含通配符 "*"：${trimmed}`);
    }
    if (seg.startsWith(':')) {
      const name = seg.slice(1);
      if (!PARAM_NAME_RE.test(name)) {
        throw new Error(`路由参数名非法：${trimmed}（段 "${seg}"）`);
      }
      continue;
    }
    if (seg.includes(':')) {
      throw new Error(`字面量路径段不允许包含 ":"：${trimmed}（段 "${seg}"）`);
    }
  }

  return withoutTrailing;
}

/** 将已规范化（或原始）路由 pattern 拆成结构化路径段。 */
export function splitPattern(pattern) {
  const normalized = normalizePattern(pattern);
  if (normalized === '/') return [];
  return normalized
    .slice(1)
    .split('/')
    .map((seg) =>
      seg.startsWith(':')
        ? { kind: 'param', name: seg.slice(1), raw: seg }
        : { kind: 'literal', value: seg, raw: seg },
    );
}

/** 语义签名：将所有 `:param` 归一成 `:*`，用于识别同一变种内仅参数名不同的重复路由。 */
export function patternSignature(pattern) {
  const segments = splitPattern(pattern);
  if (segments.length === 0) return '/';
  return '/' + segments.map((s) => (s.kind === 'param' ? ':*' : s.value)).join('/');
}

/**
 * 匹配优先级与稳定排序比较器。
 *
 * 同一段位置上字面量优先于 `:param`；同为字面量按码点序；
 * 公共前缀完全相同时按段数升序，最后按规范化字符串码点序兜底保证全序唯一。
 */
export function comparePatterns(a, b) {
  const normA = normalizePattern(a);
  const normB = normalizePattern(b);
  if (normA === normB) return 0;

  const segsA = splitPattern(normA);
  const segsB = splitPattern(normB);
  const len = Math.min(segsA.length, segsB.length);

  for (let i = 0; i < len; i += 1) {
    const sa = segsA[i];
    const sb = segsB[i];
    if (sa.kind !== sb.kind) {
      return sa.kind === 'literal' ? -1 : 1;
    }
    if (sa.kind === 'literal') {
      const cmp = compareCodePoint(sa.value, sb.value);
      if (cmp !== 0) return cmp;
    }
  }

  if (segsA.length !== segsB.length) {
    return segsA.length - segsB.length;
  }
  return compareCodePoint(normA, normB);
}

/** 对路由集合去重、规范化并按匹配优先级稳定排序。 */
export function sortPatternsForMatching(patterns) {
  const seen = new Set();
  const unique = [];
  for (const raw of patterns) {
    const norm = normalizePattern(raw);
    if (!seen.has(norm)) {
      seen.add(norm);
      unique.push(norm);
    }
  }
  return unique.sort(comparePatterns);
}

function escapeRegexLiteral(text) {
  return text.replace(REGEX_ESCAPE_RE, '\\$&');
}

/**
 * 将单条路由 pattern 编译为同时兼容 JS RegExp 与 Nginx PCRE 的段尾锚定正则。
 *
 * 这是全仓唯一的正则来源；后续边缘编译器必须直接调用本函数。
 */
export function compilePattern(rawPattern) {
  const pattern = normalizePattern(rawPattern);
  const segments = splitPattern(pattern);
  const regexSource =
    segments.length === 0
      ? '^/$'
      : '^/' +
        segments
          .map((seg) => (seg.kind === 'param' ? '[^/]+' : escapeRegexLiteral(seg.value)))
          .join('/') +
        '$';

  return {
    pattern,
    segments,
    regexSource,
    regex: new RegExp(regexSource),
  };
}

/** 批量编译路由集合，保持字面量优先的确定性顺序。 */
export function compilePatterns(patterns) {
  return sortPatternsForMatching(patterns).map(compilePattern);
}

/**
 * 在给定路由集合中按字面量优先、段尾锚定规则匹配 pathname。
 *
 * 命中返回对应的规范化 pattern，未命中返回 null。
 */
export function matchRoute(patterns, pathname) {
  if (typeof pathname !== 'string' || !pathname.startsWith('/')) {
    return null;
  }
  const compiled =
    Array.isArray(patterns) && patterns.length > 0 && patterns[0]?.regex instanceof RegExp
      ? patterns
      : compilePatterns(patterns);

  for (const entry of compiled) {
    if (entry.regex.test(pathname)) {
      return entry.pattern;
    }
  }
  return null;
}

/**
 * 单条 pattern 覆盖判断：child 匹配的所有路径是否都被 parent 覆盖。
 *
 * 因为每条 pattern 都段尾锚定且 :param 恰好吃一段，覆盖关系当且仅当：
 *   - 两边段数相等；
 *   - 每一段上，若 parent 是字面量，则 child 必须是同值字面量；若 parent 是 :param，则任意段均可。
 */
export function isPatternCoveredBy(childPattern, parentPattern) {
  const childSegs = splitPattern(childPattern);
  const parentSegs = splitPattern(parentPattern);
  if (childSegs.length !== parentSegs.length) {
    return false;
  }
  for (let i = 0; i < childSegs.length; i += 1) {
    const c = childSegs[i];
    const p = parentSegs[i];
    if (p.kind === 'param') continue;
    if (c.kind !== 'literal' || c.value !== p.value) {
      return false;
    }
  }
  return true;
}

/**
 * 语义子集判断（docs/前端变种设计.md §7 `patternSubset`）。
 *
 * 支持三种调用形态：
 *   - patternSubset('/demos/hello', '/demos/:slug') -> true
 *   - patternSubset('/demos/hello', ['/demos/:slug']) -> true
 *   - patternSubset(['/demos/hello', '/collections/:id'], defaultRoutes) -> true
 */
export function patternSubset(child, parent) {
  if (typeof child === 'string' && typeof parent === 'string') {
    return isPatternCoveredBy(child, parent);
  }
  const parentList = typeof parent === 'string' ? [parent] : Array.from(parent);
  if (typeof child === 'string') {
    return parentList.some((p) => isPatternCoveredBy(child, p));
  }
  const childList = Array.from(child);
  return childList.every((c) => parentList.some((p) => isPatternCoveredBy(c, p)));
}

/** 找出 childRoutes 中不被 parentRoutes 覆盖的路由，返回稳定排序的越界列表。 */
export function findUncoveredRoutes(childRoutes, parentRoutes) {
  const parentList = Array.from(parentRoutes);
  const uncovered = [];
  for (const route of sortPatternsForMatching(childRoutes)) {
    if (!parentList.some((p) => isPatternCoveredBy(route, p))) {
      uncovered.push(route);
    }
  }
  return uncovered;
}

/** 判断两套路由空间是否语义等价（用于默认变种完整覆盖与扶正前置校验）。 */
export function isRouteSpaceEqual(routesA, routesB) {
  return patternSubset(routesA, routesB) && patternSubset(routesB, routesA);
}
