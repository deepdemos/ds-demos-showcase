import { Link } from 'react-router';
import { ArchiveSheet } from '@/components/archive-sheet';
import { Page } from '@/components/layout/page';
import {
  benchmarkSources,
  categoryNames,
  groupSourcesByCategory,
  type BenchmarkSource,
} from '@/content/benchmark-sources';
import { tierLabel, type DisplayTier } from '@/content/benchmark-tier';
import models from './models-benchmarks.module.css';
import bench from './benchmarks-pages.module.css';

/**
 * 基准来源（`/benchmarks/sources`，issue #568）。
 *
 * 回答「业界这些榜是什么、靠不靠谱、我们收不收」，**不回答「谁最强」**。
 * 内容来自 `src/content/benchmark-sources.json`：改文案改 JSON、走 PR。
 *
 * 三条展示口径：
 * - 成本缺失写「未公布」——不换算、不估算。
 * - 内部证据标记（A/B/未核）不上对外页。
 * - 未收录的榜也列出来，并在「档位」里说明为什么。
 */

/** 陈列档位 → 徽章色调：进站陈列的档位用 info，其余中性。只查表，不写字段比较。 */
const TIER_BADGE: Record<DisplayTier, string> = {
  table: models.badgeInfo,
  cite: models.badgeNeutral,
  link: models.badgeNeutral,
  none: models.badgeNeutral,
};

function SourceRows({ item }: { item: BenchmarkSource }) {
  return (
    <tr>
      <td>
        <a href={item.url} target="_blank" rel="noreferrer noopener" className={models.cellLink}>
          {item.name}
        </a>
        <div className="mt-0.5 text-xs text-[var(--ink-4)]">{item.publisher}</div>
        {item.notes.map((note) => (
          <div key={note} className="mt-1 text-xs text-[var(--ink-4)]">
            ※ {note}
          </div>
        ))}
      </td>
      <td>{categoryNames(item.categories)}</td>
      <td>{item.contamination}</td>
      <td>{item.harness}</td>
      <td>{item.metricCost || '未公布'}</td>
      <td>{item.cadence}</td>
      <td>
        <span className={models.badge + ' ' + TIER_BADGE[item.displayTier]}>
          {tierLabel[item.displayTier]}
        </span>
      </td>
    </tr>
  );
}

export function BenchmarkSourcesPage() {
  const groups = groupSourcesByCategory(benchmarkSources.sources);

  return (
    <Page title={benchmarkSources.title} description={benchmarkSources.intro}>
      <div className="mt-6">
        <ArchiveSheet ear="档位" aside={`${benchmarkSources.tierLegend.length} 档`}>
          <ul className={bench.legendList + ' m-0 list-none p-0'}>
            {benchmarkSources.tierLegend.map((tier) => (
              <li key={tier.value}>
                <span className="font-medium text-[var(--ink-1)]">{tierLabel[tier.value]}</span>：
                {tier.explain}
              </li>
            ))}
          </ul>
        </ArchiveSheet>

        <ArchiveSheet ear="每列在说什么">
          <dl className={bench.dlGrid + ' m-0'}>
            {benchmarkSources.columns.map((column) => (
              <div key={column.key}>
                <dt className={bench.dlLabel}>{column.label}</dt>
                <dd className="m-0 text-[var(--ink-1)]">{column.explain}</dd>
              </div>
            ))}
          </dl>
        </ArchiveSheet>

        {groups.map((group) => (
          <ArchiveSheet key={group.category} ear={group.label} aside={`${group.items.length} 张`}>
            <div className="overflow-x-auto">
              <table className={models.table + ' min-w-[64rem]'}>
                <thead>
                  <tr>
                    <th scope="col">评测</th>
                    <th scope="col">能力象限</th>
                    <th scope="col">防污染</th>
                    <th scope="col">Harness</th>
                    <th scope="col">指标与效费比</th>
                    <th scope="col">更新与维护</th>
                    <th scope="col">档位</th>
                  </tr>
                </thead>
                <tbody>
                  {group.items.map((item) => (
                    <SourceRows key={item.id} item={item} />
                  ))}
                </tbody>
              </table>
            </div>
          </ArchiveSheet>
        ))}

        <p className="m-0 mt-4 text-xs text-[var(--ink-4)]">
          数据最后核实 <span className={models.mono}>{benchmarkSources.updatedAt}</span>
          。成本缺失一律写「未公布」，站内不换算、不估算。
        </p>

        <p className="m-0 mt-3 text-sm">
          <Link to="/benchmarks" className={models.textLink}>
            回基准目录
          </Link>
        </p>
      </div>
    </Page>
  );
}
