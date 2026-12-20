#!/usr/bin/env node
// review 锁：PR 上必须有非 PR 作者提交、晚于最新 commit 的有效 review 评论，
// 且最新独立 review 的结论已落地。作者自评、最新提交前、已撤销或身份无法确认的评审不算。
// 不确定的问题必须先 ask，不允许在 review 里默认作者假设。
import { pathToFileURL } from 'node:url';

import { HEADING, checkConclusions } from './review-conclusions.mjs';

export const MIN_REVIEW_BODY = 10;
export const REVIEWS_PER_PAGE = 100;
// 只有「已提交且未被撤销」的评审状态算数：DISMISSED 已被撤销，PENDING 尚未提交；
// 其余未知状态一律 fail-closed（不在白名单里）。
const REVIEW_STATES = new Set(['COMMENTED', 'APPROVED', 'CHANGES_REQUESTED']);
const API_BASE = 'https://api.github.com';
// GitHub 评审每页最多 100 条；超过 100 页（1 万条评审）按异常 fail-closed，避免死循环。
const MAX_REVIEW_PAGES = 100;
const DOC = 'docs/development-workflow.md';

function normalizeLogin(login) {
  return typeof login === 'string' ? login.trim().toLowerCase() : '';
}

function reviewLogin(review) {
  return normalizeLogin(review?.user?.login);
}

/** 评审是否由「身份可确认且不是 PR 作者」的账号提交；任一侧身份缺失都不算独立（fail-closed）。 */
export function isIndependentReview(review, prAuthorLogin) {
  const author = normalizeLogin(prAuthorLogin);
  const reviewer = reviewLogin(review);
  return author.length > 0 && reviewer.length > 0 && reviewer !== author;
}

function isSubmittedAfterHead(review, headTime) {
  if (!REVIEW_STATES.has(review?.state)) return false;
  const submittedAt = Date.parse(review?.submitted_at ?? '');
  return Number.isFinite(submittedAt) && submittedAt > headTime;
}

function hasMinimumBody(review) {
  return typeof review?.body === 'string' && review.body.trim().length >= MIN_REVIEW_BODY;
}

function reviewTime(review) {
  return Date.parse(review?.submitted_at ?? '');
}

/** 无法比较提交时间时保留接口返回顺序（GitHub 按提交时间升序返回），避免未带时间的记录被忽略。 */
function latestBySubmittedAt(reviews) {
  let latest = null;
  for (const review of reviews) {
    if (!latest) {
      latest = review;
      continue;
    }
    const latestTime = reviewTime(latest);
    const candidateTime = reviewTime(review);
    if (Number.isFinite(latestTime) && Number.isFinite(candidateTime)) {
      if (candidateTime >= latestTime) latest = review;
    } else {
      latest = review;
    }
  }
  return latest;
}

function hasConclusionsSection(review) {
  return typeof review?.body === 'string' && HEADING.test(review.body);
}

/**
 * 正式有效批准：同一可辨认非作者账号、晚于最新 commit、正文达标且结论落地校验通过的 APPROVED。
 * 普通短评、空批准、无效结论、已撤销、作者自评或过期的批准都不算。
 */
function isValidApproval(review, headTime, prAuthorLogin) {
  return (
    review?.state === 'APPROVED' &&
    isSubmittedAfterHead(review, headTime) &&
    isIndependentReview(review, prAuthorLogin) &&
    hasMinimumBody(review) &&
    hasConclusionsSection(review) &&
    checkConclusions(review.body ?? '').ok
  );
}

/** 某条 CHANGES_REQUESTED 是否被同一评审人时间严格更晚的有效批准解除。 */
function isClearedByLaterApproval(review, reviews, headTime, prAuthorLogin) {
  const reviewer = reviewLogin(review);
  const blockedAt = reviewTime(review);
  if (!reviewer || !Number.isFinite(blockedAt)) return false;
  return reviews.some(
    (candidate) =>
      reviewLogin(candidate) === reviewer &&
      reviewTime(candidate) > blockedAt &&
      isValidApproval(candidate, headTime, prAuthorLogin),
  );
}

/** 最新一条非作者评审（含已撤销 / 待提交 / 未知状态），用于判定提示与撤销拦截。 */
function latestIndependentReview(reviews, prAuthorLogin) {
  if (!Array.isArray(reviews)) return null;
  return latestBySubmittedAt(reviews.filter((review) => isIndependentReview(review, prAuthorLogin)));
}

/**
 * 取「晚于最新 commit、身份可确认且非 PR 作者」的最新有效 review，用来验正文与结论落地。
 *
 * 作者随后提交的 review 不参与选择，不能用后来的评论覆盖他人的有效结论；
 * 最新提交前、已撤销（DISMISSED）、待提交（PENDING）或缺少 user.login 的记录都不算。
 * 后续没有结论落地段落的普通非作者短评（COMMENTED / APPROVED）不覆盖较早带结论落地的有效评审；
 * 但带结论落地段落（即使格式错误）的新评审、或新的阻断评审（CHANGES_REQUESTED）必须被看到。
 * 登录名按 GitHub 规则大小写不敏感地比较。
 */
export function latestReview(reviews, headCommitDate, prAuthorLogin) {
  const headTime = Date.parse(headCommitDate ?? '');
  const author = normalizeLogin(prAuthorLogin);
  if (!Number.isFinite(headTime) || !Array.isArray(reviews) || !author) return null;
  const eligible = reviews
    .filter(
      (review) =>
        isSubmittedAfterHead(review, headTime) &&
        isIndependentReview(review, author) &&
        hasMinimumBody(review),
    )
    .sort((a, b) => reviewTime(a) - reviewTime(b));
  if (eligible.length === 0) return null;
  for (let i = eligible.length - 1; i >= 0; i -= 1) {
    const review = eligible[i];
    if (review.state === 'CHANGES_REQUESTED' || hasConclusionsSection(review)) return review;
  }
  // 没有任何评审写过结论落地段落时仍取最新一条，让 checkConclusions 报出缺失/格式问题。
  return eligible[eligible.length - 1];
}

/** 是否存在至少一条晚于最新 commit、非 PR 作者提交且正文达标的独立评审。 */
export function hasReviewComment(reviews, headCommitDate, prAuthorLogin) {
  return latestReview(reviews, headCommitDate, prAuthorLogin) !== null;
}

/** 找不到有效独立评审时，按现场形态给出可操作的原因（仍一律失败）。 */
function missingReviewReason(reviews, headCommitDate, prAuthorLogin) {
  const headTime = Date.parse(headCommitDate ?? '');
  const author = normalizeLogin(prAuthorLogin);
  if (!author) {
    return '无法确认 PR 作者身份（缺少 user.login），不能判定评审是否独立，门禁 fail-closed。';
  }
  const list = Array.isArray(reviews) ? reviews : [];
  const latestIndependent = latestIndependentReview(list, author);
  if (latestIndependent) {
    if (latestIndependent.state === 'DISMISSED') {
      return '最新非 PR 作者评审已被撤销（DISMISSED），不能充当独立评审；必须重新提交独立 review。';
    }
    if (REVIEW_STATES.has(latestIndependent.state)) {
      const submittedAt = reviewTime(latestIndependent);
      if (!Number.isFinite(submittedAt)) {
        return `最新非 PR 作者评审缺少可解析的提交时间，不能证明晚于最新 commit；必须提交有效 review（body >=${MIN_REVIEW_BODY} 字符）。`;
      }
      if (submittedAt <= headTime) {
        return '最新独立 review 早于最新 commit，push 后必须重新独立 review。';
      }
      if (!hasMinimumBody(latestIndependent)) {
        return `非 PR 作者的独立评审正文不足 ${MIN_REVIEW_BODY} 字符；必须提交有效独立 review（body >=${MIN_REVIEW_BODY} 字符）。`;
      }
      return `PR 上必须有非 PR 作者提交、晚于最新 commit 的有效 review 评论（body >=${MIN_REVIEW_BODY} 字符）。`;
    }
    if (latestIndependent.state === 'PENDING') {
      return '最新非 PR 作者评审尚未提交（PENDING），不能充当独立评审；必须提交已提交的独立 review。';
    }
    return `最新非 PR 作者评审状态未知（${String(latestIndependent.state ?? '缺失')}），不能充当独立评审，门禁 fail-closed。`;
  }
  const afterHead = list.filter(
    (review) =>
      REVIEW_STATES.has(review?.state) &&
      Number.isFinite(reviewTime(review)) &&
      reviewTime(review) > headTime,
  );
  if (afterHead.some((review) => reviewLogin(review) === author)) {
    return 'PR 上只有作者自己的 review，不能充当独立评审；必须由非 PR 作者提交评审。';
  }
  if (afterHead.some((review) => reviewLogin(review).length === 0)) {
    return 'PR 上存在无法确认身份（缺少 user.login）的 review，不能充当独立评审。';
  }
  return `PR 上必须有非 PR 作者提交、晚于最新 commit 的有效 review 评论（body >=${MIN_REVIEW_BODY} 字符）。`;
}

export function createGitHubClient({
  token,
  repository,
  fetchImpl = globalThis.fetch,
  apiBase = API_BASE,
} = {}) {
  async function requestJson(url) {
    const response = await fetchImpl(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'ds-demos-review-guard',
      },
    });
    if (!response.ok) {
      const pathname = new URL(url).pathname;
      throw new Error(`GitHub API ${pathname} 返回 ${response.status}`);
    }
    return response.json();
  }

  async function get(path) {
    return requestJson(`${apiBase}/repos/${repository}${path}`);
  }

  /** 分页取完整个列表：GitHub 的评审列表按 page 翻页，不能只看第一页。 */
  async function paginate(path, { perPage = REVIEWS_PER_PAGE } = {}) {
    const base = `${apiBase}/repos/${repository}${path}`;
    const sep = base.includes('?') ? '&' : '?';
    const items = [];
    for (let page = 1; page <= MAX_REVIEW_PAGES; page += 1) {
      const data = await requestJson(`${base}${sep}per_page=${perPage}&page=${page}`);
      if (!Array.isArray(data)) throw new Error('GitHub API 分页响应不是数组');
      items.push(...data);
      if (data.length < perPage) return items;
    }
    throw new Error(`GitHub API 分页超过 ${MAX_REVIEW_PAGES} 页上限，门禁 fail-closed。`);
  }

  return { get, paginate };
}

/**
 * 执行一次完整的 review 锁校验，返回结构化结果；API / 配置异常直接抛出（main 打印并 fail-closed）。
 */
export async function runReviewGuard({
  token = process.env.GH_TOKEN,
  repository = process.env.GITHUB_REPOSITORY,
  prNumber = process.env.PR_NUMBER,
  fetchImpl = globalThis.fetch,
  apiBase = API_BASE,
} = {}) {
  if (!token || !repository || !prNumber) {
    throw new Error('GH_TOKEN / GITHUB_REPOSITORY / PR_NUMBER 缺失，门禁 fail-closed。');
  }
  const prId = String(prNumber);
  const api = createGitHubClient({ token, repository, fetchImpl, apiBase });
  const pr = await api.get(`/pulls/${encodeURIComponent(prId)}`);
  const headSha = pr?.head?.sha;
  if (!headSha) throw new Error('无法读取 PR head SHA');
  const commit = await api.get(`/commits/${encodeURIComponent(headSha)}`);
  const headCommitDate = commit?.commit?.committer?.date ?? commit?.commit?.author?.date;
  if (!headCommitDate || !Number.isFinite(Date.parse(headCommitDate))) {
    throw new Error('无法读取最新 commit 时间');
  }
  const reviews = await api.paginate(`/pulls/${encodeURIComponent(prId)}/reviews`);

  const prAuthorLogin = normalizeLogin(pr?.user?.login);
  if (!prAuthorLogin) {
    return {
      ok: false,
      headCommitDate,
      reason: '无法确认 PR 作者身份（缺少 user.login），不能判定评审是否独立，门禁 fail-closed。',
      conclusionProblems: [],
      review: null,
      declared: null,
      landed: 0,
    };
  }

  const headTime = Date.parse(headCommitDate);
  const latestIndependent = latestIndependentReview(reviews, prAuthorLogin);
  if (
    latestIndependent?.state === 'DISMISSED' &&
    (!Number.isFinite(reviewTime(latestIndependent)) || reviewTime(latestIndependent) > headTime)
  ) {
    return {
      ok: false,
      headCommitDate,
      reason: '最新非 PR 作者评审已被撤销（DISMISSED），不能充当独立评审；必须重新提交独立 review。',
      conclusionProblems: [],
      review: null,
      declared: null,
      landed: 0,
    };
  }

  // 新的阻断评审不能被较早的有效评审掩盖：未撤销的 CHANGES_REQUESTED 直接失败。
  const blocking = reviews.filter(
    (review) =>
      review?.state === 'CHANGES_REQUESTED' &&
      isIndependentReview(review, prAuthorLogin) &&
      (!Number.isFinite(reviewTime(review)) || reviewTime(review) > headTime) &&
      !isClearedByLaterApproval(review, reviews, headTime, prAuthorLogin),
  );
  if (blocking.length > 0) {
    return {
      ok: false,
      headCommitDate,
      reason:
        'PR 上存在非 PR 作者提交的阻断评审（CHANGES_REQUESTED，请求修改），不能放行；请解决后重新提交独立 review。',
      conclusionProblems: [],
      review: latestBySubmittedAt(blocking),
      declared: null,
      landed: 0,
    };
  }

  const latest = latestReview(reviews, headCommitDate, prAuthorLogin);
  if (!latest) {
    return {
      ok: false,
      headCommitDate,
      reason: missingReviewReason(reviews, headCommitDate, prAuthorLogin),
      conclusionProblems: [],
      review: null,
      declared: null,
      landed: 0,
    };
  }

  // 时间与独立性对了还不够：结论必须落地。每条发现变成 test / gate / 松点 / 明确不修之一，
  // 「已修」不算——改完就没了，没人能证明它不会再犯。格式见 scripts/review-conclusions.mjs。
  const conclusions = checkConclusions(latest.body ?? '');
  if (!conclusions.ok) {
    return {
      ok: false,
      headCommitDate,
      reason: `PR #${prId} 的独立 review 结论没有落地（${conclusions.problems.length} 条问题）。`,
      conclusionProblems: conclusions.problems,
      review: latest,
      declared: conclusions.declared,
      landed: conclusions.landed,
    };
  }

  return {
    ok: true,
    headCommitDate,
    reason: null,
    conclusionProblems: [],
    review: latest,
    declared: conclusions.declared,
    landed: conclusions.landed,
    message:
      `review-guard ok: PR #${prId} 有晚于 ${headCommitDate} 的非作者独立 review` +
      `（${reviewLogin(latest)}），结论落地 ${conclusions.landed} 条` +
      `${conclusions.declared !== null ? `（声明 ${conclusions.declared}）` : ''}`,
  };
}

async function main() {
  const token = process.env.GH_TOKEN;
  const prNumber = process.env.PR_NUMBER;
  if (!token || !process.env.GITHUB_REPOSITORY || !prNumber) {
    console.error('review-guard failed: GH_TOKEN / GITHUB_REPOSITORY / PR_NUMBER 缺失，门禁 fail-closed。');
    process.exit(1);
  }

  try {
    const result = await runReviewGuard({
      token,
      repository: process.env.GITHUB_REPOSITORY,
      prNumber,
    });
    if (result.ok) {
      console.log(result.message);
      return;
    }
    for (const problem of result.conclusionProblems) console.log(`::error::${problem}`);
    console.log(`::error::${result.reason}`);
    if (result.conclusionProblems.length > 0) {
      console.error(
        `review-guard failed：PR #${prNumber} 的 review 结论没有落地（${result.conclusionProblems.length} 条问题）。`,
      );
      console.error('每条发现三选一：变 test/gate、记进 docs/已知松点.md、或写清为什么不修。');
      console.error(`格式见 ${DOC} 的「review 结论落地」一节。`);
    } else {
      console.error(
        `review-guard failed（最新 commit: ${result.headCommitDate}）。` +
          `处理指引：见 ${DOC}；review 中遇到不确定的问题必须先 ask 用户/负责人，不允许自行假设。`,
      );
    }
    process.exit(1);
  } catch (error) {
    console.error(`review-guard failed: ${error instanceof Error ? error.message : String(error)}`);
    console.error(`处理指引：见 ${DOC}；不确定的问题先 ask，不要自行假设。`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
