import type { Model, UpstreamModel } from '@/api';

// 模型收录提案的纯逻辑与三层归类函数（#590）。
//
// 为什么从 model-picker.tsx 拆出：
// 1. 保持每个组件文件 < 500 行，避免把数据归类 / 序列化规则和 JSX 揉在一起；
// 2. 字段形状、规范化去重与三层归属逻辑均为纯函数，独立可测且被 SubmitPage / EditDemoPage 共用。

export const MAX_MODEL_PROPOSALS = 20;
export const MAX_PROPOSAL_NAME_LEN = 128;
export const MAX_PROPOSAL_VENDOR_LEN = 64;

export type ModelProposalDraft = {
  name: string;
  vendor?: string;
  source?: string;
  providerId?: string;
  externalId?: string;
};

export type ElevatedSiteModel = {
  slug: string;
  name: string;
  providerName: string;
};

/** 规范化模型名用于前端去重提示（与后端 normalizeProposalModelName 口径一致）。 */
export function normalizeModelProposalName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * 将待提交的模型收录提案序列化为 multipart 重复 JSON 字符串数组。
 * 字段名严格对齐后端 demo.ModelProposal（DisallowUnknownFields）。
 */
export function serializeModelProposals(proposals: ModelProposalDraft[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of proposals) {
    const name = item.name.trim();
    if (name === '') continue;
    const norm = normalizeModelProposalName(name);
    if (seen.has(norm)) continue;
    seen.add(norm);

    const payload: Record<string, string> = { name };
    const vendor = item.vendor?.trim();
    if (vendor) payload.vendor = vendor;

    const providerId = item.providerId?.trim();
    const externalId = item.externalId?.trim();
    if (providerId && externalId) {
      payload.source = item.source?.trim() || 'models.dev';
      payload.providerId = providerId;
      payload.externalId = externalId;
    }
    out.push(JSON.stringify(payload));
  }
  return out;
}

function matchesSiteModel(model: Model, needle: string): boolean {
  if (needle === '') return true;
  if (model.name.toLowerCase().includes(needle)) return true;
  if (model.slug.toLowerCase().includes(needle)) return true;
  if (model.vendor && model.vendor.toLowerCase().includes(needle)) return true;
  return (model.aliases ?? []).some((alias) => alias.toLowerCase().includes(needle));
}

/**
 * 把站内 active 目录与上游搜索结果划成两层：
 * - 第 ① 层（site + elevated）：站内匹配项 + 上游已收录条目（slug 非空）提升进来，绝不重复；
 * - 第 ② 层（unclaimed）：仅保留上游尚未收录条目（slug === null）。
 */
export function partitionModelLayers(
  siteModels: Model[],
  upstreamItems: UpstreamModel[],
  query: string,
): {
  layerOneSite: Model[];
  layerOneElevated: ElevatedSiteModel[];
  layerTwoUpstream: UpstreamModel[];
} {
  const needle = query.trim().toLowerCase();
  const activeBySlug = new Map(siteModels.map((m) => [m.slug, m]));

  const siteMatched: Model[] = [];
  const seenSiteSlug = new Set<string>();
  for (const m of siteModels) {
    if (matchesSiteModel(m, needle)) {
      siteMatched.push(m);
      seenSiteSlug.add(m.slug);
    }
  }

  const elevated: ElevatedSiteModel[] = [];
  const seenElevatedSlug = new Set<string>();
  const unclaimed: UpstreamModel[] = [];

  for (const item of upstreamItems) {
    if (item.slug !== null && item.slug !== '') {
      const activeMatch = activeBySlug.get(item.slug);
      if (activeMatch) {
        if (!seenSiteSlug.has(activeMatch.slug)) {
          siteMatched.push(activeMatch);
          seenSiteSlug.add(activeMatch.slug);
        }
      } else if (!seenSiteSlug.has(item.slug) && !seenElevatedSlug.has(item.slug)) {
        elevated.push({
          slug: item.slug,
          name: item.name,
          providerName: item.providerName,
        });
        seenElevatedSlug.add(item.slug);
      }
      continue;
    }
    unclaimed.push(item);
  }

  return {
    layerOneSite: siteMatched,
    layerOneElevated: elevated,
    layerTwoUpstream: unclaimed,
  };
}
