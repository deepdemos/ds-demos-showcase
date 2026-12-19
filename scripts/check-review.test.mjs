import assert from 'node:assert/strict';
import { test } from 'node:test';

// 用命名空间导入而不是具名导入：补测试先于修复时，尚未导出的 runReviewGuard
// 只会让对应用例失败，不会让整个测试文件在模块链接阶段就起不来。
import * as guard from './check-review.mjs';

const HEAD = '2026-12-18T00:00:00Z';
const BEFORE_HEAD = '2026-12-17T23:59:59Z';
const AFTER_HEAD = '2026-12-18T00:00:01Z';
const AUTHOR = 'alice';
const REVIEWER = 'bob';
const VALID_BODY = [
  '## 审查结论',
  '无阻断项。',
  '',
  '## 结论落地',
  '共 1 条。',
  '- F1 独立评审有结论 → gate: scripts/check-review.mjs',
].join('\n');

// 事故现场（#794 / #862）：作者只提交了自己的 COMMENTED 评审，pr-guard 却放行。
function review(overrides = {}) {
  return {
    state: 'COMMENTED',
    body: VALID_BODY,
    submitted_at: AFTER_HEAD,
    user: { login: REVIEWER },
    ...overrides,
  };
}

function pr(overrides = {}) {
  return { head: { sha: 'head-sha' }, user: { login: AUTHOR }, ...overrides };
}

function commit(date = HEAD) {
  return { commit: { committer: { date }, author: { date } } };
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function fakeGitHub({
  prPayload = pr(),
  commitPayload = commit(),
  reviewPages = [[review()]],
  prNumber = '42',
  calls = [],
} = {}) {
  const pages = Array.isArray(reviewPages[0]) ? reviewPages : [reviewPages];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const parsed = new URL(url);
    const base = `/repos/deepdemos/ds-demos-showcase/pulls/${prNumber}`;
    if (parsed.pathname === base) return jsonResponse(prPayload);
    if (parsed.pathname === `${base}/reviews`) {
      const page = Number(parsed.searchParams.get('page') ?? '1');
      return jsonResponse(pages[page - 1] ?? []);
    }
    if (parsed.pathname.startsWith('/repos/deepdemos/ds-demos-showcase/commits/')) {
      return jsonResponse(commitPayload);
    }
    return jsonResponse({ message: 'not found' }, 404);
  };
  return { fetchImpl, calls };
}

async function runGuard(fetchImpl, overrides = {}) {
  return guard.runReviewGuard({
    token: 'test-token',
    repository: 'deepdemos/ds-demos-showcase',
    prNumber: '42',
    fetchImpl,
    ...overrides,
  });
}

test('review 锁回归（#862）：只有作者自评不能通过', () => {
  const selfReview = review({ user: { login: AUTHOR } });
  assert.equal(guard.hasReviewComment([selfReview], HEAD, AUTHOR), false);
  assert.equal(guard.latestReview([selfReview], HEAD, AUTHOR), null);
});

test('review 锁：非作者的有效评审通过（COMMENTED / APPROVED / CHANGES_REQUESTED）', () => {
  // 不强制 APPROVE 门槛；CHANGES_REQUESTED 仍是有效独立评审记录，但 runReviewGuard 会直接阻断合并（#864）。
  for (const state of ['COMMENTED', 'APPROVED', 'CHANGES_REQUESTED']) {
    const r = review({ state });
    assert.equal(guard.hasReviewComment([r], HEAD, AUTHOR), true, state);
    assert.equal(guard.latestReview([r], HEAD, AUTHOR), r, state);
  }
});

test('review 锁：推送后旧评审过期（含恰好等于最新 commit 时间）', () => {
  for (const submittedAt of [BEFORE_HEAD, HEAD]) {
    const stale = review({ submitted_at: submittedAt });
    assert.equal(guard.hasReviewComment([stale], HEAD, AUTHOR), false, submittedAt);
    assert.equal(guard.latestReview([stale], HEAD, AUTHOR), null, submittedAt);
  }
});

test('review 锁：缺少或非法 submitted_at 的评审被拒绝', () => {
  // 原 checks.test.mjs 用例的明确形态：没有提交时间的评审无法证明晚于最新 commit。
  // 这里带上可确认的非作者身份，确保拒绝原因就是缺少 submitted_at。
  const noSubmittedAt = {
    state: 'COMMENTED',
    body: VALID_BODY,
    user: { login: REVIEWER },
  };
  assert.equal(guard.hasReviewComment([noSubmittedAt], HEAD, AUTHOR), false);
  assert.equal(guard.latestReview([noSubmittedAt], HEAD, AUTHOR), null);
  // 原用例的「无提交时间 + 无 head 时间」双缺失形态也保留。
  assert.equal(guard.hasReviewComment([noSubmittedAt], undefined, AUTHOR), false);
  // 原用例的裸对象形态（连 user 都没有）同样拒绝。
  assert.equal(guard.hasReviewComment([{ state: 'COMMENTED', body: VALID_BODY }], HEAD, AUTHOR), false);
  // null 或无法解析的时间同样不能算提交。
  assert.equal(guard.hasReviewComment([review({ submitted_at: null })], HEAD, AUTHOR), false);
  assert.equal(
    guard.hasReviewComment([review({ submitted_at: 'not-a-date' })], HEAD, AUTHOR),
    false,
  );
});

test('review 锁：已撤销、待提交与未知状态的评审都不算', () => {
  for (const state of ['DISMISSED', 'PENDING', 'UNKNOWN']) {
    const r = review({ state });
    assert.equal(guard.hasReviewComment([r], HEAD, AUTHOR), false, state);
    assert.equal(guard.latestReview([r], HEAD, AUTHOR), null, state);
  }
});

test('review 锁：身份无法确认的评审不能充当独立评审', () => {
  // 评审缺少 user.login（已注销账号、伪数据或接口缺字段）→ 无法确认是谁。
  assert.equal(guard.hasReviewComment([review({ user: null })], HEAD, AUTHOR), false);
  assert.equal(guard.hasReviewComment([review({ user: {} })], HEAD, AUTHOR), false);
  // PR 作者身份缺失 → 无法证明任何评审不是作者，fail-closed。
  assert.equal(guard.hasReviewComment([review()], HEAD, undefined), false);
  assert.equal(guard.hasReviewComment([review()], HEAD, ''), false);
  // GitHub 登录名大小写不敏感：大小写不同仍是同一作者。
  assert.equal(guard.hasReviewComment([review({ user: { login: 'ALICE' } })], HEAD, AUTHOR), false);
});

test('review 锁：正文不足 10 字符不算有效评审', () => {
  assert.equal(guard.hasReviewComment([review({ body: 'LGTM' })], HEAD, AUTHOR), false);
  assert.equal(guard.hasReviewComment([review({ body: '   \n  ' })], HEAD, AUTHOR), false);
});

test('review 锁：非法时间或空列表 fail-closed', () => {
  assert.equal(guard.hasReviewComment([], HEAD, AUTHOR), false);
  assert.equal(guard.hasReviewComment([review()], undefined, AUTHOR), false);
  assert.equal(guard.hasReviewComment([review()], 'not-a-date', AUTHOR), false);
  assert.equal(guard.hasReviewComment(undefined, HEAD, AUTHOR), false);
});

test('review 锁：作者随后自评不覆盖独立评审的有效结论', () => {
  const independent = review();
  const laterAuthor = review({
    user: { login: AUTHOR },
    submitted_at: '2026-12-18T02:00:00Z',
    body: '作者补充说明：这条 review 没有结论落地段落。',
  });
  assert.equal(guard.latestReview([independent, laterAuthor], HEAD, AUTHOR), independent);
  assert.equal(guard.hasReviewComment([independent, laterAuthor], HEAD, AUTHOR), true);
});

test('review 锁 runReviewGuard：作者自评不能放行', async () => {
  const { fetchImpl } = fakeGitHub({ reviewPages: [[review({ user: { login: AUTHOR } })]] });
  const result = await runGuard(fetchImpl);
  assert.equal(result.ok, false);
  assert.match(result.reason, /作者/);
});

test('review 锁 runReviewGuard：有效独立评审放行并报告评审者', async () => {
  const { fetchImpl } = fakeGitHub();
  const result = await runGuard(fetchImpl);
  assert.equal(result.ok, true);
  assert.equal(result.review.user.login, REVIEWER);
  assert.match(result.message, /非作者独立 review/);
});

test('review 锁 runReviewGuard：推送前或已撤销的评审不能放行', async () => {
  const stale = await runGuard(
    fakeGitHub({ reviewPages: [[review({ submitted_at: BEFORE_HEAD })]] }).fetchImpl,
  );
  assert.equal(stale.ok, false);
  assert.match(stale.reason, /早于最新 commit/);

  const dismissed = await runGuard(
    fakeGitHub({ reviewPages: [[review({ state: 'DISMISSED' })]] }).fetchImpl,
  );
  assert.equal(dismissed.ok, false);
  assert.match(dismissed.reason, /撤销/);
});

test('review 锁 runReviewGuard：评审缺少 submitted_at 不能放行', async () => {
  const noSubmittedAt = { state: 'COMMENTED', body: VALID_BODY, user: { login: REVIEWER } };
  const result = await runGuard(fakeGitHub({ reviewPages: [[noSubmittedAt]] }).fetchImpl);
  assert.equal(result.ok, false);
  assert.match(result.reason, /有效 review/);
});

test('review 锁 runReviewGuard：作者随后评论不覆盖他人的有效结论', async () => {
  const independent = review();
  const laterAuthor = review({
    user: { login: AUTHOR },
    submitted_at: '2026-12-18T02:00:00Z',
    body: '作者回复：无新增问题，这条没有结论落地段落。',
  });
  const result = await runGuard(fakeGitHub({ reviewPages: [[independent, laterAuthor]] }).fetchImpl);
  assert.equal(result.ok, true);
  assert.equal(result.review.user.login, REVIEWER);

  // 作者后补的「结论」即使指向不存在的测试，也不能取代独立评审的结论。
  const bogusAuthorConclusions = review({
    user: { login: AUTHOR },
    submitted_at: '2026-12-18T03:00:00Z',
    body: '## 结论落地\n共 1 条。\n- F1 伪造 → test: TestDoesNotExistFor862',
  });
  const second = await runGuard(
    fakeGitHub({ reviewPages: [[independent, bogusAuthorConclusions]] }).fetchImpl,
  );
  assert.equal(second.ok, true);
  assert.equal(second.review.user.login, REVIEWER);
});

test('review 锁 runReviewGuard：独立评审结论没落地不放行，作者结论不能补救', async () => {
  const invalidIndependent = review({
    body: '## 审查结论\n发现一个阻断项，但没有写结论落地段落。',
  });
  const authorFix = review({
    user: { login: AUTHOR },
    submitted_at: '2026-12-18T04:00:00Z',
  });
  const result = await runGuard(
    fakeGitHub({ reviewPages: [[invalidIndependent, authorFix]] }).fetchImpl,
  );
  assert.equal(result.ok, false);
  assert.ok(result.conclusionProblems.length > 0);
  assert.ok(result.conclusionProblems.some((problem) => problem.includes('结论落地')));
});

test('review 锁（#864）：后续普通非作者短评不挤掉已有有效评审', async () => {
  const earlyValid = review();
  const laterComment = review({
    user: { login: 'carol' },
    submitted_at: '2026-12-18T05:00:00Z',
    body: '## 审查结论\n补充意见：这条普通评论没有结论落地段落。',
  });
  assert.equal(guard.latestReview([earlyValid, laterComment], HEAD, AUTHOR), earlyValid);
  const result = await runGuard(
    fakeGitHub({ reviewPages: [[earlyValid, laterComment]] }).fetchImpl,
  );
  assert.equal(result.ok, true);
  assert.equal(result.review.user.login, REVIEWER);
  assert.equal(result.review.submitted_at, AFTER_HEAD);
  assert.equal(result.conclusionProblems.length, 0);

  const shortComment = review({
    user: { login: 'dave' },
    submitted_at: '2026-12-18T06:00:00Z',
    body: '同意。',
  });
  const withShort = await runGuard(
    fakeGitHub({ reviewPages: [[earlyValid, laterComment, shortComment]] }).fetchImpl,
  );
  assert.equal(withShort.ok, true);
  assert.equal(withShort.review.user.login, REVIEWER);
  assert.equal(withShort.review.submitted_at, AFTER_HEAD);
});

test('review 锁（#864）：新的阻断评审不能被较早有效评审掩盖', async () => {
  const earlyValid = review();
  const blocking = review({
    user: { login: 'carol' },
    state: 'CHANGES_REQUESTED',
    submitted_at: '2026-12-18T05:00:00Z',
    body: '## 审查结论\n存在阻断项，请先修复再合并。',
  });
  const result = await runGuard(
    fakeGitHub({ reviewPages: [[earlyValid, blocking]] }).fetchImpl,
  );
  assert.equal(result.ok, false);
  assert.match(result.reason, /CHANGES_REQUESTED|阻断|修改/);

  const blockingWithConclusions = review({
    user: { login: 'carol' },
    state: 'CHANGES_REQUESTED',
    submitted_at: '2026-12-18T05:00:00Z',
    body: `${VALID_BODY}\n阻断项：请先修复。`,
  });
  const second = await runGuard(
    fakeGitHub({ reviewPages: [[earlyValid, blockingWithConclusions]] }).fetchImpl,
  );
  assert.equal(second.ok, false);
  assert.match(second.reason, /CHANGES_REQUESTED|阻断|修改/);
});

test('review 锁（#864）：后到的撤销评审不能被较早有效评审忽略', async () => {
  const earlyValid = review();
  const dismissedLater = review({
    user: { login: 'carol' },
    state: 'DISMISSED',
    submitted_at: '2026-12-18T05:00:00Z',
  });
  const result = await runGuard(
    fakeGitHub({ reviewPages: [[earlyValid, dismissedLater]] }).fetchImpl,
  );
  assert.equal(result.ok, false);
  assert.match(result.reason, /撤销|DISMISSED/);
});

test('review 锁（#864）：新评审结论格式错误不能被跳过', async () => {
  const earlyValid = review();
  const malformedLater = review({
    user: { login: 'carol' },
    submitted_at: '2026-12-18T05:00:00Z',
    body: [
      '## 审查结论',
      '补充意见。',
      '',
      '## 结论落地',
      '共 2 条。',
      '- F1 只写了一条 → gate: scripts/check-review.mjs',
    ].join('\n'),
  });
  const result = await runGuard(
    fakeGitHub({ reviewPages: [[earlyValid, malformedLater]] }).fetchImpl,
  );
  assert.equal(result.ok, false);
  assert.equal(result.review.user.login, 'carol');
  assert.equal(result.review.submitted_at, '2026-12-18T05:00:00Z');
  assert.ok(result.conclusionProblems.some((problem) => problem.includes('声明共 2 条')));
});

test('review 锁（#864）：历史 DISMISSED 不覆盖最新非作者评审状态的提示', async () => {
  const historicalDismissed = review({
    user: { login: 'carol' },
    state: 'DISMISSED',
    submitted_at: '2026-12-17T00:00:00Z',
  });
  const latestStale = review({
    user: { login: 'dave' },
    submitted_at: BEFORE_HEAD,
    body: '旧提交上的独立评审意见。',
  });
  const staleResult = await runGuard(
    fakeGitHub({ reviewPages: [[historicalDismissed, latestStale]] }).fetchImpl,
  );
  assert.equal(staleResult.ok, false);
  assert.match(staleResult.reason, /早于最新 commit/);
  assert.doesNotMatch(staleResult.reason, /撤销/);

  const pendingLatest = review({
    user: { login: 'dave' },
    state: 'PENDING',
    submitted_at: AFTER_HEAD,
  });
  const pendingResult = await runGuard(
    fakeGitHub({ reviewPages: [[historicalDismissed, pendingLatest]] }).fetchImpl,
  );
  assert.equal(pendingResult.ok, false);
  assert.match(pendingResult.reason, /PENDING|尚未提交/);
  assert.doesNotMatch(pendingResult.reason, /撤销/);
});

test('review 锁 runReviewGuard：处理评审分页，第 2 页的独立评审也能发现', async () => {
  const page1 = Array.from({ length: 100 }, (_, i) =>
    review({
      user: { login: AUTHOR },
      submitted_at: `2026-12-18T00:01:${String(i % 60).padStart(2, '0')}Z`,
      body: `作者自己的评审说明第 ${i} 条。`,
    }),
  );
  const page2 = [review()];
  const { fetchImpl, calls } = fakeGitHub({ reviewPages: [page1, page2] });
  const result = await runGuard(fetchImpl);
  assert.equal(result.ok, true);
  assert.equal(result.review.user.login, REVIEWER);
  const reviewCalls = calls.filter((call) => new URL(call.url).pathname.endsWith('/pulls/42/reviews'));
  assert.equal(reviewCalls.length, 2);
  assert.equal(new URL(reviewCalls[0].url).searchParams.get('per_page'), '100');
  assert.equal(new URL(reviewCalls[1].url).searchParams.get('page'), '2');
});

test('review 锁 runReviewGuard：评审分页超过 100 页上限时 fail-closed', async () => {
  const fullPage = Array.from({ length: 100 }, (_, i) =>
    review({
      user: { login: AUTHOR },
      submitted_at: `2026-12-18T00:01:${String(i % 60).padStart(2, '0')}Z`,
      body: `分页占位评审第 ${i} 条。`,
    }),
  );
  // 101 页都有数据：第 100 页仍是满页，门禁必须拒绝继续翻下一页，而不是静默截断。
  const pages = Array.from({ length: 101 }, () => fullPage);
  const { fetchImpl, calls } = fakeGitHub({ reviewPages: pages });
  await assert.rejects(() => runGuard(fetchImpl), /分页超过 100 页上限/);
  const reviewCalls = calls.filter((call) => new URL(call.url).pathname.endsWith('/pulls/42/reviews'));
  assert.equal(reviewCalls.length, 100);
});

test('review 锁 runReviewGuard：PR 作者身份或评审身份缺失不放行', async () => {
  const noPrAuthor = await runGuard(fakeGitHub({ prPayload: pr({ user: null }) }).fetchImpl);
  assert.equal(noPrAuthor.ok, false);
  assert.match(noPrAuthor.reason, /身份/);

  const noReviewer = await runGuard(
    fakeGitHub({ reviewPages: [[review({ user: null })]] }).fetchImpl,
  );
  assert.equal(noReviewer.ok, false);
  assert.match(noReviewer.reason, /身份/);
});

test('review 锁 runReviewGuard：API 错误、分页响应异常与缺少凭据都 fail-closed', async () => {
  const failingFetch = async () => new Response('boom', { status: 500 });
  await assert.rejects(() => runGuard(failingFetch), /返回 500/);

  const nonArrayFetch = async (url) => {
    const parsed = new URL(url);
    const prefix = '/repos/deepdemos/ds-demos-showcase';
    if (parsed.pathname === `${prefix}/pulls/42`) return jsonResponse(pr());
    if (parsed.pathname.startsWith(`${prefix}/commits/`)) return jsonResponse(commit());
    return jsonResponse({ message: 'not an array' });
  };
  await assert.rejects(() => runGuard(nonArrayFetch), /数组/);

  await assert.rejects(
    () =>
      guard.runReviewGuard({
        token: '',
        repository: 'deepdemos/ds-demos-showcase',
        prNumber: '42',
        fetchImpl: async () => {
          throw new Error('不该发请求');
        },
      }),
    /GH_TOKEN/,
  );
});

// 事故现场（#862 追加验收，e5a9423e）：同一提交上同一位独立评审人先 CHANGES_REQUESTED，
// 后提交带完整有效结论的 APPROVED；历史阻断记录仍把合法批准拦了下来。
const LATER = '2026-12-18T05:00:00Z';
const REQUEST_CHANGES_BODY = '## 审查结论\n存在阻断项，请先修复再合并。';

test('review 锁（#862 追加）：同一评审人先要求修改、后提交有效批准可解除本人阻断', async () => {
  const requestChanges = review({
    state: 'CHANGES_REQUESTED',
    submitted_at: AFTER_HEAD,
    body: REQUEST_CHANGES_BODY,
  });
  const approved = review({ state: 'APPROVED', submitted_at: LATER });
  const result = await runGuard(
    fakeGitHub({ reviewPages: [[requestChanges, approved]] }).fetchImpl,
  );
  assert.equal(result.ok, true, result.reason ?? '');
  assert.equal(result.review.state, 'APPROVED');
  assert.equal(result.review.user.login, REVIEWER);
  assert.equal(result.conclusionProblems.length, 0);

  // 同一评审人之后再次要求修改，仍然阻断。
  const reblocked = review({
    state: 'CHANGES_REQUESTED',
    submitted_at: '2026-12-18T06:00:00Z',
    body: '## 审查结论\n批准后复看又发现阻断项，请再修复。',
  });
  const third = await runGuard(
    fakeGitHub({ reviewPages: [[requestChanges, approved, reblocked]] }).fetchImpl,
  );
  assert.equal(third.ok, false);
  assert.match(third.reason, /CHANGES_REQUESTED|阻断|修改/);
});

test('review 锁（#862 追加）：批准不能解除其他评审人的阻断', async () => {
  const carolBlocks = review({
    user: { login: 'carol' },
    state: 'CHANGES_REQUESTED',
    submitted_at: AFTER_HEAD,
    body: REQUEST_CHANGES_BODY,
  });
  const bobApproves = review({ state: 'APPROVED', submitted_at: LATER });
  const byOther = await runGuard(
    fakeGitHub({ reviewPages: [[carolBlocks, bobApproves]] }).fetchImpl,
  );
  assert.equal(byOther.ok, false);
  assert.match(byOther.reason, /CHANGES_REQUESTED|阻断|修改/);
  assert.equal(byOther.review.user.login, 'carol');

  const carolSelfApproves = review({
    user: { login: 'carol' },
    state: 'APPROVED',
    submitted_at: LATER,
  });
  const blockedAgain = review({
    user: { login: 'carol' },
    state: 'CHANGES_REQUESTED',
    submitted_at: '2026-12-18T06:00:00Z',
    body: '## 审查结论\n重新审查后仍存在阻断项。',
  });
  const daveApproves = review({
    user: { login: 'dave' },
    state: 'APPROVED',
    submitted_at: '2026-12-18T07:00:00Z',
  });
  const otherPerson = await runGuard(
    fakeGitHub({ reviewPages: [[carolBlocks, carolSelfApproves, blockedAgain, daveApproves]] })
      .fetchImpl,
  );
  assert.equal(otherPerson.ok, false);
  assert.match(otherPerson.reason, /CHANGES_REQUESTED|阻断|修改/);
  assert.equal(otherPerson.review.user.login, 'carol');
});

test('review 锁（#862 追加）：短评、空批准、无效结论、撤销、作者自评与过期批准不能解除阻断', async () => {
  const blocking = review({ state: 'CHANGES_REQUESTED', body: REQUEST_CHANGES_BODY });
  const mustBlock = async (later, label) => {
    const result = await runGuard(
      fakeGitHub({ reviewPages: [[blocking, later]] }).fetchImpl,
    );
    assert.equal(result.ok, false, label);
    assert.match(result.reason, /CHANGES_REQUESTED|阻断|修改|撤销/, label);
    if (result.review) assert.equal(result.review.user.login, REVIEWER, label);
  };

  // 普通短评不解除阻断。
  await mustBlock(review({ state: 'COMMENTED', submitted_at: LATER }), 'COMMENTED');
  // 空批准（没有结论落地段落）不行。
  await mustBlock(
    review({ state: 'APPROVED', submitted_at: LATER, body: '## 审查结论\n无阻断项，可以合并。' }),
    'empty-approval',
  );
  // 空批准（正文空白或过短）不行。
  await mustBlock(
    review({ state: 'APPROVED', submitted_at: LATER, body: '   ' }),
    'blank-approval',
  );
  // 结论落地段落存在但校验不过（声明数目对不上）的批准不行。
  await mustBlock(
    review({
      state: 'APPROVED',
      submitted_at: LATER,
      body: [
        '## 审查结论',
        '无阻断项。',
        '',
        '## 结论落地',
        '共 2 条。',
        '- F1 只写了一条 → gate: scripts/check-review.mjs',
      ].join('\n'),
    }),
    'invalid-conclusions',
  );
  // 指向不存在测试的批准不行。
  await mustBlock(
    review({
      state: 'APPROVED',
      submitted_at: LATER,
      body: [
        '## 审查结论',
        '无阻断项。',
        '',
        '## 结论落地',
        '共 1 条。',
        '- F1 指向不存在的测试 → test: TestDoesNotExistFor862',
      ].join('\n'),
    }),
    'missing-test',
  );
  // 更晚的撤销评审不行。
  await mustBlock(review({ state: 'DISMISSED', submitted_at: LATER }), 'DISMISSED');
  // 作者自评的批准不行。
  await mustBlock(
    review({ state: 'APPROVED', submitted_at: LATER, user: { login: AUTHOR } }),
    'author-approval',
  );
  // 大于或等于提交时间（同一时刻、更早）的批准不满足「严格更晚」。
  for (const submittedAt of [BEFORE_HEAD, HEAD, AFTER_HEAD]) {
    const result = await runGuard(
      fakeGitHub({
        reviewPages: [[blocking, review({ state: 'APPROVED', submitted_at: submittedAt })]],
      }).fetchImpl,
    );
    assert.equal(result.ok, false, submittedAt);
    assert.match(result.reason, /CHANGES_REQUESTED|阻断|修改/, submittedAt);
  }
  // 提交过期（早于或被之后的 commit 过期）同理：新提交 HEAD 之后的批准才算严格更晚。
  const staleApproval = await runGuard(
    fakeGitHub({
      commitPayload: commit('2026-12-18T06:00:00Z'),
      reviewPages: [[blocking, review({ state: 'APPROVED', submitted_at: LATER })]],
    }).fetchImpl,
  );
  assert.equal(staleApproval.ok, false);
  // 批准缺少可解析的提交时间，无法证明严格更晚，不能解除阻断。
  await mustBlock(
    review({ state: 'APPROVED', submitted_at: undefined }),
    'missing-submitted-at',
  );
  // 原阻断记录本身缺少提交时间：无法证明批准严格更晚，按 fail-closed 继续阻断。
  const timelessBlocking = review({
    state: 'CHANGES_REQUESTED',
    submitted_at: undefined,
    body: REQUEST_CHANGES_BODY,
  });
  const timeless = await runGuard(
    fakeGitHub({
      reviewPages: [[timelessBlocking, review({ state: 'APPROVED', submitted_at: LATER })]],
    }).fetchImpl,
  );
  assert.equal(timeless.ok, false);
});

test('review 锁（#862 追加）：跨页的本人批准可解除前一页的阻断，跨页的他人阻断不受影响', async () => {
  // 第 1 页满 100 条：最后一条是本人阻断，第 2 页是本人有效批准。
  const page1 = Array.from({ length: 100 }, (_, i) =>
    review({
      user: { login: AUTHOR },
      submitted_at: `2026-12-18T00:01:${String(i % 60).padStart(2, '0')}Z`,
      body: `作者自己的评审说明第 ${i} 条。`,
    }),
  );
  page1[99] = review({ state: 'CHANGES_REQUESTED', body: REQUEST_CHANGES_BODY });
  const page2 = [review({ state: 'APPROVED', submitted_at: LATER })];
  const resolved = await runGuard(fakeGitHub({ reviewPages: [page1, page2] }).fetchImpl);
  assert.equal(resolved.ok, true, resolved.reason ?? '');
  assert.equal(resolved.review.state, 'APPROVED');

  // 跨页的他人阻断：第 2 页的本人批准不能解除。
  const otherPage2 = [
    review({ state: 'APPROVED', submitted_at: LATER }),
    review({
      user: { login: 'carol' },
      state: 'CHANGES_REQUESTED',
      submitted_at: '2026-12-18T06:00:00Z',
      body: REQUEST_CHANGES_BODY,
    }),
  ];
  const blocked = await runGuard(fakeGitHub({ reviewPages: [page1, otherPage2] }).fetchImpl);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.review.user.login, 'carol');
});

test('review 锁（#862 追加）：不要求强制批准，仅普通有效评审在没有阻断时仍放行', async () => {
  const result = await runGuard(
    fakeGitHub({ reviewPages: [[review({ state: 'COMMENTED' })]] }).fetchImpl,
  );
  assert.equal(result.ok, true);
  assert.equal(result.review.state, 'COMMENTED');
});
