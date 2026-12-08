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

function extractGoConst(source, name) {
  const m = source.match(new RegExp(`\\b${name}\\s*=\\s*"([^"]+)"`));
  return m ? m[1] : null;
}

function extractGoIntConst(source, name) {
  const m = source.match(new RegExp(`\\b${name}\\s*=\\s*(\\d+)`));
  return m ? Number(m[1]) : null;
}

export function checkVariantsCookie({ cookieSpecText, goSource }) {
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

  return { ok: problems.length === 0, problems };
}

function main() {
  for (const [label, file] of [
    ['变种 Cookie 规范', COOKIE_SPEC],
    ['Go 切换端点', FRONTEND_SWITCH_GO],
  ]) {
    if (!existsSync(file)) {
      console.error(`变种 Cookie 门禁失败：找不到${label} ${file}`);
      process.exit(1);
    }
  }
  const res = checkVariantsCookie({
    cookieSpecText: readFileSync(COOKIE_SPEC, 'utf8'),
    goSource: readFileSync(FRONTEND_SWITCH_GO, 'utf8'),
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
