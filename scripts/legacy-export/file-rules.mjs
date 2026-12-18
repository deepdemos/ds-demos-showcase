// 旧站文件分类规则：排除什么、隔离什么、什么算越界引用。
//
// 规则是“拒绝优先”：文件名/内容命中疑似项就隔离，绝不让它进入公开作品载荷；
// 只有明确允许的相对路径普通文件才能作为作品/封面/缩略图导出。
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
  '.js',
  '.mjs',
  '.cjs',
  '.json',
  '.svg',
  '.xml',
  '.webmanifest',
  '.txt',
  '.md',
]);

export const MAX_SCAN_TEXT_BYTES = 2 * 1024 * 1024;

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
  return excludedDirReason(name) ?? ((EXCLUDED_FILE_RULES.find((rule) => rule.pattern.test(name))?.reason) ?? 'unrelated');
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

const SKIP_SCHEMES = /^(?:#|data:|https?:|mailto:|javascript:|blob:|about:|tel:)/i;
const REFERENCE_PATTERNS = [
  /(?:src|href|action|poster|data)\s*=\s*["']([^"']+)["']/gi,
  /url\(\s*["']?([^"')]+)["']?\s*\)/gi,
  /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?["']([^"']+)["']/gi,
  /\b(?:fetch|importScripts|new\s+Worker)\s*\(\s*["']([^"']+)["']/gi,
  /(?:^|[\s"'(=,:])((?:\.\.[\\/])[^\s"'`<>)]*)/gm,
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

/**
 * 扫描文本里的引用，返回逃出该作品 files/ 根目录的引用（绝对本机路径/file:// 也算）。
 * 用于把“越界引用”的文件整体隔离，而不是只改路径后继续导出。
 */
export function findOutOfBoundsReferences(relWithinWork, text) {
  const found = new Set();
  for (const pattern of REFERENCE_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      const ref = match[1];
      if (!ref) continue;
      const escaping = referenceEscapes(relWithinWork, ref);
      if (escaping) found.add(escaping.slice(0, 200));
      if (found.size >= 10) return [...found];
    }
  }
  return [...found];
}
