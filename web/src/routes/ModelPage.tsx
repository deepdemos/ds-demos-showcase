import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';

import { getModel, type ModelProfile, type ModelSpecs } from '@/api';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui';
import { Page } from '@/components/layout/page';
import { useAuth } from '@/features/auth/AuthContext';
import { isModelDelisted } from '@/features/models/profile-completeness';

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
              <Link className="text-sm underline" to="/models">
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
      title={model.name}
      description={
        (model.vendor || '厂商未标注') +
        ' · ' +
        model.slug +
        ' · ' +
        (delisted ? '已下架' : statusLabel(model.status))
      }
      actions={
        <Link className="text-sm underline" to="/models">
          ← 返回模型目录
        </Link>
      }
    >
      {model.description && <p className="mt-2 text-sm text-gray-700">{model.description}</p>}
      {/* 已下架的模型仍然能被打开（旧链接不该变成 404，历史作品还引用着它），但页面必须
          说清这件事：它不在公开目录里、也不再能被声明。这一句是 #599 的访客侧验收。 */}
      {delisted && (
        <p className="mt-2 rounded border border-gray-300 p-3 text-sm text-gray-800">
          这个模型已下架：它不再出现在公开模型目录里，也不能再被声明使用。本页只保留它过去被引用过的记录。
        </p>
      )}
      {model.mergedIntoSlug && (
        <p className="mt-1 text-sm text-amber-700">
          这个模型已合并到{' '}
          <Link className="underline" to={`/models/${model.mergedIntoSlug}`}>
            {model.mergedIntoSlug}
          </Link>
          ，本页只保留历史。
        </p>
      )}

      <Section title="档案">
        {specs === null ? (
          // 「管理员可以从导入页补录」是对着管理员说的；普通用户读到的是一句
          // 自己无从来执行的指示（issue #374）。所以按角色分开写，并给管理员一个
          // 带模型名的搜索入口，省得再手敲一遍。
          <p className="text-sm text-gray-500">
            还没有这个模型的档案。
            {me?.role === 'admin' ? (
              <>
                上游目录里可能有，去{' '}
                <Link
                  className="underline"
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
      </Section>

      <Section title="站内表现">
        <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
          <Stat
            label="公开作品"
            value={
              site.demoCount > 0 ? (
                <Link className="underline" to={`/demos?model=${encodeURIComponent(model.slug)}`}>
                  {site.demoCount} 件
                </Link>
              ) : (
                `${site.demoCount} 件`
              )
            }
          />
          <Stat label="评分票数" value={`${site.votes} 票`} />
          <Stat
            label="社区分"
            value={site.scored ? site.score.toFixed(2) : '还没有人评分'}
            hint={site.scored ? `收缩权重 ${site.priorWeight.toFixed(1)}` : undefined}
          />
        </dl>

        {profile.providers.length > 0 && (
          <div className="mt-4">
            <h3 className="text-sm font-medium text-gray-800">来源分布</h3>
            <p className="mt-1 text-xs text-gray-500">只做展示，不改变上面的社区分。</p>
            <table className="mt-2 w-full text-left text-sm">
              <thead className="text-xs text-gray-500">
                <tr>
                  <th className="py-1 font-normal">服务方</th>
                  <th className="py-1 font-normal">作品</th>
                  <th className="py-1 font-normal">票数</th>
                </tr>
              </thead>
              <tbody>
                {profile.providers.map((slice) => (
                  <tr
                    key={slice.providerSlug || 'unspecified'}
                    className="border-t border-gray-100"
                  >
                    <td className="py-1">
                      {slice.providerSlug ? slice.providerName : '来源未标注'}
                    </td>
                    <td className="py-1">{slice.demoCount}</td>
                    <td className="py-1">{slice.votes}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="mt-5">
          <h3 className="text-sm font-medium text-gray-800">用了这个模型的作品</h3>
          {profile.demos.length === 0 ? (
            <p className="mt-1 text-sm text-gray-500">还没有公开作品声明使用这个模型。</p>
          ) : (
            <ul className="mt-2 flex flex-col gap-1">
              {profile.demos.map((demo) => (
                <li key={demo.slug} className="text-sm">
                  <Link className="underline" to={`/demos/${demo.slug}`}>
                    {demo.title}
                  </Link>
                  <span className="ml-2 text-xs text-gray-500">
                    {demo.ratingCount > 0
                      ? `${demo.ratingAverage.toFixed(1)} 分 · ${demo.ratingCount} 票`
                      : '还没有人评分'}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Section>

      <Section title="第三方基准">
        {profile.benchmarks.length === 0 ? (
          <p className="text-sm text-gray-500">
            还没有接入任何基准榜。我们不自己造分数——榜单一律等归一化方案定下来再算。
          </p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-gray-500">
              <tr>
                <th className="py-1 font-normal">榜单</th>
                <th className="py-1 font-normal">指标</th>
                <th className="py-1 font-normal">原始分</th>
                <th className="py-1 font-normal">名次</th>
                <th className="py-1 font-normal">参赛</th>
              </tr>
            </thead>
            <tbody>
              {profile.benchmarks.map((b) => (
                <tr
                  key={`${b.benchmarkSlug}-${b.version}-${b.metricKey}`}
                  className="border-t border-gray-100"
                >
                  <td className="py-1">{b.benchmarkName}</td>
                  <td className="py-1">{b.metricLabel}</td>
                  <td className="py-1">
                    {b.rawScore}
                    {b.unit ? ` ${b.unit}` : ''}
                  </td>
                  <td className="py-1">{b.rank ?? '—'}</td>
                  <td className="py-1">{b.participantCount ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
    </Page>
  );
}

class NotFoundError extends Error {}

function statusLabel(status: ModelProfile['model']['status']): string {
  switch (status) {
    case 'active':
      return '可用';
    case 'candidate':
      return '候选（等人确认）';
    case 'unverified':
      return '未核验';
    case 'deprecated':
      return '已弃用';
    default:
      return status;
  }
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-8">
      <h2 className="text-lg font-semibold text-gray-900">{title}</h2>
      <div className="mt-3">{children}</div>
    </section>
  );
}

function Stat({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
  return (
    <div>
      <dt className="text-xs text-gray-500">{label}</dt>
      <dd className="text-sm text-gray-900">{value}</dd>
      {hint && <dd className="text-xs text-gray-400">{hint}</dd>}
    </div>
  );
}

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
    <table className="w-full text-left text-sm">
      <tbody>
        {rows.map(([label, value]) => (
          <tr key={label} className="border-t border-gray-100">
            <th className="w-40 py-1 font-normal text-gray-500">{label}</th>
            <td className="py-1 text-gray-900">{value}</td>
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
