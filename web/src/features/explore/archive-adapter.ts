import type { ArchiveDatasetInput, ArchiveRecordInput } from '@/components/ui';
import type { ClassificationRef, DemoDetail, DemoSummary } from '@/api';

const DIMENSION_ORDER = ['genre', 'technique', 'subject'] as const;
const UNCLASSIFIED = '未分类';

export function selectPrimaryClassification(
  classifications: readonly ClassificationRef[],
): ClassificationRef | undefined {
  for (const dimension of DIMENSION_ORDER) {
    const match = classifications.find((item) => item.dimension === dimension);
    if (match) return match;
  }
  return classifications[0];
}

export function primaryCategory(summary: DemoSummary): string {
  return selectPrimaryClassification(summary.classifications)?.label.trim() || UNCLASSIFIED;
}

function absoluteDemoUrl(origin: string, slug: string): string {
  return `${origin.replace(/\/+$/, '')}/demos/${encodeURIComponent(slug)}`;
}

function formatDate(value: string): string {
  const date = value.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : value;
}

function mapSummary(
  summary: DemoSummary,
  detail: DemoDetail | undefined,
  origin: string,
): ArchiveRecordInput {
  const category = primaryCategory(summary);
  const detailLoaded = detail?.slug === summary.slug;
  const models = detailLoaded
    ? detail.models.map((model) => model.name.trim()).filter(Boolean)
    : [];
  const author = detailLoaded
    ? detail.author.displayName.trim() || detail.author.username.trim()
    : '';

  return {
    id: summary.slug,
    title: summary.title?.trim() || '未命名作品',
    en: detailLoaded ? (models.length > 0 ? models.join(' / ') : '未声明模型') : '模型信息未加载',
    department: category,
    category,
    date: formatDate(summary.createdAt),
    lead: detailLoaded ? author : '作者信息未加载',
    clearance: '公开',
    abstract: detailLoaded ? detail.description?.trim() || '暂无作品简介。' : '作品简介未加载',
    prompt: null,
    findings: detailLoaded
      ? [`作品类型：${detail.demoType}`, `浏览：${detail.viewCount} 次`]
      : ['当前展示公开作品摘要；详情元数据尚未加载。'],
    source: absoluteDemoUrl(origin, summary.slug),
    cover: summary.coverUrl,
    stats: detailLoaded
      ? {
          sample:
            detail.rating.count > 0
              ? `${detail.rating.average.toFixed(1)}/5 · n=${detail.rating.count}`
              : '暂无评分',
          downloads: detail.downloadCount,
        }
      : undefined,
  };
}

export function buildExploreArchiveDataset(
  items: readonly DemoSummary[],
  details: readonly DemoDetail[],
  origin: string,
): ArchiveDatasetInput {
  const seen = new Set<string>();
  const records: ArchiveRecordInput[] = [];
  const detailsBySlug = new Map(details.map((detail) => [detail.slug, detail]));

  for (const summary of items) {
    if (seen.has(summary.slug)) continue;
    seen.add(summary.slug);
    records.push(mapSummary(summary, detailsBySlug.get(summary.slug), origin));
  }

  const categories: string[] = [];
  for (const record of records) {
    const category = record.category ?? UNCLASSIFIED;
    if (!categories.includes(category)) categories.push(category);
  }

  return {
    records,
    columns: categories,
    categories,
  };
}
