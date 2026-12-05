import { sanitizeCoverUrl, sanitizeHttpUrl } from './url.ts';
import type {
  ArchiveCardStats,
  ArchiveCoverResolver,
  ArchiveDatasetInput,
  ArchiveRecord,
  ArchiveRecordInput,
} from './data-types.ts';

export const ALL_CATEGORY_LABEL = '全部作品';
const DEFAULT_CATEGORY = '默认分类';
const DEFAULT_FINDING = '外部数据输入记录';

export function cleanText(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : fallback;
}

function sanitizeStats(value: unknown): ArchiveCardStats | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const raw = value as Record<string, unknown>;
  const stats: ArchiveCardStats = {};
  if (typeof raw.sample === 'string' && raw.sample.trim()) {
    stats.sample = raw.sample.trim();
  }
  if (typeof raw.downloads === 'number' && Number.isFinite(raw.downloads)) {
    stats.downloads = Math.max(0, Math.round(raw.downloads));
  }
  if (typeof raw.comments === 'number' && Number.isFinite(raw.comments)) {
    stats.comments = Math.max(0, Math.round(raw.comments));
  }
  return Object.keys(stats).length > 0 ? stats : undefined;
}

export function normalizeRecord(
  input: ArchiveRecordInput,
  index: number,
  usedIds: Set<string>,
  fallbackCategory: string,
  declaredIds?: ReadonlyMap<string, number>,
): ArchiveRecord {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error(`records[${index}] 必须是对象。`);
  }
  const declaredId = cleanText(input.id);
  const baseId = declaredId || `D-${String(index + 1).padStart(3, '0')}`;
  let id = baseId;
  let suffix = 2;
  while (usedIds.has(id) || (id !== declaredId && declaredIds?.has(id))) {
    id = `${baseId}-${suffix++}`;
  }
  usedIds.add(id);

  const findings = Array.isArray(input.findings)
    ? input.findings.map((item) => cleanText(item)).filter((item) => item.length > 0)
    : [];
  const en = cleanText(input.en, '未标注');
  if (findings.length === 0) {
    findings.push(en !== '未标注' ? `生成模型：${en}` : DEFAULT_FINDING);
  }
  const rawCategory = cleanText(input.category, fallbackCategory);
  const category = rawCategory === ALL_CATEGORY_LABEL ? fallbackCategory : rawCategory;

  const prompt = cleanText(input.prompt);

  return {
    id,
    title: cleanText(input.title, '未命名作品'),
    en,
    department: cleanText(input.department, '未标注'),
    category,
    date: cleanText(input.date, '0000-00-00'),
    lead: cleanText(input.lead),
    clearance: cleanText(input.clearance, 'WEB'),
    abstract: cleanText(input.abstract, '暂无作品简介。'),
    ...(prompt ? { prompt } : {}),
    findings,
    source: sanitizeHttpUrl(input.source),
    cover: sanitizeCoverUrl(input.cover),
    stats: sanitizeStats(input.stats),
  };
}

export function normalizeArchiveDataset(input: ArchiveDatasetInput | ArchiveRecordInput[]): {
  records: ArchiveRecord[];
  columns: string[];
  categories: string[];
  coverResolver?: ArchiveCoverResolver | null;
  bookmarkScope: string;
  stableIds: Set<string>;
} {
  if (!input || typeof input !== 'object') {
    throw new Error('档案数据集必须是数组或对象。');
  }
  const rawRecords = Array.isArray(input) ? input : input.records;
  if (!Array.isArray(rawRecords) || rawRecords.length === 0) {
    throw new Error('档案数据集必须包含至少一条记录。');
  }

  const rawColumns =
    !Array.isArray(input) && Array.isArray(input.columns) ? input.columns : undefined;
  const rawCategories =
    !Array.isArray(input) && Array.isArray(input.categories) ? input.categories : undefined;
  const isValidColName = (c: unknown): c is string => {
    const t = cleanText(c);
    return t.length > 0 && t !== ALL_CATEGORY_LABEL;
  };
  const fallbackCategory =
    rawColumns?.find(isValidColName)?.trim() ??
    rawCategories?.find(isValidColName)?.trim() ??
    DEFAULT_CATEGORY;

  const declaredIds = new Map<string, number>();
  for (const item of rawRecords) {
    const id = cleanText(item?.id);
    if (id) declaredIds.set(id, (declaredIds.get(id) ?? 0) + 1);
  }
  const usedIds = new Set<string>();
  const stableIds = new Set<string>();
  const normalizedRecords = Array.from(rawRecords, (item, index) => {
    const record = normalizeRecord(item, index, usedIds, fallbackCategory, declaredIds);
    if (declaredIds.get(record.id) === 1) stableIds.add(record.id);
    return record;
  });

  const recordCategories = new Set(normalizedRecords.map((r) => r.category));
  const explicitColumns = (rawColumns ?? [])
    .map((name) => cleanText(name))
    .filter((name) => name.length > 0 && name !== ALL_CATEGORY_LABEL && recordCategories.has(name));
  const columns: string[] = [];
  for (const name of explicitColumns) {
    if (!columns.includes(name)) columns.push(name);
  }
  for (const r of normalizedRecords) {
    if (!columns.includes(r.category)) columns.push(r.category);
  }

  const columnSet = new Set(columns);
  const explicitCategories = (rawCategories ?? [])
    .map((name) => cleanText(name))
    .filter((name) => name.length > 0 && name !== ALL_CATEGORY_LABEL && columnSet.has(name));
  const categories: string[] = [];
  for (const name of explicitCategories) {
    if (!categories.includes(name)) categories.push(name);
  }
  for (const name of columns) {
    if (!categories.includes(name)) categories.push(name);
  }

  const resolver = Array.isArray(input) ? undefined : input.coverResolver;
  return {
    records: normalizedRecords,
    columns,
    categories,
    coverResolver: typeof resolver === 'function' || resolver === null ? resolver : undefined,
    bookmarkScope: Array.isArray(input) ? '' : cleanText(input.bookmarkScope),
    stableIds,
  };
}
