import { Link, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { ArchiveSheet } from '@/components/archive-sheet';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui';
import { Page } from '@/components/layout/page';
import { getBenchmark, type BenchmarkDetail, type BenchmarkVersionSummary } from '@/api';
import {
  categoryName,
  categoryNames,
  findBenchmarkSource,
  type BenchmarkSource,
} from '@/content/benchmark-sources';
import { tierLabel } from '@/content/benchmark-tier';
import models from './models-benchmarks.module.css';
import bench from './benchmarks-pages.module.css';

/**
 * 单张基准的详情（模型域 §5.6）。
 *
 * 页面按**陈列档位**分三种形状，而不是所有档位共用一张空表（#573）：
 * - `table`：概述 / 最新版本 / 指标表 / 版本历史 / 口径与来源 —— 我们收了分数，正常陈列；
 * - `cite`：概述 / 引用块 —— **不渲染指标表**，因为源方不允许结构化再发布，写「不收录」并给官方外链与署名；
 * - `link`：概述 / 外链块 —— 连版本历史也不给，这张榜我们没有可陈述的口径。
 *
 * 「口径与来源」（#575）只在 `table` 档加，且只在 `src/content/benchmark-sources.json`
 * 里按 `benchmarkSlug` 找得到这张榜时才有 —— 找不到就整块不渲染：空标题会被读成
 * 「我们说不清」，通用套话等于替上游下结论。
 *
 * 两条口径写在页面上，不写在注释里：
 * - 厂商自报（`self_reported`）单独分组，不进指标表 —— 两种凭据不可比（MODEL-020）。
 * - 区间与样本量缺失就显示 `—`：**不补零、不推断**。
 */

/** 功能小标题（h3，14px/500）。 */
const SUBHEAD_H3 = 'm-0 text-sm font-medium text-[var(--ink-1)]';

/** 带题签的档案附页：全站同一套配方，见 ArchiveSheet。 */
function Sheet({ ear, children }: { ear: string; children: React.ReactNode }) {
  return <ArchiveSheet ear={ear}>{children}</ArchiveSheet>;
}

function formatDay(value: string | null | undefined): string {
  if (!value) return '—';
  return new Date(value).toLocaleDateString('zh-CN');
}

function formatNumber(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100);
}

function formatRange(lower: number | null | undefined, upper: number | null | undefined): string {
  if (lower === null || lower === undefined) return '—';
  if (upper === null || upper === undefined) return '—';
  return formatNumber(lower) + ' – ' + formatNumber(upper);
}

function latestThirdParty(
  versions: BenchmarkVersionSummary[],
): BenchmarkVersionSummary | undefined {
  return versions.find((version) => version.sourceType !== 'self_reported');
}

function OverviewSection({ detail }: { detail: BenchmarkDetail }) {
  return (
    <Sheet ear="概述">
      <dl className={bench.dlGrid + ' m-0'}>
        <div>
          <dt className={bench.dlLabel}>发布方</dt>
          <dd className="m-0 text-[var(--ink-1)]">{detail.publisher || '—'}</dd>
        </div>
        <div>
          <dt className={bench.dlLabel}>方向</dt>
          <dd className="m-0 text-[var(--ink-1)]">{categoryName(detail.category)}</dd>
        </div>
        <div>
          <dt className={bench.dlLabel}>官网</dt>
          <dd className="m-0">
            {detail.homepageUrl ? (
              <a
                href={detail.homepageUrl}
                rel="noreferrer noopener"
                target="_blank"
                className={models.textLink}
              >
                {detail.homepageUrl}
              </a>
            ) : (
              '—'
            )}
          </dd>
        </div>
        <div>
          <dt className={bench.dlLabel}>陈列档位</dt>
          <dd className="m-0 text-[var(--ink-1)]">{tierLabel[detail.displayTier]}</dd>
        </div>
      </dl>
      {detail.attribution || detail.license ? (
        <p className="m-0 mt-3 text-xs text-[var(--ink-4)]">
          {detail.attribution ? '数据来源：' + detail.attribution : ''}
          {detail.attribution && detail.license ? ' · ' : ''}
          {detail.license ? (
            detail.licenseUrl ? (
              <a
                href={detail.licenseUrl}
                rel="noreferrer noopener"
                target="_blank"
                className={models.textLink}
              >
                {detail.license}
              </a>
            ) : (
              detail.license
            )
          ) : (
            ''
          )}
        </p>
      ) : null}
    </Sheet>
  );
}

function LatestVersionSection({ current }: { current: BenchmarkVersionSummary | undefined }) {
  return (
    <Sheet ear="最新版本">
      {current ? (
        <p className={models.mono + ' m-0 text-sm text-[var(--ink-2)]'}>
          {current.version} · {formatDay(current.asOf)} · 参赛{' '}
          {formatNumber(current.participantCount)} ·{' '}
          {current.coverage === 'full' ? '全量覆盖' : '部分覆盖'}
          {current.sourceUrl ? (
            <>
              {' · '}
              <a
                href={current.sourceUrl}
                rel="noreferrer noopener"
                target="_blank"
                className={models.textLink}
              >
                原始榜单
              </a>
            </>
          ) : null}
        </p>
      ) : (
        <p className="m-0 text-sm text-[var(--ink-2)]">还没有第三方版本。</p>
      )}
    </Sheet>
  );
}

function MetricsSection({ metrics }: { metrics: BenchmarkDetail['metrics'] }) {
  return (
    <Sheet ear="指标">
      {metrics.length === 0 ? (
        <p className="m-0 text-sm text-[var(--ink-2)]">这张榜还没有收录分数。</p>
      ) : (
        metrics.map((metric) => (
          <div key={metric.key} className="mt-4 first:mt-0">
            <h3 className={SUBHEAD_H3}>
              {metric.label}
              {metric.isPrimary ? '（主榜）' : ''}
              <span className={models.mono + ' ml-2 text-xs font-normal text-[var(--ink-4)]'}>
                {metric.unit}
              </span>
            </h3>
            {metric.scores.length === 0 ? (
              <p className="m-0 mt-1 text-sm text-[var(--ink-2)]">还没有收录分数。</p>
            ) : (
              <div className="mt-2 overflow-x-auto">
                <table className={models.table + ' min-w-[32rem]'}>
                  <thead>
                    <tr>
                      <th scope="col">模型</th>
                      <th scope="col" className={models.numCol}>
                        名次
                      </th>
                      <th scope="col" className={models.numCol}>
                        分数
                      </th>
                      <th scope="col" className={models.numCol}>
                        区间
                      </th>
                      <th scope="col" className={models.numCol}>
                        样本量
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {metric.scores.map((score) => (
                      <tr key={score.externalName}>
                        <td>
                          {score.modelSlug ? (
                            <Link to={'/models/' + score.modelSlug} className={models.cellLink}>
                              {score.modelName ?? score.externalName}
                            </Link>
                          ) : (
                            // 未解析到站内模型时不编链接：外部名只是上游的写法。
                            score.externalName
                          )}
                        </td>
                        <td className={models.cellNum + ' ' + models.numCol}>
                          {formatNumber(score.rank)}
                        </td>
                        <td className={models.cellNum + ' ' + models.numCol}>
                          {formatNumber(score.rawScore)}
                        </td>
                        <td className={models.cellNum + ' ' + models.numCol}>
                          {formatRange(score.uncertaintyLower, score.uncertaintyUpper)}
                        </td>
                        <td className={models.cellNum + ' ' + models.numCol}>
                          {formatNumber(score.sampleSize)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ))
      )}
    </Sheet>
  );
}

function VersionHistorySection({
  thirdParty,
  selfReported,
}: {
  thirdParty: BenchmarkVersionSummary[];
  selfReported: BenchmarkVersionSummary[];
}) {
  return (
    <Sheet ear="版本历史">
      <p className="m-0 text-xs text-[var(--ink-4)]">
        第三方榜单与厂商自报分开列：后者只说明厂商怎么说，不进上面的指标表。
      </p>
      <h3 className={SUBHEAD_H3 + ' mt-3'}>第三方榜单</h3>
      {thirdParty.length === 0 ? (
        <p className="m-0 mt-1 text-sm text-[var(--ink-2)]">还没有第三方版本。</p>
      ) : (
        <ul className={models.rowList + ' m-0 mt-2 list-none p-0'}>
          {thirdParty.map((version) => (
            <li key={version.version} className={models.mono}>
              {version.version} · {formatDay(version.asOf)} · 参赛{' '}
              {formatNumber(version.participantCount)} ·{' '}
              {version.coverage === 'full' ? '全量' : '部分'}
            </li>
          ))}
        </ul>
      )}
      <h3 className={SUBHEAD_H3 + ' mt-4'}>厂商自报</h3>
      {selfReported.length === 0 ? (
        <p className="m-0 mt-1 text-sm text-[var(--ink-2)]">没有厂商自报版本。</p>
      ) : (
        <ul className={models.rowList + ' m-0 mt-2 list-none p-0'}>
          {selfReported.map((version) => (
            <li key={version.version} className={models.mono}>
              {version.version} · {formatDay(version.asOf)} · 参赛{' '}
              {formatNumber(version.participantCount)}
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}

/**
 * 「口径与来源」（#575）：这张榜测什么、怎么防污染、跑在什么环境里、指标与成本是什么、
 * 谁在维护、官方榜单在哪。
 *
 * 六项标签由 issue 定死；**每一项的取值都来自 `src/content/benchmark-sources.json`** ——
 * 改口径文案只改内容文件，不动这里。内部证据标记（A / B / 未核）与 `notes` 不上对外页。
 */
function ProvenanceSection({ source }: { source: BenchmarkSource }) {
  return (
    <Sheet ear="口径与来源">
      <dl className={bench.dlGrid + ' m-0'}>
        <div>
          <dt className={bench.dlLabel}>能力象限</dt>
          {/* 与来源页同一写法：列对外名称，不列站内分类键。 */}
          <dd className="m-0 text-[var(--ink-1)]">{categoryNames(source.categories)}</dd>
        </div>
        <div>
          <dt className={bench.dlLabel}>防污染机制</dt>
          <dd className="m-0 text-[var(--ink-1)]">{source.contamination}</dd>
        </div>
        <div>
          <dt className={bench.dlLabel}>执行环境（Harness）</dt>
          <dd className="m-0 text-[var(--ink-1)]">{source.harness}</dd>
        </div>
        <div>
          <dt className={bench.dlLabel}>核心指标与效费比</dt>
          <dd className="m-0 text-[var(--ink-1)]">{source.metricCost}</dd>
        </div>
        <div>
          <dt className={bench.dlLabel}>更新频率与维护方</dt>
          <dd className="m-0 text-[var(--ink-1)]">{source.cadence}</dd>
        </div>
        <div>
          <dt className={bench.dlLabel}>来源链接</dt>
          <dd className="m-0">
            <a
              href={source.url}
              rel="noreferrer noopener"
              target="_blank"
              className={models.textLink}
            >
              {source.url}
            </a>
          </dd>
        </div>
      </dl>
    </Sheet>
  );
}

/** `cite` 档：**不渲染指标表**。读者看到一张空表，会读成「我们的数据缺了」；
 * 实际是源方不允许把分数结构化再发布 —— 这两件事必须说清楚，不能糊过去。
 */
function CiteNotice({ detail }: { detail: BenchmarkDetail }) {
  return (
    <Sheet ear="本站不收录这张榜的分数">
      <p className="m-0 text-sm text-[var(--ink-2)]">
        这张榜的源方要么不允许把分数结构化再发布，要么各家提交口径不统一。所以站内只做引用，
        不做分数陈列 —— 想比较请到官方榜单去看。
      </p>
      {detail.homepageUrl ? (
        <p className="m-0 mt-2 text-sm text-[var(--ink-2)]">
          官方榜单：
          <a
            href={detail.homepageUrl}
            rel="noreferrer noopener"
            target="_blank"
            className={models.textLink}
          >
            {detail.homepageUrl}
          </a>
        </p>
      ) : null}
      {detail.attribution ? (
        <p className="m-0 mt-2 text-xs text-[var(--ink-4)]">引用要求署名：{detail.attribution}</p>
      ) : null}
    </Sheet>
  );
}

/** `link` 档：连版本与指标都不给 —— 这张榜我们没有可陈述的口径，只留出处。 */
function LinkOnlyNotice({ detail }: { detail: BenchmarkDetail }) {
  return (
    <Sheet ear="站内只登记出处">
      <p className="m-0 text-sm text-[var(--ink-2)]">
        这张榜没有可对外发布的机器可读榜单，站内只登记名称与出处，不陈列版本与分数。
      </p>
      {detail.homepageUrl ? (
        <p className="m-0 mt-2 text-sm text-[var(--ink-2)]">
          官方页面：
          <a
            href={detail.homepageUrl}
            rel="noreferrer noopener"
            target="_blank"
            className={models.textLink}
          >
            {detail.homepageUrl}
          </a>
        </p>
      ) : null}
    </Sheet>
  );
}

export function BenchmarkDetailPage() {
  const { slug = '' } = useParams<{ slug: string }>();

  const query = useQuery({
    queryKey: ['benchmark', slug],
    queryFn: async (): Promise<BenchmarkDetail | null> => {
      const response = await getBenchmark(slug);
      if (response.status === 404) return null;
      if (response.status !== 200) throw new Error('基准详情加载失败（' + response.status + '）');
      return response.data;
    },
    enabled: slug !== '',
  });

  if (query.isPending) {
    return (
      <Page title="基准">
        <div className="mt-6">
          <Skeleton lines={6} />
        </div>
      </Page>
    );
  }

  if (query.isError) {
    return (
      <Page title="基准">
        <div className="mt-6">
          <ErrorState
            title="基准详情加载失败"
            description={query.error instanceof Error ? query.error.message : '请稍后重试'}
            onRetry={() => void query.refetch()}
            retrying={query.isFetching}
          />
        </div>
      </Page>
    );
  }

  const detail = query.data;
  if (detail === null || detail === undefined) {
    return (
      <Page title="基准">
        <div className="mt-6">
          <EmptyState
            title="这张基准不存在或已下架"
            description="它可能被改名或从目录里移除。"
            action={
              <Link to="/benchmarks" className={models.textLink}>
                回基准目录
              </Link>
            }
          />
        </div>
      </Page>
    );
  }

  const thirdParty = detail.versions.filter((version) => version.sourceType !== 'self_reported');
  const selfReported = detail.versions.filter((version) => version.sourceType === 'self_reported');
  const current = latestThirdParty(detail.versions);
  const provenance = findBenchmarkSource(slug);

  return (
    <Page
      title={<span className={models.serifTitle}>{detail.name}</span>}
      description={detail.description ?? undefined}
    >
      <div className="mt-6">
        <OverviewSection detail={detail} />

        {detail.displayTier === 'table' ? (
          <>
            <LatestVersionSection current={current} />
            <MetricsSection metrics={detail.metrics} />
            <VersionHistorySection thirdParty={thirdParty} selfReported={selfReported} />
            {provenance ? <ProvenanceSection source={provenance} /> : null}
          </>
        ) : detail.displayTier === 'cite' ? (
          <CiteNotice detail={detail} />
        ) : (
          <LinkOnlyNotice detail={detail} />
        )}

        <p className="m-0 mt-6 text-sm">
          <Link to="/benchmarks" className={models.textLink}>
            回基准目录
          </Link>
        </p>
      </div>
    </Page>
  );
}
