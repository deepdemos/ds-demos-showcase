export interface ArchiveBrowseRecord {
  id: string;
  title: string;
  description?: string;
  author?: string;
  downloads?: number;
}

export type ArchiveBrowseSort = 'input' | 'title';

// 每页限制场景数量，避免长列表同时创建过多 WebGL 上下文。
export const ARCHIVE_PAGE_SIZE = 6;

export function prepareArchiveRecords(
  records: readonly ArchiveBrowseRecord[],
  sort: ArchiveBrowseSort,
) {
  const ids = new Set<string>();
  const items = records.map((record) => {
    const id = record.id.trim();
    if (!id || ids.has(id)) throw new Error('档案 ID 必须非空且唯一。');
    ids.add(id);
    return {
      id,
      title: record.title.trim() || '未命名作品',
      description: record.description?.trim() || '暂无作品简介。',
      author: record.author?.trim() || '未署名',
      downloads:
        typeof record.downloads === 'number' && Number.isFinite(record.downloads)
          ? Math.max(0, Math.round(record.downloads))
          : undefined,
    };
  });
  if (sort === 'title') items.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));
  return items;
}
