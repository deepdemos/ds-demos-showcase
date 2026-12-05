import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';

import { getModel, type Model, type ModelSpecs } from '@/api';
import { hasAnyPermission } from '@/app/navigation';
import { MODEL_ADMIN_PERMISSIONS } from '@/app/routes';
import { ArchiveSheet } from '@/components/archive-sheet';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui';
import { Page } from '@/components/layout/page';
import { useAuth } from '@/features/auth/AuthContext';
import { isModelDelisted, MODEL_STATUS_LABEL } from '@/features/models/profile-completeness';
import styles from './models-benchmarks.module.css';

/** 功能小标题（h3，14px/500）。 */
const SUBHEAD_H3 = 'm-0 text-sm font-medium text-[var(--ink-1)]';

/** 状态徽章的色调：与管理端模型列表同一张表（按「下一步谁来动」定色），不另起一套。 */
const STATUS_BADGE: Record<Model['status'], string> = {
  active: styles.badgeInfo,
  candidate: styles.badgeWarn,
  unverified: styles.badgeInfo,
  deprecated: styles.badgeNeutral,
};

/**
 * 模型页（模型域 §5.1）。
 *
 * # 三块分开写，不合并成一个「总分」
 *
 * 档案、站内表现、第三方基准的置信度差得远：档案是上游给的客观值，站内表现是
 * 我们自己的样本（还可能是 0 票），基准是别人榜单的原始分。把三者压成一个数字，
 * 读者就无法判断「这个 82 分」到底是模型强，还是仅仅投的人多。
 *
 * # 「还没有人评分」不是「0 分」
 *
 * 服务端用 `site.scored` 区分这两件事。0 票时显示「还没有人评分」而不是星星全灭——
 * 前者是事实，后者是评价。
 *
 * # 缺值显示「—」，不显示 0
 *
 * 档案里没给的字段一律 `—`。显示 0 会被当成真数据（「上下文 0」读起来像限制为 0）。
 */
export function ModelPage() {
  const { slug = '' } = useParams();
  const { me } = useAuth();

  const query = useQuery({
    queryKey: ['model', slug],
    queryFn: async () => {
      const response = await getModel(slug);
      if (response.status === 404) throw new NotFoundError();
      if (response.status !== 200) throw new Error(`加载失败（HTTP ${response.status}）`);
      return response.data;
    },
    retry: false,
  });

  if (query.isPending) {
    return (
      <Page title="模型">
        <Skeleton lines={8} />
      </Page>
    );
  }

  if (query.isError) {
    if (query.error instanceof NotFoundError) {
      return (
        <Page title="模型">
          <EmptyState
            title="没有这个模型"
            description="链接可能过期了，或者这个模型还没进目录。"
            action={
              <Link className={styles.textLink} to="/models">
                去模型目录
              </Link>
            }
          />
        </Page>
      );
    }
    return (
      <Page title="模型">
        <ErrorState
          title="模型页加载失败"
          description={query.error instanceof Error ? query.error.message : undefined}
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
        />
      </Page>
    );
  }

  const profile = query.data;
  const { model, specs, site } = profile;
  // 「已下架」= 已退役 **且** 没有归宿（isModelDelisted 是全仓唯一实现，与管理端列表徽章、
  // 选择器提示同一个函数）。判定不在这里重算。
  const delisted = isModelDelisted(model);

  return (
    <Page
      title={<span className={styles.serifTitle}>{model.name}</span>}
      description={
        <>
          {(model.vendor || '厂商未标注') + ' · ' + model.slug + ' · '}
          {/* 状态是徽章，不混进描述串：候选 / 已下架 / 已退役要一眼看见 */}
          <span
            className={
              styles.badge +
              ' align-middle ' +
              (delisted ? styles.badgeNeutral : STATUS_BADGE[model.status])
            }
          >
            {delisted ? '已下架' : MODEL_STATUS_LABEL[model.status]}
          </span>
        </>
      }
      actions={
        <Link className={styles.textLink} to="/models">
          ← 返回模型目录
        </Link>
      }
    >
      {model.description && <p className={styles.headBio + ' m-0 mt-4'}>{model.description}</p>}
      {/* 已下架的模型仍然能被打开（旧链接不该变成 404，历史作品还引用着它），但页面必须
          说清这件事：它不在公开目录里、也不再能被声明。这一句是 #599 的访客侧验收。 */}
      {delisted && (
        <div className={styles.banner + ' ' + styles.bannerWarn + ' mt-4'}>
          <p className="m-0">
            这个模型已下架：它不再出现在公开模型目录里，也不能再被声明使用。本页只保留它过去被引用过的记录。
          </p>
        </div>
      )}
      {model.mergedIntoSlug && (
        <div className={styles.banner + ' ' + styles.bannerWarn + ' mt-4'}>
          <p className="m-0">
            这个模型已合并到{' '}
            <Link className={styles.textLink} to={`/models/${model.mergedIntoSlug}`}>
              {model.mergedIntoSlug}
            </Link>
            ，本页只保留历史。
          </p>
        </div>
      )}

      <div className="mt-6">
        {/* 模型页的专属物件是「标本卡」：一份采集来的档案，钉在台纸上 */}
        <ArchiveSheet ear="标本卡">
          {specs === null ? (
            // 「管理员可以从导入页补录」是对着管理员说的；普通用户读到的是一句
            // 自己无从来执行的指示（issue #374）。所以按权限分开写，并给有模型管理权限的人
            // 一个带模型名的搜索入口，省得再手敲一遍。只看权限键、不看角色字符串（IA §7.2）：
            // 以后把 model.import 给别的角色，这里不用跟着改。
            <p className="m-0 text-sm text-[var(--ink-3)]">
              还没有这个模型的档案。
              {hasAnyPermission(me, MODEL_ADMIN_PERMISSIONS) ? (
                <>
                  上游目录里可能有，去{' '}
                  <Link
                    className={styles.textLink}
                    to={`/admin/models?q=${encodeURIComponent(model.slug)}`}
                  >
                    导入页
                  </Link>{' '}
                  补录。
                </>
              ) : (
                '上游目录里可能有，等它被收录。'
              )}
            </p>
          ) : (
            <SpecTable specs={specs} />
          )}
        </ArchiveSheet>

        <ArchiveSheet ear="站内表现">
          <dl className={styles.statGrid + ' m-0'}>
            <div className={styles.stat}>
              <dt className={styles.statLabel}>公开作品</dt>
              <dd className={styles.statValue + ' ' + styles.mono + ' m-0'}>
                {site.demoCount > 0 ? (
                  <Link
                    className={styles.valueLink}
                    to={`/demos?model=${encodeURIComponent(model.slug)}`}
                  >
                    {site.demoCount} 件
                  </Link>
                ) : (
                  `${site.demoCount} 件`
                )}
              </dd>
            </div>
            <div className={styles.stat}>
              <dt className={styles.statLabel}>评分票数</dt>
              <dd
                className={styles.statValue + ' ' + styles.mono + ' m-0'}
              >{`${site.votes} 票`}</dd>
            </div>
            <div className={styles.stat}>
              <dt className={styles.statLabel}>社区分</dt>
              <dd className={styles.statValue + ' m-0' + (site.scored ? ' ' + styles.mono : '')}>
                {site.scored ? site.score.toFixed(2) : '还没有人评分'}
              </dd>
              {site.scored && (
                <dd
                  className={styles.statHint + ' m-0 mt-0.5'}
                >{`收缩权重 ${site.priorWeight.toFixed(1)}`}</dd>
              )}
            </div>
          </dl>

          {profile.providers.length > 0 && (
            <div className="mt-4">
              <h3 className={SUBHEAD_H3}>来源分布</h3>
              <p className="m-0 mt-1 text-xs text-[var(--ink-4)]">只做展示，不改变上面的社区分。</p>
              {/* 窄屏横向滚动：表格不撑破纸页 */}
              <div className="mt-2 overflow-x-auto">
                <table className={styles.table + ' min-w-[32rem]'}>
                  <thead>
                    <tr>
                      <th scope="col">服务方</th>
                      <th scope="col" className={styles.numCol}>
                        作品
                      </th>
                      <th scope="col" className={styles.numCol}>
                        票数
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {profile.providers.map((slice) => (
                      <tr key={slice.providerSlug || 'unspecified'}>
                        <td>{slice.providerSlug ? slice.providerName : '来源未标注'}</td>
                        <td className={styles.cellNum + ' ' + styles.numCol}>{slice.demoCount}</td>
                        <td className={styles.cellNum + ' ' + styles.numCol}>{slice.votes}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="mt-4">
            <h3 className={SUBHEAD_H3}>用了这个模型的作品</h3>
            {profile.demos.length === 0 ? (
              <p className="m-0 mt-1 text-sm text-[var(--ink-3)]">
                还没有公开作品声明使用这个模型。
              </p>
            ) : (
              <ul className={styles.demoList + ' m-0 mt-2 list-none p-0'}>
                {profile.demos.map((demo) => (
                  <li key={demo.slug}>
                    <Link className={styles.cellLink} to={`/demos/${demo.slug}`}>
                      {demo.title}
                    </Link>
                    <span className={styles.mono + ' text-xs text-[var(--ink-4)]'}>
                      {demo.ratingCount > 0
                        ? `${demo.ratingAverage.toFixed(1)} 分 · ${demo.ratingCount} 票`
                        : '还没有人评分'}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </ArchiveSheet>

        <ArchiveSheet ear="第三方基准">
          {profile.benchmarks.length === 0 ? (
            <p className="m-0 text-sm text-[var(--ink-3)]">
              还没有接入任何基准榜。我们不自己造分数——榜单一律等归一化方案定下来再算。
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className={styles.table + ' min-w-[32rem]'}>
                <thead>
                  <tr>
                    <th scope="col">榜单</th>
                    <th scope="col">指标</th>
                    <th scope="col" className={styles.numCol}>
                      原始分
                    </th>
                    <th scope="col" className={styles.numCol}>
                      名次
                    </th>
                    <th scope="col" className={styles.numCol}>
                      参赛
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {profile.benchmarks.map((b) => (
                    <tr key={`${b.benchmarkSlug}-${b.version}-${b.metricKey}`}>
                      <td className="text-[var(--ink-1)]">{b.benchmarkName}</td>
                      <td>{b.metricLabel}</td>
                      <td className={styles.cellNum + ' ' + styles.numCol}>
                        {b.rawScore}
                        {b.unit ? ` ${b.unit}` : ''}
                      </td>
                      <td className={styles.cellNum + ' ' + styles.numCol}>{b.rank ?? '—'}</td>
                      <td className={styles.cellNum + ' ' + styles.numCol}>
                        {b.participantCount ?? '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </ArchiveSheet>
      </div>
    </Page>
  );
}

class NotFoundError extends Error {}

function SpecTable({ specs }: { specs: ModelSpecs }) {
  const rows: Array<[string, string]> = [
    [
      '上下文窗口',
      specs.contextWindow == null ? '—' : `${specs.contextWindow.toLocaleString()} tokens`,
    ],
    ['最大输出', specs.maxOutput == null ? '—' : `${specs.maxOutput.toLocaleString()} tokens`],
    ['参数量', paramText(specs.paramTotalB, specs.paramActiveB, specs.paramKind)],
    ['发布日期', specs.releaseDate ?? '—'],
    ['知识截止', specs.knowledgeCutoff ?? '—'],
    ['开放权重', specs.openWeights == null ? '—' : specs.openWeights === 1 ? '是' : '否'],
    ['价格（输入 / 输出）', priceText(specs.costIn, specs.costOut)],
    ['许可', specs.license ?? '—'],
    ['输入模态', specs.modalitiesIn || '—'],
    ['输出模态', specs.modalitiesOut || '—'],
    ['来源', specs.source || '—'],
  ];
  return (
    <table className={styles.specTable}>
      <tbody>
        {rows.map(([label, value]) => (
          <tr key={label}>
            <th scope="row" className={styles.specLabel}>
              {label}
            </th>
            <td>{value}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function paramText(
  total: number | null | undefined,
  active: number | null | undefined,
  kind: string | null | undefined,
): string {
  if (total == null && active == null) return '—';
  const parts: string[] = [];
  if (total != null) parts.push(`总 ${total}B`);
  if (active != null) parts.push(`激活 ${active}B`);
  const text = parts.join(' / ');
  return kind ? `${text}（${kind}）` : text;
}

function priceText(costIn: number | null | undefined, costOut: number | null | undefined): string {
  if (costIn == null && costOut == null) return '—';
  const fmt = (v: number | null | undefined) => (v == null ? '—' : `${v}`);
  return `${fmt(costIn)} / ${fmt(costOut)}（每百万 token，上游口径）`;
}
