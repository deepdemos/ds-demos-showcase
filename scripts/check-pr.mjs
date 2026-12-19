#!/usr/bin/env node
// PR 门禁：必须关联 issue、标题类型单一、改动文件数不超限；字段缺失时 fail-closed。
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

// 只限文件数，不限行数：行数是「可 review 性」的间接代理，被生成物证明过不可靠。
// 「单个文件多大」由 scripts/check-file-size.mjs 管（>500 警告，>800 失败）。
export const MAX_CHANGED_FILES = 20;
export const DOCS_PREFIX = 'docs/';
// 生成物不计入文件数：改一次契约必然重生成 Go 与 TS 两份产物，谁写都一样。
// 它们不靠人眼 review——CI 会重新生成并 `git diff --exit-code`，不一致直接红。
// 名单只放「整目录都是机器产物」的地方；往这里加路径 = 声明该目录不再手写。
export const GENERATED_PREFIXES = [
  'backend/internal/api/', // oapi-codegen：契约 → Go
  'backend/internal/store/', // sqlc：查询 → Go
  'web/src/api/gen/', // orval：契约 → TypeScript
];
// 第三方按需分片字体（如 MiSans unicode-range .woff2 分片）：
// 每个字重拆成上百个二进制分片，不是手写源码，无法按 20 文件硬拆 PR。
// 只豁免该目录下的 `.woff2` 二进制分片本身；同目录许可、说明、样式或任何其他扩展名仍计入手写预算。
export const VENDORED_FONT_PREFIX = 'web/public/archive/fonts/';
const TITLE_PATTERN = /^(feat|fix|refactor|docs|chore|test|perf|build|ci)(\([A-Za-z0-9.-]+\))?!?: \S.*/;
// 只认明确的关联动词：裸 `issue #N` 不算；提及式（如行内代码）由正文预处理剥离。
const ISSUE_PATTERN = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|refs?)\s*[:：]?\s*#[1-9]\d*\b/i;
const DOC = 'docs/development-workflow.md';

/** 全部改动都在 docs/ 下才算纯文档 PR；空列表或含越界段一律按「不是纯文档」处理（fail-closed）。 */
export function isDocsOnly(files) {
  return (
    Array.isArray(files) &&
    files.length > 0 &&
    files.every(
      (file) =>
        typeof file === 'string' &&
        file.startsWith(DOCS_PREFIX) &&
        !file.split('/').includes('..'),
    )
  );
}

export function isGeneratedFile(path) {
  return typeof path === 'string' && GENERATED_PREFIXES.some((prefix) => path.startsWith(prefix));
}

export function isVendoredFontShard(path) {
  return (
    typeof path === 'string' &&
    path.startsWith(VENDORED_FONT_PREFIX) &&
    path.endsWith('.woff2') &&
    !path.split('/').includes('..')
  );
}

/** 把一条改动记录统一成路径字符串（清单里带不带行数都接受）。 */
function toPath(entry) {
  if (typeof entry === 'string') return entry;
  if (entry && typeof entry.path === 'string') return entry.path;
  return null;
}

/** 只数「人写的」文件：生成物与受限目录内的第三方字体分片不进预算。 */
export function handwrittenFiles(files) {
  const paths = (Array.isArray(files) ? files : []).map(toPath).filter(Boolean);
  const isExempt = (path) => isGeneratedFile(path) || isVendoredFontShard(path);
  const hand = paths.filter((path) => !isExempt(path));
  return {
    files: hand.length,
    skipped: paths.filter((path) => isExempt(path)),
  };
}

/**
 * 核对改动清单与事件、抓取前后 PR 版本快照是否来自同一提交：
 * 并发 push / 重跑时事件里的 head SHA 与 changed_files 可能和实时抓取的清单错配，
 * 必须在分页抓取前后各取一次快照并全部对齐；任何漂移都明确失败。
 */
export function validateFileListSnapshot(pr, files, snapshot) {
  const errors = [];
  const eventHeadSha = typeof pr?.head?.sha === 'string' ? pr.head.sha.trim() : '';
  if (!eventHeadSha) {
    errors.push('PR payload 缺少 head SHA，无法核对改动清单版本，门禁失败。');
    return errors;
  }
  const isSnapshot = (value) =>
    value &&
    typeof value === 'object' &&
    typeof value.head_sha === 'string' &&
    value.head_sha.trim().length > 0 &&
    Number.isInteger(value.changed_files) &&
    value.changed_files >= 0;
  const before = snapshot?.before;
  const after = snapshot?.after;
  if (!isSnapshot(before) || !isSnapshot(after)) {
    errors.push('PR 版本快照缺少有效的 head SHA 或 changed_files，无法核对改动清单版本，门禁失败。');
    return errors;
  }
  if (before.head_sha !== after.head_sha) {
    errors.push(
      `PR 版本在抓取改动清单前后发生变化（head SHA ${before.head_sha} → ${after.head_sha}），清单不可信，门禁失败。`,
    );
  }
  if (before.head_sha !== eventHeadSha || after.head_sha !== eventHeadSha) {
    errors.push(
      `PR head SHA 与事件快照不一致（事件 ${eventHeadSha}，抓取前 ${before.head_sha}，抓取后 ${after.head_sha}），版本漂移，门禁失败。`,
    );
  }
  if (before.changed_files !== after.changed_files) {
    errors.push(
      `PR 改动数在抓取改动清单前后发生变化（${before.changed_files} → ${after.changed_files}），门禁失败。`,
    );
  }
  if (
    before.changed_files !== pr.changed_files ||
    after.changed_files !== pr.changed_files ||
    files.length !== before.changed_files
  ) {
    errors.push(
      `PR 改动数不一致（事件 ${pr.changed_files}，抓取前 ${before.changed_files}，抓取后 ${after.changed_files}，清单 ${files.length}），版本漂移或清单截断，门禁失败。`,
    );
  }
  return errors;
}

export function validatePullRequest(pr, snapshot) {
  const errors = [];
  const title = typeof pr.title === 'string' ? pr.title : '';
  const rawBody = typeof pr.body === 'string' ? pr.body : '';
  // 关联只看正文：围栏代码块、缩进代码块、行内代码与 HTML 注释里的关键字都不算。
  const body = rawBody
    .replace(/```[\s\S]*?```/g, '')
    .replace(/^ {4}.*$/gm, '')
    .replace(/(?<!`)(`+)(?!`)[^\n]*?(?<!`)\1(?!`)/g, '')
    .replace(/<!--[\s\S]*?-->/g, '');

  if (!TITLE_PATTERN.test(title)) {
    errors.push('PR 标题必须是 Conventional Commits（单一类型），例如 "feat(scope): 描述"。');
  }
  if (!ISSUE_PATTERN.test(body)) {
    errors.push('PR 必须关联 issue：在描述中使用 "Closes #123"、"Fixes #123" 或 "Refs #123"。');
  }

  // CI 必须先按完整分页拉全清单，再在这里与 GitHub 报告的总数核对；
  // 请求失败、清单缺失、截断或数量不一致都不能按部分结果放行。
  if (!Array.isArray(pr.files)) {
    errors.push('PR payload 缺少改动文件清单（files），无法核对完整变更，门禁失败。');
    return errors;
  }
  if (!Number.isInteger(pr.changed_files) || pr.changed_files < 0) {
    errors.push('PR payload 缺少 changed_files，无法核对完整变更规模，门禁失败。');
    return errors;
  }
  const paths = pr.files.map(toPath).filter(Boolean);
  if (paths.length !== pr.files.length) {
    errors.push('改动文件清单包含无法识别的条目，无法核对完整变更，门禁失败。');
    return errors;
  }
  const seen = new Set();
  const duplicates = new Set();
  for (const filePath of paths) {
    if (seen.has(filePath)) duplicates.add(filePath);
    seen.add(filePath);
  }
  if (duplicates.size > 0) {
    const sample = [...duplicates].slice(0, 3).join('、');
    errors.push(
      `改动文件清单包含重复路径（${sample}${duplicates.size > 3 ? ' 等' : ''}），不能以重复项抵消总数，门禁失败。`,
    );
    return errors;
  }
  if (paths.length !== pr.changed_files) {
    errors.push(
      `改动文件清单不完整（可能被分页截断或与 GitHub 不一致）：读取到 ${paths.length} 个，GitHub 报告 changed_files=${pr.changed_files} 个，门禁失败。`,
    );
    return errors;
  }
  if (snapshot) {
    const snapshotErrors = validateFileListSnapshot(pr, paths, snapshot);
    if (snapshotErrors.length > 0) {
      errors.push(...snapshotErrors);
      return errors;
    }
  }

  if (isDocsOnly(paths)) {
    return errors;
  }

  const counted = handwrittenFiles(paths).files;
  if (counted > MAX_CHANGED_FILES) {
    errors.push(`PR 手写部分改动 ${counted} 个文件，超过 ${MAX_CHANGED_FILES} 个文件上限，请拆分。`);
  }
  return errors;
}

/**
 * 从 changed-files 清单读取：每行一个 JSON 字符串（`gh api --paginate .../pulls/<n>/files?per_page=100 --jq '.[].filename | @json'`）。
 * 文件名可以合法地包含换行、竖线、首尾空格等字符，裸路径按行/竖线切分会截断或拆错条目；
 * JSON 字符串转义后每行可逆地对应一个完整文件名。格式非法或不是字符串时抛错，由 main fail-closed。
 * symlink 与二进制同样是普通路径（git 的 A/M/R 与 `-` 行数标记不会出现在这里）。
 */
export function parseChangedFiles(text) {
  const files = [];
  const lines = String(text).split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].endsWith('\r') ? lines[i].slice(0, -1) : lines[i];
    if (line === '') continue;
    let value;
    try {
      value = JSON.parse(line);
    } catch {
      throw new Error(`改动文件清单第 ${i + 1} 行不是合法的 JSON 字符串，无法安全解析文件名`);
    }
    if (typeof value !== 'string') {
      throw new Error(`改动文件清单第 ${i + 1} 行不是文件名字符串`);
    }
    files.push(value);
  }
  return files;
}

function readChangedFiles(file) {
  return parseChangedFiles(fs.readFileSync(file, 'utf8'));
}

function readSnapshot(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function main() {
  if (!process.env.GITHUB_EVENT_PATH) {
    console.log('pr-guard skipped: GITHUB_EVENT_PATH is not set (local run)');
    return;
  }
  const event = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const pr = event.pull_request;
  if (!pr) {
    console.log('pr-guard skipped: not a pull_request event');
    return;
  }

  const listFile = process.env.CHANGED_FILES_PATH ?? 'changed-files.txt';
  let files;
  try {
    files = readChangedFiles(listFile);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.log(`::error::无法读取改动文件清单 ${listFile}（${reason}），拒绝按部分结果放行。`);
    console.error(`pr-guard failed (1). 处理指引：先读 ${DOC}。`);
    process.exit(1);
  }
  const beforeSnapshotFile = process.env.PR_SNAPSHOT_BEFORE_PATH;
  const afterSnapshotFile = process.env.PR_SNAPSHOT_AFTER_PATH;
  let snapshot;
  try {
    if (!beforeSnapshotFile || !afterSnapshotFile) {
      throw new Error('缺少 PR_SNAPSHOT_BEFORE_PATH / PR_SNAPSHOT_AFTER_PATH');
    }
    snapshot = {
      before: readSnapshot(beforeSnapshotFile),
      after: readSnapshot(afterSnapshotFile),
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.log(`::error::无法读取 PR 版本快照（${reason}），拒绝按可能错配的改动清单放行。`);
    console.error(`pr-guard failed (1). 处理指引：先读 ${DOC}。`);
    process.exit(1);
  }
  const errors = validatePullRequest({ ...pr, files }, snapshot);
  if (errors.length > 0) {
    for (const error of errors) console.log(`::error::${error}`);
    console.error(`pr-guard failed (${errors.length}). 处理指引：先读 ${DOC}。`);
    process.exit(1);
  }

  const size = handwrittenFiles(files);
  const scope = isDocsOnly(files) ? 'docs-only（豁免规模上限）' : 'code';
  const skipped = size.skipped.length > 0 ? ` · 生成物/字体分片 ${size.skipped.length} 个不计入` : '';
  const lines = pr.additions + pr.deletions;
  console.log(
    `pr-guard ok: "${pr.title}" · ${scope} · ${size.files} files${skipped} · ${lines} lines（仅记录，不限） · issue linked`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
