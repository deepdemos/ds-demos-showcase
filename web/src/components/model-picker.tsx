import { useEffect, useId, useMemo, useState, type KeyboardEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { listModels, searchUpstreamModels, type Model, type UpstreamModel } from '@/api';
import { Button, Checkbox, Input } from '@/components/ui';
import { ModelProposalPanel } from './model-proposal-panel';
import {
  MAX_MODEL_PROPOSALS,
  MAX_PROPOSAL_NAME_LEN,
  MAX_PROPOSAL_VENDOR_LEN,
  normalizeModelProposalName,
  partitionModelLayers,
  serializeModelProposals,
  type ModelProposalDraft,
} from './model-proposals';
import styles from './pickers.module.css';

export { normalizeModelProposalName, serializeModelProposals, type ModelProposalDraft };

// 投稿 / 编辑页的三层模型选择器（#590）：
// ① 站内已有模型（最高优先级，含已收录上游条目提升，直接勾选声明进 modelSlugs）；
// ② 上游有、站内没有的条目（slug === null，点选加入 modelProposals）；
// ③ 手填模型（前两层都没有时可手填名称与可选厂商，加入 modelProposals）。

const SEARCH_DEBOUNCE_MS = 250;

async function fetchModels(): Promise<Model[]> {
  const response = await listModels({ status: 'active' });
  if (response.status === 200) return response.data.items;
  throw new Error(`模型目录加载失败（HTTP ${response.status}）`);
}

export type ModelPickerProps = {
  /** 已选中的模型 slug（提交到 modelSlugs）。 */
  value: string[];
  onChange: (next: string[]) => void;
  /** 拟随作品一起提交的「收录模型」提案；不传 onProposalsChange 时退化为仅选站内模型。 */
  proposals?: ModelProposalDraft[];
  onProposalsChange?: (next: ModelProposalDraft[]) => void;
  disabled?: boolean;
  /** 作品上已有、但不在可选目录里的 slug（已退役 / 已合并 / 还没核验）。 */
  extra?: string[];
};

export function ModelPicker({
  value,
  onChange,
  proposals = [],
  onProposalsChange,
  disabled,
  extra = [],
}: ModelPickerProps) {
  const canPropose = typeof onProposalsChange === 'function';
  const searchId = useId();
  const searchHelpId = useId();

  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [proposalNotice, setProposalNotice] = useState<string | null>(null);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed === '') {
      setDebouncedQuery('');
      return;
    }
    const timer = window.setTimeout(() => setDebouncedQuery(trimmed), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query]);

  const { data, isPending, isError, refetch, isFetching } = useQuery({
    queryKey: ['models'],
    queryFn: fetchModels,
    staleTime: 5 * 60 * 1000,
  });

  const labelBySlug = useMemo(() => {
    const map = new Map<string, string>();
    for (const model of data ?? []) {
      map.set(model.slug, model.vendor ? `${model.name}（${model.vendor}）` : model.name);
    }
    return map;
  }, [data]);

  const upstream = useQuery({
    queryKey: ['models', 'upstream', debouncedQuery],
    queryFn: async (): Promise<UpstreamModel[]> => {
      const response = await searchUpstreamModels({ q: debouncedQuery });
      if (response.status !== 200) {
        throw new Error(`上游目录读取失败（HTTP ${response.status}）`);
      }
      return response.data.items;
    },
    enabled: canPropose && debouncedQuery.length > 0,
    staleTime: 60 * 1000,
    retry: false,
  });

  const toggle = (slug: string, checked: boolean) => {
    onChange(
      checked ? [...value.filter((s) => s !== slug), slug] : value.filter((s) => s !== slug),
    );
  };

  const siteModels = useMemo(() => data ?? [], [data]);
  const trimmedQuery = query.trim();
  const { layerOneSite, layerOneElevated, layerTwoUpstream } = useMemo(
    () =>
      partitionModelLayers(
        siteModels,
        debouncedQuery.length > 0 ? (upstream.data ?? []) : [],
        trimmedQuery,
      ),
    [siteModels, debouncedQuery, upstream.data, trimmedQuery],
  );

  const proposalNorms = useMemo(
    () => new Set(proposals.map((p) => normalizeModelProposalName(p.name))),
    [proposals],
  );

  const addProposal = (draft: ModelProposalDraft): boolean => {
    if (!onProposalsChange) return false;
    const name = draft.name.trim();
    if (name === '') {
      setProposalNotice('请填写要申请收录的模型名称');
      return false;
    }
    if ([...name].length > MAX_PROPOSAL_NAME_LEN) {
      setProposalNotice(`模型名称最长 ${MAX_PROPOSAL_NAME_LEN} 个字`);
      return false;
    }
    const vendor = draft.vendor?.trim();
    if (vendor && [...vendor].length > MAX_PROPOSAL_VENDOR_LEN) {
      setProposalNotice(`厂商名最长 ${MAX_PROPOSAL_VENDOR_LEN} 个字`);
      return false;
    }
    const norm = normalizeModelProposalName(name);
    if (proposalNorms.has(norm)) {
      setProposalNotice(`「${name}」已在本次待提交的收录提案中`);
      return false;
    }
    if (proposals.length >= MAX_MODEL_PROPOSALS) {
      setProposalNotice(`单次提交最多同时提出 ${MAX_MODEL_PROPOSALS} 条收录提案`);
      return false;
    }
    setProposalNotice(null);
    onProposalsChange([
      ...proposals,
      {
        name,
        ...(vendor ? { vendor } : {}),
        ...(draft.providerId && draft.externalId
          ? {
              source: draft.source || 'models.dev',
              providerId: draft.providerId,
              externalId: draft.externalId,
            }
          : {}),
      },
    ]);
    return true;
  };

  const removeProposal = (normToRemove: string) => {
    if (!onProposalsChange) return;
    setProposalNotice(null);
    onProposalsChange(proposals.filter((p) => normalizeModelProposalName(p.name) !== normToRemove));
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // 防止在搜索模型框按回车意外触发表单整页提交。
    if (event.key === 'Enter') event.preventDefault();
  };

  if (isPending && !canPropose) {
    return (
      <div className="flex flex-col gap-1 text-sm">
        <span>模型声明（可留空）</span>
        <span className="text-xs text-[var(--ink-4)]">正在读取模型目录…</span>
      </div>
    );
  }

  if (
    !canPropose &&
    !isError &&
    data &&
    data.length === 0 &&
    value.length === 0 &&
    extra.length === 0
  ) {
    return (
      <div className="flex flex-col gap-1 text-sm">
        <span>模型声明（可留空）</span>
        <span className="text-xs text-[var(--ink-4)]">模型目录还没有内容，暂时无法声明模型。</span>
      </div>
    );
  }

  if (!canPropose && (isError || !data)) {
    return (
      <div className="flex flex-col gap-1 text-sm">
        <span>模型声明（可留空）</span>
        <span className="text-xs text-[var(--ink-4)]">
          模型目录暂时读不到，可以这次先不声明，稍后在编辑页补。
        </span>
        <SelectedList value={value} onRemove={(s) => toggle(s, false)} disabled={disabled} />
        <span className="self-start">
          <Button type="button" inline onClick={() => void refetch()} disabled={isFetching}>
            {isFetching ? '重试中…' : '重试'}
          </Button>
        </span>
      </div>
    );
  }

  const catalogReady = !isPending && !isError && data !== undefined;
  const known = new Set(siteModels.map((m) => m.slug));
  const elevatedSlugs = new Set(layerOneElevated.map((e) => e.slug));
  const orphans = catalogReady
    ? [...new Set([...extra, ...value])].filter((s) => !known.has(s) && !elevatedSlugs.has(s))
    : [];

  return (
    <fieldset className={styles.picker}>
      <legend className={styles.legend}>模型声明（可留空，可多选）</legend>
      <p className={styles.note}>
        {canPropose
          ? '先从站内已有模型勾选声明；搜不到时可从上游目录或手动提交收录提案（随本次作品一同提交，审核后进入候选）。'
          : '勾选目录里的模型。这是作者自己的声明，不是平台核验过的结论。'}
      </p>

      {value.length > 0 ? (
        <div className={styles.selectedBar} aria-label="已选模型">
          <span className={styles.countBadge}>已选 {value.length}</span>
          {value.map((slug) => {
            const label = labelBySlug.get(slug) ?? slug;
            return (
              <span key={slug} className={styles.selectedChip}>
                <span>{label}</span>
                <Button
                  type="button"
                  inline
                  disabled={disabled}
                  className={styles.selectedRemove}
                  aria-label={`移除模型 ${label}`}
                  onClick={() => toggle(slug, false)}
                >
                  ×
                </Button>
              </span>
            );
          })}
          <Button
            type="button"
            inline
            disabled={disabled}
            className={styles.clearAction}
            onClick={() => onChange([])}
            aria-label="清空已选模型"
          >
            清空
          </Button>
        </div>
      ) : null}

      {canPropose ? (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={searchId} className="text-xs font-medium text-[var(--ink-2)]">
            搜索模型（先匹配站内，再查上游目录）
          </label>
          <Input
            id={searchId}
            type="search"
            fullWidth
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleSearchKeyDown}
            placeholder="输入模型名、别名、slug 或厂商，例如 DeepSeek V4"
            maxLength={100}
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            enterKeyHint="search"
            aria-describedby={searchHelpId}
            disabled={disabled}
          />
          <span id={searchHelpId} className={styles.note}>
            同名模型优先排在站内层；已收录的上游条目自动归入站内层。
          </span>
        </div>
      ) : null}

      {/* 第 ① 层：站内已有模型（始终位于上游层之前） */}
      <div data-layer="site" className={styles.modelBox}>
        {canPropose ? (
          <span className="text-xs font-medium text-[var(--ink-2)]">站内已有模型</span>
        ) : null}

        {isPending ? (
          <span className={styles.note}>正在读取模型目录…</span>
        ) : isError ? (
          <div className="flex flex-col gap-1">
            <span className={styles.note}>
              站内模型目录暂时读不到，仍可搜索上游或手填收录提案，稍后也可在编辑页补充声明。
            </span>
            <SelectedList value={value} onRemove={(s) => toggle(s, false)} disabled={disabled} />
            <span className="self-start">
              <Button type="button" inline onClick={() => void refetch()} disabled={isFetching}>
                {isFetching ? '重试中…' : '重试'}
              </Button>
            </span>
          </div>
        ) : layerOneSite.length === 0 && layerOneElevated.length === 0 ? (
          <span className={styles.note}>
            {trimmedQuery ? `站内暂无匹配「${trimmedQuery}」的模型。` : '模型目录还没有内容。'}
          </span>
        ) : (
          <div className={styles.modelGrid}>
            {layerOneSite.map((model) => {
              const checked = value.includes(model.slug);
              return (
                <span
                  key={model.slug}
                  className={styles.modelTile}
                  data-checked={checked ? 'true' : undefined}
                >
                  <Checkbox
                    checked={checked}
                    onChange={(e) => toggle(model.slug, e.currentTarget.checked)}
                    disabled={disabled}
                    indeterminate={false}
                    label={model.vendor ? `${model.name}（${model.vendor}）` : model.name}
                  />
                </span>
              );
            })}
            {layerOneElevated.map((item) => {
              const checked = value.includes(item.slug);
              return (
                <span
                  key={item.slug}
                  className={styles.modelTile}
                  data-checked={checked ? 'true' : undefined}
                >
                  <Checkbox
                    checked={checked}
                    onChange={(e) => toggle(item.slug, e.currentTarget.checked)}
                    disabled={disabled}
                    indeterminate={false}
                    label={`${item.name}（${item.slug} · 已收录）`}
                  />
                </span>
              );
            })}
          </div>
        )}

        {catalogReady && trimmedQuery !== '' && value.length > 0 ? (
          <div className="mt-1 flex flex-col gap-1">
            <span className={styles.note}>已勾选的站内模型（{value.length}）：</span>
            <SelectedList value={value} onRemove={(s) => toggle(s, false)} disabled={disabled} />
          </div>
        ) : null}

        {orphans.length > 0 ? (
          <div className={styles.orphanBox}>
            <span className={styles.note}>
              作品上还声明了这些模型，但当前可选目录里没有（可能已退役、已合并或还没核验）：
            </span>
            <div className={styles.modelGrid}>
              {orphans.map((slug) => {
                const checked = value.includes(slug);
                return (
                  <span
                    key={slug}
                    className={styles.modelTile}
                    data-checked={checked ? 'true' : undefined}
                  >
                    <Checkbox
                      checked={checked}
                      onChange={(e) => toggle(slug, e.currentTarget.checked)}
                      disabled={disabled}
                      indeterminate={false}
                      label={`${slug}（不在可选目录中）`}
                    />
                  </span>
                );
              })}
            </div>
          </div>
        ) : null}
      </div>

      {canPropose ? (
        <ModelProposalPanel
          trimmedQuery={trimmedQuery}
          debouncedQuery={debouncedQuery}
          upstream={upstream}
          layerTwoUpstream={layerTwoUpstream}
          proposals={proposals}
          proposalNorms={proposalNorms}
          proposalNotice={proposalNotice}
          onClearNotice={() => setProposalNotice(null)}
          onAddProposal={addProposal}
          onRemoveProposal={removeProposal}
          disabled={disabled}
        />
      ) : (
        <p className={styles.note}>
          目录里没有的模型现在声明不了——需要先收录进目录，缺了哪一条可以告诉管理员。
        </p>
      )}
    </fieldset>
  );
}

function SelectedList({
  value,
  onRemove,
  disabled,
}: {
  value: string[];
  onRemove: (ref: string) => void;
  disabled?: boolean;
}) {
  if (value.length === 0) return null;
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0 text-xs">
      {value.map((ref) => (
        <li key={ref} className="flex items-center gap-2">
          <span>{ref}</span>
          <Button
            type="button"
            inline
            aria-label={`移除 ${ref}`}
            onClick={() => onRemove(ref)}
            disabled={disabled}
          >
            移除
          </Button>
        </li>
      ))}
    </ul>
  );
}
