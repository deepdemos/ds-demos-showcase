import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { handwrittenFiles, validatePullRequest } from './check-pr.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PR_SCRIPT = path.join(ROOT, 'scripts', 'check-pr.mjs');

/** 跑真实的 check-pr.mjs 子进程：事件与清单走 main() 实际读取的两个环境变量。 */
function runPrGuard({
  title,
  body,
  files = ['backend/main.go'],
  additions = 1,
  deletions = 1,
  changedFiles = files.length,
  writeManifest = true,
}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-guard-pages-'));
  try {
    const eventPath = path.join(dir, 'event.json');
    const listPath = path.join(dir, 'changed-files.txt');
    fs.writeFileSync(
      eventPath,
      JSON.stringify({
        pull_request: { title, body, additions, deletions, changed_files: changedFiles },
      }),
    );
    if (writeManifest) fs.writeFileSync(listPath, files.join('\n'));
    return spawnSync(process.execPath, [PR_SCRIPT], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, GITHUB_EVENT_PATH: eventPath, CHANGED_FILES_PATH: listPath },
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const GENERATED_FILE_BUILDERS = [
  (n) => `backend/internal/api/generated_${n}.gen.go`,
  (n) => `backend/internal/store/generated_${n}.sql.go`,
  (n) => `web/src/api/gen/generated_${n}.ts`,
];

/** 按页造真实分页形态：每页 total 条，其中前 handwritten 条为手写源码。 */
function buildPagedFiles(pageSpecs) {
  const pages = [];
  let hand = 0;
  let generated = 0;
  for (const { total, handwritten } of pageSpecs) {
    const page = [];
    for (let i = 0; i < total; i += 1) {
      if (i < handwritten) {
        page.push(`backend/internal/domain/demo/hand_${hand}.go`);
        hand += 1;
      } else {
        page.push(GENERATED_FILE_BUILDERS[generated % GENERATED_FILE_BUILDERS.length](generated));
        generated += 1;
      }
    }
    pages.push(page);
  }
  return pages;
}

test('PR 门禁：#795 分页形态（312 文件，逐页手写 14/0/2/12，共 28）必须看到全部手写文件', () => {
  const pages = buildPagedFiles([
    { total: 100, handwritten: 14 },
    { total: 100, handwritten: 0 },
    { total: 100, handwritten: 2 },
    { total: 12, handwritten: 12 },
  ]);
  const allFiles = pages.flat();
  assert.equal(allFiles.length, 312);
  assert.equal(handwrittenFiles(allFiles).files, 28);

  const fullErrors = validatePullRequest({
    title: 'feat(web): 站内反馈表',
    body: 'Refs #522',
    files: allFiles,
    changed_files: 312,
  });
  assert.ok(
    fullErrors.some((error) => error.includes('28') && error.includes('文件上限')),
    fullErrors.join('; '),
  );

  // 事故现场：gh pr view --json files 只返回第一页（100 个，手写 14 个），GitHub 总数却是 312。
  const truncated = runPrGuard({
    title: 'feat(web): 站内反馈表',
    body: 'Refs #522',
    files: pages[0],
    changedFiles: 312,
  });
  assert.equal(truncated.status, 1, truncated.stdout + truncated.stderr);
  assert.match(truncated.stdout, /::error::.*清单/);
  assert.match(truncated.stdout, /100/);
  assert.match(truncated.stdout, /312/);
  assert.doesNotMatch(truncated.stdout, /pr-guard ok/);
});

test('PR 门禁：第 20/21 个手写文件跨页边界', () => {
  const atLimit = buildPagedFiles([
    { total: 100, handwritten: 19 },
    { total: 100, handwritten: 1 },
  ]).flat();
  assert.equal(atLimit.length, 200);
  assert.equal(handwrittenFiles(atLimit).files, 20);
  assert.deepEqual(
    validatePullRequest({
      title: 'feat(api): 跨页合法改动',
      body: 'Refs #861',
      files: atLimit,
      changed_files: 200,
    }),
    [],
  );

  const overLimit = buildPagedFiles([
    { total: 100, handwritten: 19 },
    { total: 100, handwritten: 2 },
  ]).flat();
  assert.equal(overLimit.length, 200);
  assert.equal(handwrittenFiles(overLimit).files, 21);
  const errors = validatePullRequest({
    title: 'feat(api): 跨页超限改动',
    body: 'Refs #861',
    files: overLimit,
    changed_files: 200,
  });
  assert.ok(
    errors.some((error) => error.includes('21') && error.includes('文件上限')),
    errors.join('; '),
  );
});

test('PR 门禁：分页混合三个生成目录与字体分片时只统计手写文件', () => {
  const pageOne = buildPagedFiles([{ total: 100, handwritten: 19 }])[0];
  const generated = Array.from({ length: 97 }, (_, i) =>
    [
      `backend/internal/api/generated_p2_${i}.gen.go`,
      `backend/internal/store/generated_p2_${i}.sql.go`,
      `web/src/api/gen/generated_p2_${i}.ts`,
    ][i % 3],
  );
  const pageTwo = [
    'web/src/features/page2-hand.tsx',
    ...generated,
    'web/public/archive/fonts/misans-webfont-4.3.1/regular/0.woff2',
    'web/public/archive/fonts/misans-webfont-4.3.1/regular/1.woff2',
  ];
  assert.equal(pageTwo.length, 100);
  const allFiles = [...pageOne, ...pageTwo];
  const size = handwrittenFiles(allFiles);
  assert.equal(allFiles.length, 200);
  assert.equal(size.files, 20);
  assert.equal(size.skipped.length, 180);
  assert.deepEqual(
    validatePullRequest({
      title: 'feat(api): 混合生成物',
      body: 'Refs #861',
      files: allFiles,
      changed_files: 200,
    }),
    [],
  );
});

test('PR 门禁：清单读取失败、截断或数量不一致必须明确失败', () => {
  const readFailed = runPrGuard({
    title: 'feat: 描述',
    body: 'Closes #47',
    files: ['backend/main.go', 'web/src/a.ts'],
    changedFiles: 2,
    writeManifest: false,
  });
  assert.equal(readFailed.status, 1, readFailed.stdout + readFailed.stderr);
  assert.match(readFailed.stdout, /::error::.*清单/);
  assert.doesNotMatch(readFailed.stdout, /pr-guard ok/);

  const truncated = runPrGuard({
    title: 'feat: 描述',
    body: 'Closes #47',
    files: ['backend/main.go'],
    changedFiles: 5,
  });
  assert.equal(truncated.status, 1, truncated.stdout + truncated.stderr);
  assert.match(truncated.stdout, /::error::.*清单/);
  assert.match(truncated.stdout, /1/);
  assert.match(truncated.stdout, /5/);
  assert.doesNotMatch(truncated.stdout, /pr-guard ok/);

  const extra = runPrGuard({
    title: 'feat: 描述',
    body: 'Closes #47',
    files: ['backend/a.go', 'backend/b.go', 'backend/c.go'],
    changedFiles: 2,
  });
  assert.equal(extra.status, 1, extra.stdout + extra.stderr);
  assert.match(extra.stdout, /::error::.*清单/);
  assert.doesNotMatch(extra.stdout, /pr-guard ok/);
});

test('PR 门禁：纯文档完整分页豁免规模上限，但清单截断仍失败', () => {
  const docsFiles = [
    ...Array.from({ length: 100 }, (_, i) => `docs/guide_${i}.md`),
    ...Array.from({ length: 5 }, (_, i) => `docs/more_${i}.md`),
  ];
  assert.equal(docsFiles.length, 105);
  const ok = runPrGuard({
    title: 'docs(model): 文档整理',
    body: 'Refs #861',
    files: docsFiles,
  });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /docs-only/);

  const truncated = runPrGuard({
    title: 'docs(model): 文档整理',
    body: 'Refs #861',
    files: docsFiles.slice(0, 100),
    changedFiles: 105,
  });
  assert.equal(truncated.status, 1, truncated.stdout + truncated.stderr);
  assert.match(truncated.stdout, /::error::.*清单/);
  assert.doesNotMatch(truncated.stdout, /pr-guard ok/);
});
