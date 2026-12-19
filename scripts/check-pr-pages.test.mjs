import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { handwrittenFiles, parseChangedFiles, validatePullRequest } from './check-pr.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PR_SCRIPT = path.join(ROOT, 'scripts', 'check-pr.mjs');

/** 按 CI 生产者的格式写清单：`gh api --jq '.[].filename | @json'` 每行一个 JSON 字符串。 */
function buildManifest(files) {
  return files.length > 0 ? `${files.map((file) => JSON.stringify(file)).join('\n')}\n` : '';
}

/** 跑真实的 check-pr.mjs 子进程：事件与清单走 main() 实际读取的两个环境变量。 */
function runPrGuard({
  title,
  body,
  files = ['backend/main.go'],
  additions = 1,
  deletions = 1,
  changedFiles = files.length,
  headSha = 'a'.repeat(40),
  beforeHeadSha = headSha,
  afterHeadSha = headSha,
  beforeChangedFiles = changedFiles,
  afterChangedFiles = changedFiles,
  manifest = buildManifest(files),
  writeManifest = true,
  writeSnapshots = true,
}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-guard-pages-'));
  try {
    const eventPath = path.join(dir, 'event.json');
    const listPath = path.join(dir, 'changed-files.txt');
    const beforeSnapshotPath = path.join(dir, 'pr-snapshot-before.json');
    const afterSnapshotPath = path.join(dir, 'pr-snapshot-after.json');
    fs.writeFileSync(
      eventPath,
      JSON.stringify({
        pull_request: {
          title,
          body,
          additions,
          deletions,
          changed_files: changedFiles,
          head: { sha: headSha },
        },
      }),
    );
    if (writeManifest) fs.writeFileSync(listPath, manifest);
    if (writeSnapshots) {
      fs.writeFileSync(
        beforeSnapshotPath,
        JSON.stringify({ head_sha: beforeHeadSha, changed_files: beforeChangedFiles }),
      );
      fs.writeFileSync(
        afterSnapshotPath,
        JSON.stringify({ head_sha: afterHeadSha, changed_files: afterChangedFiles }),
      );
    }
    return spawnSync(process.execPath, [PR_SCRIPT], {
      cwd: ROOT,
      encoding: 'utf8',
      env: {
        ...process.env,
        GITHUB_EVENT_PATH: eventPath,
        CHANGED_FILES_PATH: listPath,
        PR_SNAPSHOT_BEFORE_PATH: beforeSnapshotPath,
        PR_SNAPSHOT_AFTER_PATH: afterSnapshotPath,
      },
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

test('PR 门禁：changed_files 缺失或非整数输入必须失败', () => {
  const base = { title: 'feat: 描述', body: 'Closes #47', files: ['backend/main.go'] };
  const invalidInputs = [
    ['缺失', undefined],
    ['null', null],
    ['字符串数字', '1'],
    ['小数', 1.5],
    ['NaN', NaN],
    ['Infinity', Infinity],
    ['负数', -1],
  ];
  for (const [label, changedFiles] of invalidInputs) {
    const pr =
      changedFiles === undefined ? base : { ...base, changed_files: changedFiles };
    const errors = validatePullRequest(pr);
    assert.ok(
      errors.some((error) => error.includes('changed_files')),
      `${label}: ${errors.join('; ')}`,
    );
  }
  assert.deepEqual(validatePullRequest({ ...base, changed_files: 1 }), []);
});

test('PR 门禁：文件名含换行、竖线或首尾空格时按 JSON 行完整保留', () => {
  const files = [
    'backend/line\nbreak.go',
    'backend/pipe|name.go',
    'web/public/archive/fonts/foo.woff2|not-a-shard.txt',
    'docs/带 空格.md',
    ' backend/leading-space.go',
  ];
  const manifest = buildManifest(files);
  assert.deepEqual(parseChangedFiles(manifest), files);
  const size = handwrittenFiles(files);
  assert.equal(size.files, files.length);
  assert.equal(size.skipped.length, 0);

  const malformed = runPrGuard({
    title: 'feat: 描述',
    body: 'Closes #47',
    files,
    manifest: files.join('\n'),
  });
  assert.equal(malformed.status, 1, malformed.stdout + malformed.stderr);
  assert.match(malformed.stdout, /::error::.*清单/);
  assert.doesNotMatch(malformed.stdout, /pr-guard ok/);
});

test('PR 门禁：含换行与竖线的文件名仍计入手写文件并受上限约束', () => {
  const files = [
    ...Array.from({ length: 19 }, (_, i) => `backend/f${i}.go`),
    'backend/line\nbreak.go',
    'web/public/archive/fonts/foo.woff2|not-a-shard.txt',
  ];
  const result = runPrGuard({
    title: 'feat: 描述',
    body: 'Closes #47',
    files,
  });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /手写部分改动 21 个文件/);
  assert.doesNotMatch(result.stdout, /清单不完整/);

  const ok = runPrGuard({
    title: 'feat: 描述',
    body: 'Closes #47',
    files: ['backend/line\nbreak.go', 'backend/pipe|name.go'],
  });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /pr-guard ok/);
});

test('PR 门禁：清单须与事件 head SHA 和 changed_files 的同版本快照一致', () => {
  const files = ['backend/a.go', 'web/src/b.ts'];
  const ok = runPrGuard({
    title: 'feat: 描述',
    body: 'Closes #47',
    files,
    headSha: 'head-a',
  });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /pr-guard ok/);

  const afterDrift = runPrGuard({
    title: 'feat: 描述',
    body: 'Closes #47',
    files,
    headSha: 'head-a',
    beforeHeadSha: 'head-a',
    afterHeadSha: 'head-b',
  });
  assert.equal(afterDrift.status, 1, afterDrift.stdout + afterDrift.stderr);
  assert.match(afterDrift.stdout, /::error::.*(版本|head SHA)/);
  assert.doesNotMatch(afterDrift.stdout, /pr-guard ok/);

  const eventStale = runPrGuard({
    title: 'feat: 描述',
    body: 'Closes #47',
    files,
    headSha: 'head-old',
    beforeHeadSha: 'head-new',
    afterHeadSha: 'head-new',
  });
  assert.equal(eventStale.status, 1, eventStale.stdout + eventStale.stderr);
  assert.match(eventStale.stdout, /::error::.*(版本|head SHA)/);
  assert.doesNotMatch(eventStale.stdout, /pr-guard ok/);

  const countDrift = runPrGuard({
    title: 'feat: 描述',
    body: 'Closes #47',
    files,
    headSha: 'head-a',
    beforeChangedFiles: files.length,
    afterChangedFiles: files.length + 1,
  });
  assert.equal(countDrift.status, 1, countDrift.stdout + countDrift.stderr);
  assert.match(countDrift.stdout, /::error::.*(changed_files|版本)/);
  assert.doesNotMatch(countDrift.stdout, /pr-guard ok/);

  const eventCountDrift = runPrGuard({
    title: 'feat: 描述',
    body: 'Closes #47',
    files,
    headSha: 'head-a',
    beforeChangedFiles: files.length + 1,
    afterChangedFiles: files.length + 1,
  });
  assert.equal(eventCountDrift.status, 1, eventCountDrift.stdout + eventCountDrift.stderr);
  assert.match(eventCountDrift.stdout, /::error::.*(changed_files|版本)/);
  assert.doesNotMatch(eventCountDrift.stdout, /pr-guard ok/);

  const missingSnapshots = runPrGuard({
    title: 'feat: 描述',
    body: 'Closes #47',
    files,
    writeSnapshots: false,
  });
  assert.equal(missingSnapshots.status, 1, missingSnapshots.stdout + missingSnapshots.stderr);
  assert.match(missingSnapshots.stdout, /::error::.*快照/);
  assert.doesNotMatch(missingSnapshots.stdout, /pr-guard ok/);
});

test('PR 门禁：重复文件路径不能抵消总数绕过手写上限', () => {
  const files = [
    ...Array.from({ length: 19 }, (_, i) => `backend/f${i}.go`),
    'backend/internal/api/generated.gen.go',
    'backend/internal/api/generated.gen.go',
  ];
  const errors = validatePullRequest({
    title: 'feat: 描述',
    body: 'Closes #47',
    files,
    changed_files: files.length,
  });
  assert.ok(errors.some((error) => error.includes('重复')), errors.join('; '));

  const result = runPrGuard({
    title: 'feat: 描述',
    body: 'Closes #47',
    files,
    headSha: 'head-a',
  });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /::error::.*重复/);
  assert.doesNotMatch(result.stdout, /pr-guard ok/);
});
