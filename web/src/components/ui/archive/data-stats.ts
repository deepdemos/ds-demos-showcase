import type { ArchiveCardStats } from './data-types.ts';

export interface ArchiveCardStatsDisplay {
  sample: string;
  downloads: string;
  comments: string;
}

function formatCount(value: number | undefined): string {
  return typeof value === 'number' && Number.isFinite(value)
    ? String(Math.max(0, Math.round(value)))
    : '—';
}

export function resolveArchiveCardStats(
  stats: ArchiveCardStats | null | undefined,
): ArchiveCardStatsDisplay {
  const sample = stats?.sample?.trim();

  return {
    sample: sample || '评分未加载',
    downloads: formatCount(stats?.downloads),
    comments: formatCount(stats?.comments),
  };
}

export function formatArchiveCardStats(stats: ArchiveCardStats | null | undefined): string {
  const display = resolveArchiveCardStats(stats);
  const sample = display.sample === '评分未加载' ? display.sample : `评分 ${display.sample}`;
  return `${sample}   ·   下载 ${display.downloads}   ·   评论 ${display.comments}`;
}
