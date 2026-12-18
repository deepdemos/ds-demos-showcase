// 旧站文件分类规则：私有路径守卫、排除/隔离规则、流式越界引用扫描。
//
// 规则是“拒绝优先”：文件名/内容命中疑似项就隔离，绝不让它进入公开作品载荷；
// 只有明确允许的相对路径普通文件才能作为作品/封面/缩略图导出。
import fs from 'node:fs/promises';
import path from 'node:path';

const EXCLUDED_DIR_REASONS = new Map([
  ['sessions', 'session-trail'],
  ['session', 'session-trail'],
  ['session_logs', 'session-trail'],
  ['trajectories', 'session-trail'],
  ['traces', 'session-trail'],
  ['backups', 'backup'],
  ['backup', 'backup'],
  ['downloads', 'temp-download'],
  ['download', 'temp-download'],
  ['tmp', 'temp-download'],
  ['temp', 'temp-download'],
  ['cache', 'temp-download'],
  ['.cache', 'temp-download'],
  ['__MACOSX', 'unrelated'],
  ['.git', 'unrelated'],
]);

const EXCLUDED_FILE_RULES = [
  { pattern: /\.(tmp|part|crdownload)$/i, reason: 'temp-download' },
  { pattern: /\.download\.zip$/i, reason: 'temp-download' },
  { pattern: /(\.bak|\.orig|\.old|\.swp|~)$/i, reason: 'backup' },
  { pattern: /(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini)$/i, reason: 'unrelated' },
];

const LOG_PATTERN = /\.log(\.\d+)?$/i;
const EXECUTABLE_PATTERN = /\.(exe|dll|so|dylib|bat|cmd|ps1|sh|com|scr|msi|jar|class)$/i;
const SENSITIVE_NAME_PATTERN =
  /(^|\/)(\.env(\.[^/]*)?|\.npmrc|\.netrc|\.git-credentials|id_rsa(\.pub)?|id_ed25519(\.pub)?|authorized_keys|credentials(\.[^/]+)?|secrets?(\.[^/]+)?|[^/]+\.(pem|key|p12|pfx|jks|keystore))$/i;

const TEXT_EXTENSIONS = new Set([
  '.html',
  '.htm',
  '.css',
  '.less',
  '.scss',
  '.sass',
  '.js',
  '.mjs',
  '.cjs',
  '.jsx',
  '.ts',
  '.tsx',
  '.vue',
  '.json',
  '.map',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.conf',
  '.cfg',
  '.svg',
  '.xml',
  '.webmanifest',
  '.txt',
  '.md',
]);

/** 把数据库里的相对路径规范化成 posix 形式；绝对路径、盘符、.. 越界一律返回 null。 */
export function normalizeRelativePath(raw) {
  if (typeof raw !== 'string' || !raw || raw.includes('\0')) return null;
  const slashed = raw.replaceAll('\\', '/');
  if (slashed.startsWith('/') || slashed.startsWith('//') || /^[A-Za-z]:/.test(slashed)) return null;
  const parts = slashed.split('/').filter((part) => part !== '' && part !== '.');
  if (parts.length === 0 || parts.some((part) => part === '..')) return null;
  return parts.join('/');
}

export function excludedDirReason(name) {
  return EXCLUDED_DIR_REASONS.get(String(name).toLowerCase()) ?? null;
}

export function classifyTopLevelEntry(name) {
  return (
    excludedDirReason(name) ??
    EXCLUDED_FILE_RULES.find((rule) => rule.pattern.test(name))?.reason ??
    'unrelated'
  );
}

export function excludedFileReason(relPath) {
  const base = path.posix.basename(relPath);
  for (const rule of EXCLUDED_FILE_RULES) {
    if (rule.pattern.test(base)) return rule.reason;
  }
  return null;
}

export function isTextLike(relPath) {
  return TEXT_EXTENSIONS.has(path.posix.extname(relPath).toLowerCase());
}

export function hasPrivateKeyMarker(head) {
  return /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/.test(head.toString('utf8'));
}

export function hasExecutableMagic(head) {
  if (!head || head.length < 2) return false;
  if (head[0] === 0x4d && head[1] === 0x5a) return true; // PE / DOS
  if (head.length >= 4) {
    if (head.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))) return true; // ELF
    const hex = head.subarray(0, 4).toString('hex');
    // Mach-O 32/64 与 fat binary
    if (['feedface', 'feedfacf', 'cefaedfe', 'cffaedfe', 'cafebabe'].includes(hex)) return true;
  }
  return false;
}

/** 按文件名 + 头部魔数/关键词给出静态分类；未命中返回 null（再由越界引用扫描决定）。 */
export function classifyByNameAndHeader(relPath, head) {
  const base = path.posix.basename(relPath);
  if (SENSITIVE_NAME_PATTERN.test(relPath) || hasPrivateKeyMarker(head)) {
    return { kind: 'sensitive-config', reason: 'sensitive-config' };
  }
  if (EXECUTABLE_PATTERN.test(base) || hasExecutableMagic(head)) {
    return { kind: 'executable', reason: 'executable-file' };
  }
  if (LOG_PATTERN.test(base)) {
    return { kind: 'log', reason: 'log-file' };
  }
  return null;
}

/** 旧栈 cover_url / cover_thumb_url → 存储相对路径；外部 URL 不联网抓取，记为缺失异常。 */
export function normalizeMediaReference(raw) {
  if (typeof raw !== 'string') return { invalid: true };
  const value = raw.trim();
  if (!value) return null;
  if (/^(?:https?:)?\/\//i.test(value)) return { external: true, raw: value };
  const withoutQuery = value.split(/[?#]/, 1)[0];
  const normalized = normalizeRelativePath(withoutQuery.replace(/^\/+/, ''));
  if (!normalized) return { invalid: true, raw: value };
  return { storageRel: normalized, raw: value };
}

const SKIP_SCHEMES = /^(?:#|data:|https?:|mailto:|javascript:|blob:|about:|tel:)/i;
const REFERENCE_PATTERNS = [
  /(?:src|href|action|poster|data)\s*=\s*["']([^"']+)["']/gi,
  /url\(\s*["']?([^"')]+)["']?\s*\)/gi,
  /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?["']([^"']+)["']/gi,
  /\b(?:fetch|importScripts|new\s+Worker)\s*\(\s*["']([^"']+)["']/gi,
  /(?:^|[\s"'(=,:])((?:\.\.[\\/])[^\s"'`<>)]*)/gm,
  /(?:^|[\s"'(=,:])((?:file:[\\/]{2,}|[A-Za-z]:[\\/]|\\\\[^\s"'`<>)]*)[^\s"'`<>)]*)/gm,
];

function decodeIfPossible(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function referenceEscapes(fileRel, rawRef) {
  const ref = rawRef.trim();
  if (!ref || SKIP_SCHEMES.test(ref)) return null;
  if (/^(?:file:|[A-Za-z]:[\\/]|\\\\)/i.test(ref)) return ref;
  if (ref.startsWith('/')) return null; // 站内根相对路径由作品目录根承载，不是越界
  const withoutQuery = decodeIfPossible(ref.split(/[?#]/, 1)[0]).replaceAll('\\', '/');
  if (!withoutQuery) return null;
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(fileRel), withoutQuery));
  if (resolved === '..' || resolved.startsWith('../') || resolved.startsWith('/')) return ref;
  return null;
}

function scanReferencesInto(relWithinWork, text, found) {
  for (const pattern of REFERENCE_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      const ref = match[1];
      if (!ref) continue;
      const escaping = referenceEscapes(relWithinWork, ref);
      if (escaping) found.add(escaping.slice(0, 200));
      if (found.size >= 10) return;
    }
  }
}

const DELIMITERS = ' \t\r\n"\'`<>),;[]';
const MAX_CARRY_CHARS = 64 * 1024;

/**
 * 流式越界引用扫描器：按块喂入文本，只保留最后一小段未闭合文本跨块检查，
 * 因此 >2 MiB 的 HTML/JS/CSS/JSON 也不会因大小被静默跳过。
 */
export function createOutOfBoundsScanner(relWithinWork) {
  const found = new Set();
  let carry = '';
  const remember = (text) => {
    scanReferencesInto(relWithinWork, text, found);
    if (found.size >= 10) carry = '';
  };
  return {
    update(chunk) {
      if (!chunk) return;
      const data = carry + chunk;
      let cut = -1;
      for (let i = data.length - 1; i >= 0; i -= 1) {
        if (DELIMITERS.includes(data[i])) {
          cut = i + 1;
          break;
        }
      }
      if (cut === -1) {
        if (data.length > MAX_CARRY_CHARS) {
          remember(data);
          carry = '';
        } else {
          carry = data;
        }
        return;
      }
      remember(data.slice(0, cut));
      carry = found.size >= 10 ? '' : data.slice(cut);
      if (carry.length > MAX_CARRY_CHARS) {
        remember(carry);
        carry = '';
      }
    },
    finish() {
      if (carry) remember(carry);
      carry = '';
      return [...found].slice(0, 10);
    },
  };
}

/** 小段文本的便捷入口；文件扫描使用 createOutOfBoundsScanner 流式读取。 */
export function findOutOfBoundsReferences(relWithinWork, text) {
  const scanner = createOutOfBoundsScanner(relWithinWork);
  scanner.update(text);
  return scanner.finish();
}

async function realTarget(target) {
  let current = path.resolve(target);
  const suffix = [];
  for (;;) {
    try {
      const real = await fs.realpath(current);
      return suffix.length ? path.join(real, ...suffix) : real;
    } catch (err) {
      if (!err || (err.code !== 'ENOENT' && err.code !== 'ENOTDIR')) throw err;
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(target);
      suffix.unshift(path.basename(current));
      current = parent;
    }
  }
}

function isSameOrInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function hasPublicSegments(target) {
  const segments = path.resolve(target).toLowerCase().split(/[\\/]+/).filter(Boolean);
  return segments.some(
    (segment, index) =>
      segment === '.git' ||
      (index > 0 &&
        segment === 'web' &&
        (segments[index + 1] === 'public' || segments[index + 1] === 'dist')),
  );
}

async function insideGitWorktree(real) {
  let current = real;
  for (;;) {
    try {
      await fs.lstat(path.join(current, '.git'));
      return true;
    } catch (err) {
      if (!err || (err.code !== 'ENOENT' && err.code !== 'ENOTDIR')) throw err;
    }
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

/**
 * 统一的真实路径守卫：解析 symlink/junction 后拒绝仓库工作树（含 .git）、
 * 公开静态目录（web/public、web/dist）、旧站存储目录与旧站数据库目录。
 */
export async function assertPrivateLocation({ target, label, worksRoot, sqlitePath }) {
  if (typeof target !== 'string' || !target) throw new Error(`${label}未提供`);
  const resolved = await realTarget(target);
  if (hasPublicSegments(resolved)) {
    throw new Error(`${label}不能位于 .git 或公开静态目录（web/public、web/dist 等）：${target}`);
  }
  if (await insideGitWorktree(resolved)) {
    throw new Error(`${label}不能位于仓库工作树内（含 .git 的检出目录）：${target}`);
  }
  if (worksRoot) {
    const realWorks = await realTarget(worksRoot);
    if (isSameOrInside(realWorks, resolved)) {
      throw new Error(`${label}不能位于旧站存储目录内（不得把导出写进旧站/公开目录）`);
    }
  }
  if (sqlitePath) {
    const realDbDir = await realTarget(path.dirname(path.resolve(sqlitePath)));
    if (isSameOrInside(realDbDir, resolved)) {
      throw new Error(`${label}不能位于旧站数据库目录内`);
    }
  }
  return resolved;
}
