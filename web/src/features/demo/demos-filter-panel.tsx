import type { CSSProperties } from 'react';
import { Checkbox, Icon } from '@/components/ui';
import type { ClassificationCatalog, Model } from '@/api';
import { bandStyle } from './demo-card';
import styles from '@/routes/DemosPage.module.css';

const stagger = (index: number) => ({ '--i': index }) as CSSProperties;

/** 四个可筛维度，与 DemosPage 从 URL 读数的口径一致。 */
export type FilterFacet = 'genre' | 'technique' | 'subject' | 'model';

export interface DemosFilterPanelProps {
  catalog: ClassificationCatalog;
  /** 模型维度的候选：来自 models 表，与分类是两套数据；没读到时这一维不画。 */
  models?: readonly Model[];
  facets: Record<FilterFacet, string[]>;
  /** 已选条件总数，写在折叠标题里。 */
  activeCount: number;
  disabled: boolean;
  onToggle: (facet: FilterFacet, slug: string, checked: boolean) => void;
}

/**
 * 作品库的多维筛选折叠区：按分类维度分组，外加一组模型勾选框。
 * 只列「至少有一件作品在用」或「当前已选中」的词条——大半词条是 0，全列出来会把筛选器变成一面墙。
 */
export function DemosFilterPanel({
  catalog,
  models,
  facets,
  activeCount,
  disabled,
  onToggle,
}: DemosFilterPanelProps) {
  return (
    <details className={styles.collapse} open={activeCount > 0}>
      <summary className={styles.collapseSummary}>
        <Icon name="chevron" size={12} className={styles.collapseChevron} />
        <span>筛选{activeCount > 0 ? `（已选 ${activeCount} 项）` : ''}</span>
      </summary>

      <div className={styles.collapseBody}>
        {catalog.dimensions.map((dim, index) => {
          const options = catalog.items.filter(
            (c) =>
              c.dimension === dim.dimension &&
              (c.demoCount > 0 || facets[dim.dimension].includes(c.slug)),
          );
          if (options.length === 0) return null;
          return (
            // --i：抽屉拉开时这一组排在第几个落位（M-08 检索，错峰 20ms）
            <div key={dim.dimension} className={styles.collapseDim} style={stagger(index)}>
              {/* 维度名前的色带圆点，与作品卡耳签同源：读者在筛选器和结果里看到的是同一套色相 */}
              <p
                className={'pp-mono-label ' + styles.collapseDimLabel}
                style={bandStyle(dim.dimension)}
              >
                {dim.label}
              </p>
              <div className={styles.checkGroup}>
                {options.map((c) => (
                  <Checkbox
                    key={`${c.dimension}:${c.slug}`}
                    label={`${c.label}（${c.demoCount}）`}
                    checked={facets[dim.dimension].includes(c.slug)}
                    indeterminate={false}
                    disabled={disabled}
                    onChange={(e) => onToggle(dim.dimension, c.slug, e.target.checked)}
                  />
                ))}
              </div>
            </div>
          );
        })}

        {/* 模型维度不在分类目录里：它来自 models 表，与分类是两套数据。 */}
        {models && models.length > 0 ? (
          <div className={styles.collapseDim} style={stagger(catalog.dimensions.length)}>
            <p className={'pp-mono-label ' + styles.collapseDimLabel}>模型</p>
            <div className={styles.checkGroup}>
              {models.map((m) => (
                <Checkbox
                  key={m.slug}
                  label={m.name}
                  checked={facets.model.includes(m.slug)}
                  indeterminate={false}
                  disabled={disabled}
                  onChange={(e) => onToggle('model', m.slug, e.target.checked)}
                />
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </details>
  );
}
