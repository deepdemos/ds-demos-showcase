import { useId, useState, type KeyboardEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { listClassifications, type Classification, type ClassificationCatalog } from '@/api';
import { Button, Checkbox, Input } from '@/components/ui';
import styles from './pickers.module.css';

// 分类是「这件作品属于什么」，与模型声明不同：分类挂作品、模型挂版本。
//
// 目录来自 `GET /api/v1/classifications`，不写死在前端：三份维度清单（库、契约、前端）
// 迟早不一致，而「维度叫什么、按什么顺序排」正好是该由后端说的事。
async function fetchCatalog(): Promise<ClassificationCatalog> {
  const response = await listClassifications();
  if (response.status === 200) return response.data;
  throw new Error(`分类目录加载失败（HTTP ${response.status}）`);
}

/** 按维度分组，组内按展示名排。 */
function groupByDimension(items: Classification[]): Map<string, Classification[]> {
  const groups = new Map<string, Classification[]>();
  for (const item of items) {
    const list = groups.get(item.dimension) ?? [];
    list.push(item);
    groups.set(item.dimension, list);
  }
  for (const list of groups.values()) {
    list.sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'));
  }
  return groups;
}

/** 按展示名或 slug 做大小写不敏感匹配。 */
function matchesFilter(item: Classification, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === '') return true;
  return item.label.toLowerCase().includes(q) || item.slug.toLowerCase().includes(q);
}

function handleFilterKeyDown(event: KeyboardEvent<HTMLInputElement>) {
  // 防止在筛选输入框按回车意外触发表单整页提交。
  if (event.key === 'Enter') event.preventDefault();
}

type SelectedCheckboxesProps = {
  items: Classification[];
  disabled?: boolean;
  onToggle: (slug: string, checked: boolean) => void;
};

/** 展示已选词条复选框，确保收起或过滤时仍可查看与取消勾选。 */
function SelectedCheckboxes({ items, disabled, onToggle }: SelectedCheckboxesProps) {
  if (items.length === 0) return null;
  return (
    <div className={styles.selectedBar}>
      <span className={styles.countBadge}>已选 {items.length}</span>
      {items.map((item) => (
        <span key={item.slug} className={styles.optionChip} data-checked="true">
          <Checkbox
            label={item.label}
            checked
            indeterminate={false}
            disabled={disabled}
            onChange={(e) => onToggle(item.slug, e.target.checked)}
          />
        </span>
      ))}
    </div>
  );
}

export type ClassificationPickerProps = {
  /** 已选中的分类 slug（跨维度混在一起，维度从目录反查）。 */
  value: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
  /** 作品上已有、但当前目录里查不到的 slug（词条被下架或改名）。 */
  extra?: string[];
};

export function ClassificationPicker({
  value,
  onChange,
  disabled,
  extra = [],
}: ClassificationPickerProps) {
  const baseId = useId();
  const [expandedDims, setExpandedDims] = useState<Set<string>>(() => new Set());
  const [filters, setFilters] = useState<Record<string, string>>({});

  const { data, isPending, isError, refetch, isFetching } = useQuery({
    queryKey: ['classifications'],
    queryFn: fetchCatalog,
    staleTime: 5 * 60 * 1000,
  });

  const toggle = (slug: string, checked: boolean) => {
    if (disabled) return;
    onChange(
      checked ? (value.includes(slug) ? value : [...value, slug]) : value.filter((s) => s !== slug),
    );
  };

  const toggleDimension = (dimension: string) => {
    setExpandedDims((prev) => {
      const next = new Set(prev);
      if (next.has(dimension)) next.delete(dimension);
      else next.add(dimension);
      return next;
    });
  };

  if (isPending) {
    return <p className="m-0 text-sm text-[var(--ink-4)]">分类目录加载中…</p>;
  }
  // 目录读不到时**不挡投稿**：分类是补充信息，读不到就当作这次不分类。
  if (isError || !data) {
    return (
      <div className="flex flex-col gap-1 text-sm">
        <span className="text-[var(--ink-3)]">
          分类目录加载失败，可以这次先不打分类，稍后在编辑页补。
        </span>
        <span>
          <Button type="button" inline onClick={() => void refetch()} disabled={isFetching}>
            {isFetching ? '重试中…' : '重试'}
          </Button>
        </span>
      </div>
    );
  }

  const groups = groupByDimension(data.items);
  const valueSet = new Set(value);
  const known = new Set(data.items.map((c) => c.slug));
  // 目录里没有、但作品上带着的：仍要显示出来，否则作者既看不到也删不掉。
  const orphans = [...new Set([...extra, ...value])].filter((s) => !known.has(s));

  return (
    <fieldset className={styles.picker}>
      <legend className={styles.legend}>
        <span>分类</span>
        <span className={styles.legendHint}>可选，可多选；分类挂在作品上，改稿不影响</span>
      </legend>

      <div className={styles.dimList}>
        {data.dimensions.map((dim) => {
          const list = groups.get(dim.dimension) ?? [];
          const pickedItems = list.filter((item) => valueSet.has(item.slug));
          const isExpanded = expandedDims.has(dim.dimension);
          const filterQuery = filters[dim.dimension] ?? '';
          const trimmedFilter = filterQuery.trim();
          const isFiltering = trimmedFilter !== '';
          const panelId = `${baseId}-dim-${dim.dimension}`;

          const unpickedMatching = isFiltering
            ? list.filter((item) => !valueSet.has(item.slug) && matchesFilter(item, trimmedFilter))
            : [];
          const hasPickedMatch =
            isFiltering && pickedItems.some((item) => matchesFilter(item, trimmedFilter));

          return (
            <div key={dim.dimension} className={styles.dimCard}>
              <div className={styles.dimHead}>
                <div className={styles.dimTitleGroup}>
                  <span className={styles.dimTitle}>
                    {dim.label}
                    {pickedItems.length > 0 ? `（已选 ${pickedItems.length}）` : ''}
                  </span>
                  {dim.description ? (
                    <span className={styles.dimDesc}>{dim.description}</span>
                  ) : null}
                </div>
                <Button
                  type="button"
                  inline
                  aria-expanded={isExpanded}
                  aria-controls={isExpanded ? panelId : undefined}
                  aria-label={`${isExpanded ? '收起' : '展开'} ${dim.label}`}
                  onClick={() => toggleDimension(dim.dimension)}
                >
                  {isExpanded ? '收起' : '展开'}
                </Button>
              </div>

              {!isExpanded ? (
                <SelectedCheckboxes items={pickedItems} disabled={disabled} onToggle={toggle} />
              ) : (
                <div id={panelId} className="flex flex-col gap-2.5">
                  {list.length === 0 ? (
                    <p className={styles.note}>这个维度还没有词条。</p>
                  ) : (
                    <>
                      <Input
                        type="search"
                        fullWidth
                        value={filterQuery}
                        onChange={(e) =>
                          setFilters((prev) => ({ ...prev, [dim.dimension]: e.target.value }))
                        }
                        onKeyDown={handleFilterKeyDown}
                        placeholder={`按名称或标识筛选${dim.label}`}
                        aria-label={`筛选${dim.label}`}
                        autoCorrect="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        disabled={disabled}
                      />
                      {isFiltering ? (
                        <>
                          <SelectedCheckboxes
                            items={pickedItems}
                            disabled={disabled}
                            onToggle={toggle}
                          />
                          {unpickedMatching.length > 0 ? (
                            <div className={styles.chipGrid}>
                              {unpickedMatching.map((item) => (
                                <span key={item.slug} className={styles.optionChip}>
                                  <Checkbox
                                    label={item.label}
                                    checked={false}
                                    indeterminate={false}
                                    disabled={disabled}
                                    onChange={(e) => toggle(item.slug, e.target.checked)}
                                  />
                                </span>
                              ))}
                            </div>
                          ) : (
                            <p className={styles.note}>
                              {hasPickedMatch
                                ? `没有其他匹配「${trimmedFilter}」的词条。`
                                : `没有匹配「${trimmedFilter}」的词条。`}
                            </p>
                          )}
                        </>
                      ) : (
                        <div className={styles.chipGrid}>
                          {list.map((item) => {
                            const checked = valueSet.has(item.slug);
                            return (
                              <span
                                key={item.slug}
                                className={styles.optionChip}
                                data-checked={checked ? 'true' : undefined}
                              >
                                <Checkbox
                                  label={item.label}
                                  checked={checked}
                                  indeterminate={false}
                                  disabled={disabled}
                                  onChange={(e) => toggle(item.slug, e.target.checked)}
                                />
                              </span>
                            );
                          })}
                        </div>
                      )}
                    </>
                  )}
                  {dim.mode === 'open' ? (
                    <p className={styles.note}>
                      这个维度是开放的，但自助新增还没做——缺了哪一条可以告诉管理员。
                    </p>
                  ) : null}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {orphans.length > 0 ? (
        <div className={styles.orphanBox}>
          <p className={styles.note}>
            作品上还有这些分类，但当前目录里查不到（可能已下架或改名）：
          </p>
          <div className={styles.chipGrid}>
            {orphans.map((slug) => {
              const checked = valueSet.has(slug);
              return (
                <span
                  key={slug}
                  className={styles.optionChip}
                  data-checked={checked ? 'true' : undefined}
                >
                  <Checkbox
                    label={`${slug}（已不在目录中）`}
                    checked={checked}
                    indeterminate={false}
                    disabled={disabled}
                    onChange={(e) => toggle(slug, e.target.checked)}
                  />
                </span>
              );
            })}
          </div>
        </div>
      ) : null}
    </fieldset>
  );
}
