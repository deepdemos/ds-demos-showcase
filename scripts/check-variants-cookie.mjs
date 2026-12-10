/**
 * 变种 Cookie 单一出处门禁：
 * 确保 `deploy/variants/cookie.json` 与 Go 切换端点实现里的 Cookie 名称及核心属性一致。
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const COOKIE_SPEC = join(ROOT, 'deploy', 'variants', 'cookie.json');
export const FRONTEND_SWITCH_GO = join(ROOT, 'backend', 'internal', 'httpapi', 'frontend_switch.go');
export const WEB_FALLBACK = join(ROOT, 'web', 'src', 'lib', 'variant-fallback.ts');
export const EDGE_COMPILER = join(ROOT, 'scripts', 'compile-variant-edge.mjs');

function extractGoConst(source, name) {
  const m = source.match(new RegExp(`\\b${name}\\s*=\\s*"([^"]+)"`));
  return m ? m[1] : null;
}

function extractGoIntConst(source, name) {
  const m = source.match(new RegExp(`\\b${name}\\s*=\\s*(\\d+)`));
  return m ? Number(m[1]) : null;
}

function extractJsConst(source, name) {
  const m = source.match(new RegExp(`\\b${name}\\s*=\\s*['"\`]([^'"\`]+)['"\`]`));
  return m ? m[1] : null;
}

/**
 * 回退回执的名字与属性：边缘 `Set-Cookie` ↔ 默认版界面读取处。
 *
 * 两边分别是 nginx 生成的配置串和 Vite 产物里的字面量，没有共享的模块可以 import，
 * 所以只能靠门禁断言。漏改一边的表现是「提示静默消失」，站点本身照常工作——
 * 正是那种没人会发现、直到用户问「我刚才选的前端呢」的故障。
 *
 * 属性一并断言，因为前端要**读到并删掉**这条 cookie：`Path=/` 缺了它只有首页看得见，
 * `HttpOnly` 让 `document.cookie` 完全看不到，`Domain=` 让删除时的属性对不上而删不掉。
 */
function checkFallbackCookieName({ webFallbackSource, edgeSource }) {
  const problems = [];
  const webName = extractJsConst(webFallbackSource, 'FALLBACK_COOKIE');
  if (!webName) {
    problems.push('web/src/lib/variant-fallback.ts 缺少 FALLBACK_COOKIE 常量');
    return problems;
  }
  if (!/^[A-Za-z0-9_.-]+$/.test(webName)) {
    problems.push(`FALLBACK_COOKIE (${webName}) 不是合法的 cookie 名`);
  }
  const setCookie = edgeSource.match(/Set-Cookie "([^"]+)"/);
  if (!setCookie) {
    problems.push('compile-variant-edge.mjs 的 @spa_document_fallback 没有发回退回执');
    return problems;
  }

  const attributes = setCookie[1];
  const edgeName = attributes.slice(0, attributes.indexOf('='));
  if (edgeName !== webName) {
    problems.push(
      `回退回执名字不一致：边缘 Set-Cookie 是 ${edgeName}，界面读取的是 ${webName}`,
    );
  }
  if (!/;\s*Path=\//.test(attributes)) {
    problems.push(`回退回执缺少 Path=/（${webName} 只会在部分页面可见）`);
  }
  if (/;\s*HttpOnly\b/i.test(attributes)) {
    problems.push(`回退回执不能带 HttpOnly（${webName} 前端要用 document.cookie 读它并删掉）`);
  }
  if (/;\s*Domain=/i.test(attributes)) {
    problems.push(`回退回执不能带 Domain=（删除时属性对不上，${webName} 会残留）`);
  }
  return problems;
}

export function checkVariantsCookie({ cookieSpecText, goSource, webFallbackSource, edgeSource }) {
  const problems = [];
  let spec;
  try {
    spec = JSON.parse(cookieSpecText);
  } catch (err) {
    return { ok: false, problems: [`cookie.json 解析失败：${err.message}`] };
  }

  const prodName = extractGoConst(goSource, 'variantCookieProdName');
  const devName = extractGoConst(goSource, 'variantCookieDevName');
  const cookiePath = extractGoConst(goSource, 'variantCookiePath');

  if (!spec.prodName || !spec.prodName.startsWith('__Host-')) {
    problems.push('cookie.json 的 prodName 必须以 __Host- 开头');
  }
  if (!spec.devName || spec.devName.startsWith('__Host-')) {
    problems.push('cookie.json 的 devName 不得带 __Host- 前缀');
  }
  if (prodName !== spec.prodName) {
    problems.push(`Go variantCookieProdName (${prodName}) 与 cookie.json prodName (${spec.prodName}) 不一致`);
  }
  if (devName !== spec.devName) {
    problems.push(`Go variantCookieDevName (${devName}) 与 cookie.json devName (${spec.devName}) 不一致`);
  }
  if (cookiePath !== spec.path) {
    problems.push(`Go variantCookiePath (${cookiePath}) 与 cookie.json path (${spec.path}) 不一致`);
  }

  const valueMaxLength = extractGoIntConst(goSource, 'variantCookieValueMaxLength');
  if (!Number.isInteger(spec.valueMaxLength) || spec.valueMaxLength <= 0) {
    problems.push('cookie.json 的 valueMaxLength 必须是正整数');
  } else if (valueMaxLength !== spec.valueMaxLength) {
    problems.push(
      `Go variantCookieValueMaxLength (${valueMaxLength}) 与 cookie.json valueMaxLength (${spec.valueMaxLength}) 不一致`,
    );
  } else if (!/func sanitizeVariantCookieValue[\s\S]*?variantCookieValueMaxLength/.test(goSource)) {
    problems.push('Go sanitizeVariantCookieValue 必须按 variantCookieValueMaxLength 截断');
  }

  const maxAgeMatch = goSource.match(/\bvariantCookieMaxAge\s*=\s*([^\n]+)/);
  if (!maxAgeMatch) {
    problems.push('Go 代码缺少 variantCookieMaxAge 常量');
  } else if (spec.maxAgeSeconds !== 30 * 24 * 60 * 60 || !maxAgeMatch[1].includes('30 * 24 * 60 * 60')) {
    problems.push('Go variantCookieMaxAge 与 cookie.json maxAgeSeconds 不一致');
  }

  if (spec.httpOnly !== true || !/HttpOnly:\s*true/.test(goSource)) {
    problems.push('Go 与 cookie.json 必须一致开启 HttpOnly: true');
  }
  if (spec.sameSite !== 'Lax' || !/SameSite:\s*http\.SameSiteLaxMode/.test(goSource)) {
    problems.push('Go 与 cookie.json 必须一致使用 SameSite=Lax');
  }

  problems.push(...checkFallbackCookieName({ webFallbackSource, edgeSource }));

  return { ok: problems.length === 0, problems };
}

function main() {
  for (const [label, file] of [
    ['变种 Cookie 规范', COOKIE_SPEC],
    ['Go 切换端点', FRONTEND_SWITCH_GO],
    ['默认版回退提示', WEB_FALLBACK],
    ['边缘编译器', EDGE_COMPILER],
  ]) {
    if (!existsSync(file)) {
      console.error(`变种 Cookie 门禁失败：找不到${label} ${file}`);
      process.exit(1);
    }
  }
  const res = checkVariantsCookie({
    cookieSpecText: readFileSync(COOKIE_SPEC, 'utf8'),
    goSource: readFileSync(FRONTEND_SWITCH_GO, 'utf8'),
    webFallbackSource: readFileSync(WEB_FALLBACK, 'utf8'),
    edgeSource: readFileSync(EDGE_COMPILER, 'utf8'),
  });
  if (!res.ok) {
    console.error('变种 Cookie 门禁失败：');
    for (const p of res.problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log('变种 Cookie 单一出处门禁通过');
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main();
}
